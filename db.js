// Capa de datos: IndexedDB con promesas (v3). Almacenes: carteras, conceptos, activos, operaciones, dividendos, previstos, precios.
// Cada activo pertenece a una cartera (carteraId). Los precios se guardan por ticker y se comparten entre carteras.
import { FORMATO, VERSION_DATOS, SECCIONES, claveTicker, CONCEPTOS_SERIE, migrarOperacion, migrarDividendo } from './logic.js';
const NOMBRE = 'bolsa-personal', VERSION = 3;
let _db;

function migrar(rq, v) {
  const d = rq.result, tx = rq.transaction;
  if (v < 1) {
    d.createObjectStore('activos', { keyPath: 'id', autoIncrement: true });
    d.createObjectStore('operaciones', { keyPath: 'id', autoIncrement: true }).createIndex('activoId', 'activoId');
    d.createObjectStore('dividendos', { keyPath: 'id', autoIncrement: true }).createIndex('activoId', 'activoId');
  }
  if (v < 2) {
    const activos = tx.objectStore('activos');
    if (v >= 1) activos.deleteIndex('ticker');
    activos.createIndex('carteraId', 'carteraId');
    activos.createIndex('carteraTicker', ['carteraId', 'ticker'], { unique: true });
    const carteras = d.createObjectStore('carteras', { keyPath: 'id', autoIncrement: true });
    carteras.createIndex('nombre', 'nombre', { unique: true });
    const precios = d.createObjectStore('precios', { keyPath: 'ticker' });
    carteras.add({ nombre: 'Mi cartera', descripcion: '' }).onsuccess = e => {
      if (v < 1) return;
      const cid = e.target.result, viejas = tx.objectStore('cotizaciones');
      activos.openCursor().onsuccess = ev => { const c = ev.target.result; if (!c) return; c.update({ ...c.value, carteraId: cid }); c.continue(); };
      activos.getAll().onsuccess = ea => viejas.getAll().onsuccess = ec => {
        for (const c of ec.target.result) {
          const a = ea.target.result.find(x => x.id === c.activoId);
          if (a) precios.put({ ticker: claveTicker(a.ticker), precio: c.precio, fechaActualizacion: c.fechaActualizacion });
        }
        d.deleteObjectStore('cotizaciones');
      };
    };
  }
  if (v < 3) {
    const ks = d.createObjectStore('conceptos', { keyPath: 'id', autoIncrement: true });
    ks.createIndex('nombre', 'nombre', { unique: true });
    CONCEPTOS_SERIE.forEach(c => ks.put({ ...c, aplica: [...c.aplica] }));
    d.createObjectStore('previstos', { keyPath: 'id', autoIncrement: true }).createIndex('activoId', 'activoId');
    if (v >= 1) {   // desglose de gastos de lo ya guardado
      for (const [nombre, f] of [['operaciones', migrarOperacion], ['dividendos', migrarDividendo]])
        tx.objectStore(nombre).openCursor().onsuccess = e => { const c = e.target.result; if (!c) return; c.update(f(c.value)); c.continue(); };
    }
  }
}

export function abrir() {
  if (_db) return Promise.resolve(_db);
  return new Promise((ok, ko) => {
    const rq = indexedDB.open(NOMBRE, VERSION);
    rq.onupgradeneeded = e => migrar(rq, e.oldVersion);
    rq.onblocked = () => ko(new Error('Cierra las demás ventanas de la app y vuelve a abrirla.'));
    rq.onsuccess = () => { _db = rq.result; _db.onversionchange = () => { _db.close(); _db = null; }; ok(_db); };
    rq.onerror = () => ko(rq.error);
  });
}

const fin = (tx, ok, ko, motivo = () => null) => {
  tx.oncomplete = () => ok();
  tx.onabort = () => ko(motivo() ? new Error(motivo()) : tx.error || new Error('Transacción cancelada'));
};
const run = async (store, modo, fn) => {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(store, modo), rq = fn(tx.objectStore(store));
    tx.oncomplete = () => ok(rq && rq.result);
    tx.onabort = () => ko(tx.error || new Error('Transacción cancelada'));
  });
};

export const todos = s => run(s, 'readonly', st => st.getAll());
export const obtener = (s, id) => run(s, 'readonly', st => st.get(id));
export const guardar = (s, obj) => run(s, 'readwrite', st => st.put(obj)); // devuelve la clave
export const borrar = (s, id) => run(s, 'readwrite', st => st.delete(id));
export const porActivo = (s, activoId) => run(s, 'readonly', st => st.index('activoId').getAll(activoId));
export const porCartera = carteraId => run('activos', 'readonly', st => st.index('carteraId').getAll(carteraId));

