// Capa de datos: IndexedDB con promesas. Almacenes: activos, operaciones, dividendos, cotizaciones.
const NOMBRE = 'bolsa-personal', VERSION = 1;
let _db;

export function abrir() {
  if (_db) return Promise.resolve(_db);
  return new Promise((ok, ko) => {
    const rq = indexedDB.open(NOMBRE, VERSION);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      d.createObjectStore('activos', { keyPath: 'id', autoIncrement: true }).createIndex('ticker', 'ticker', { unique: true });
      d.createObjectStore('operaciones', { keyPath: 'id', autoIncrement: true }).createIndex('activoId', 'activoId');
      d.createObjectStore('dividendos', { keyPath: 'id', autoIncrement: true }).createIndex('activoId', 'activoId');
      d.createObjectStore('cotizaciones', { keyPath: 'activoId' });
    };
    rq.onsuccess = () => ok((_db = rq.result));
    rq.onerror = () => ko(rq.error);
  });
}

const run = async (store, modo, fn) => {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(store, modo), rq = fn(tx.objectStore(store));
    tx.oncomplete = () => ok(rq && rq.result);
    tx.onerror = tx.onabort = () => ko(tx.error);
  });
};

export const todos = s => run(s, 'readonly', st => st.getAll());
export const obtener = (s, id) => run(s, 'readonly', st => st.get(id));
export const guardar = (s, obj) => run(s, 'readwrite', st => st.put(obj)); // devuelve id
export const borrar = (s, id) => run(s, 'readwrite', st => st.delete(id));
export const porActivo = (s, activoId) => run(s, 'readonly', st => st.index('activoId').getAll(activoId));

/** Borra un activo y todo lo suyo en una sola transacción. */
export async function borrarActivo(id) {
  const d = await abrir();
  return new Promise((ok, ko) => {
    const tx = d.transaction(['activos', 'operaciones', 'dividendos', 'cotizaciones'], 'readwrite');
    tx.objectStore('activos').delete(id);
    tx.objectStore('cotizaciones').delete(id);
    for (const s of ['operaciones', 'dividendos']) {
      const st = tx.objectStore(s);
      st.index('activoId').getAllKeys(id).onsuccess = e => e.target.result.forEach(k => st.delete(k));
    }
    tx.oncomplete = ok; tx.onerror = tx.onabort = () => ko(tx.error);
  });
}