const quitarHijos = (tx, activoId) => {
  for (const s of ['operaciones', 'dividendos', 'previstos']) {
    const st = tx.objectStore(s);
    st.index('activoId').getAllKeys(activoId).onsuccess = e => e.target.result.forEach(k => st.delete(k));
  }
};
/** Borra los precios de tickers que ya no tiene ningún activo. */
const limpiarPrecios = tx => {
  tx.objectStore('activos').getAll().onsuccess = e => {
    const vivos = new Set(e.target.result.map(a => claveTicker(a.ticker))), ps = tx.objectStore('precios');
    ps.getAllKeys().onsuccess = k => k.target.result.forEach(t => vivos.has(t) || ps.delete(t));
  };
};

export async function borrarActivo(id) {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(['activos', 'operaciones', 'dividendos', 'previstos', 'precios'], 'readwrite');
    tx.objectStore('activos').delete(id);
    quitarHijos(tx, id);
    limpiarPrecios(tx);
    fin(tx, ok, ko);
  });
}

/** Borra una cartera con todos sus activos, operaciones y dividendos. Nunca deja la base sin carteras. */
export async function borrarCartera(id) {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(['carteras', 'activos', 'operaciones', 'dividendos', 'previstos', 'precios'], 'readwrite');
    let motivo = null;
    const cs = tx.objectStore('carteras'), as = tx.objectStore('activos');
    cs.count().onsuccess = e => {
      if (e.target.result <= 1) { motivo = 'No puedes borrar la última cartera.'; tx.abort(); return; }
      cs.delete(id);
      as.index('carteraId').getAll(id).onsuccess = ev => {
        for (const a of ev.target.result) { as.delete(a.id); quitarHijos(tx, a.id); }
        limpiarPrecios(tx);
      };
    };
    fin(tx, ok, ko, () => motivo);
  });
}

/** Exporta todos los datos con cabecera de formato y versión. */
export async function exportarTodo() {
  const o = { formato: FORMATO, version: VERSION_DATOS, exportado: new Date().toISOString() };
  for (const s of SECCIONES) o[s] = await todos(s);
  return o;
}

/** Sustituye todos los datos por los de la copia, en una sola transacción: si algo falla no se cambia nada. */
export async function reemplazarTodo(datos) {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(SECCIONES, 'readwrite');
    for (const s of SECCIONES) { const st = tx.objectStore(s); st.clear(); datos[s].forEach(x => st.put(x)); }
    fin(tx, ok, ko);
  });
}

/** Guarda activos nuevos, operaciones y dividendos importados en una sola transacción (todo o nada). */
export async function importarFilas({ activosNuevos, operaciones, dividendos }) {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(['activos', 'operaciones', 'dividendos'], 'readwrite');
    activosNuevos.forEach(a => tx.objectStore('activos').add(a));
    operaciones.forEach(o => tx.objectStore('operaciones').add(o));
    dividendos.forEach(v => tx.objectStore('dividendos').add(v));
    fin(tx, ok, ko);
  });
}

/** Borra un dividendo; si venía de un previsto, éste vuelve a pendiente. */
export async function borrarDividendo(id) {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(['dividendos', 'previstos'], 'readwrite'), ps = tx.objectStore('previstos');
    tx.objectStore('dividendos').delete(id);
    ps.getAll().onsuccess = e => e.target.result.filter(p => p.dividendoId === id).forEach(p => ps.put({ ...p, estado: 'pendiente', dividendoId: null }));
    fin(tx, ok, ko);
  });
}

/** Registra el cobro de un previsto: crea el dividendo y marca el previsto como cobrado, todo o nada. */
export async function registrarCobro(previstoId, dividendo) {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(['dividendos', 'previstos'], 'readwrite'), ps = tx.objectStore('previstos');
    let motivo = null;
    ps.get(previstoId).onsuccess = e => {
      const p = e.target.result;
      if (!p || p.estado !== 'pendiente') { motivo = 'Este dividendo previsto ya está cobrado o no existe.'; tx.abort(); return; }
      tx.objectStore('dividendos').add(dividendo).onsuccess = ev => ps.put({ ...p, estado: 'cobrado', dividendoId: ev.target.result });
    };
    fin(tx, ok, ko, () => motivo);
  });
}

/** Cuántas operaciones y dividendos usan un concepto de gasto. */
export async function usosConcepto(id) {
  const [ops, divs] = await Promise.all([todos('operaciones'), todos('dividendos')]);
  const usa = x => (x.gastos || []).some(g => g.conceptoId === id);
  return ops.filter(usa).length + divs.filter(usa).length;
}
