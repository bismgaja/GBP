// Importación de operaciones desde el CSV del bróker (funciones puras, sin DOM ni IndexedDB).
// Columnas: Valor, Símbolo, Tipo (Compra/Venta/Dividendo), Fecha, Num. acciones, Precio(€), Comisiones(€), Beneficios(€), Rentabilidad(%), Importe total(€)
import { validarOperacion, claveTicker, gastosDeDividendo, ID_OTROS } from './logic.js';

const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const COLS = { valor: 'valor', simbolo: 'simbolo', tipo: 'tipo', fecha: 'fecha', numacciones: 'titulos', precio: 'precio', comisiones: 'comisiones', importetotal: 'total' };
const NOMBRE_COL = { valor: 'Valor', simbolo: 'Símbolo', tipo: 'Tipo', fecha: 'Fecha', titulos: 'Num. acciones', precio: 'Precio' };
const clave = claveTicker;
const r8 = n => String(+Number(n).toFixed(8));

/** Parser CSV con comillas; detecta ; o , como separador. Devuelve todas las filas (incluidas vacías) para conservar los números de línea. */
export function parsearCSV(texto) {
  texto = String(texto).replace(/^\uFEFF/, '');
  const cab = texto.split(/\r?\n/, 1)[0];
  const sep = (cab.match(/;/g) || []).length > (cab.match(/,/g) || []).length ? ';' : ',';
  const filas = []; let fila = [], campo = '', q = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (q) { if (c === '"') { if (texto[i + 1] === '"') { campo += '"'; i++; } else q = false; } else campo += c; }
    else if (c === '"') q = true;
    else if (c === sep) { fila.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && texto[i + 1] === '\n') i++; fila.push(campo); filas.push(fila); fila = []; campo = ''; }
    else campo += c;
  }
  if (campo !== '' || fila.length) { fila.push(campo); filas.push(fila); }
  return filas;
}

/** Número con punto o coma decimal ("11.0", "1.234,56"). null si vacío o "-"; NaN si no es número. */
export function numero(s) {
  let t = String(s ?? '').replace(/[€\s]/g, '');
  if (t === '' || t === '-') return null;
  if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (t.includes(',')) t = t.replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

export function fechaISO(s) {
  s = String(s ?? '').trim();
  let m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/), y, mo, d;
  if (m) [d, mo, y] = [m[1], m[2], m[3]];
  else if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) [y, mo, d] = m.slice(1);
  else return null;
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`, dt = new Date(iso + 'T00:00:00Z');
  return !Number.isNaN(+dt) && dt.toISOString().slice(0, 10) === iso ? iso : null;
}

/**
 * Convierte el CSV en filas listas para guardar, sin tocar la base de datos.
 * Compra/Venta → operación; Dividendo → importeBruto = Importe total, retención = Comisiones.
 * Ignora filas ya importadas (por multiplicidad), valida las ventas contra el histórico y crea los activos que falten.
 */
export function prepararImportacion(texto, activos, ops, divs, opts = {}) {
  const res = { activosNuevos: [], operaciones: [], dividendos: [], duplicadas: 0, errores: [], fatal: null };
  const filas = parsearCSV(texto);
  if (!filas.length || !filas[0].some(c => c.trim())) { res.fatal = 'El archivo está vacío.'; return res; }
  const idx = {};
  filas[0].forEach((h, i) => { const k = COLS[norm(h)]; if (k && !(k in idx)) idx[k] = i; });
  const falta = Object.keys(NOMBRE_COL).filter(k => !(k in idx));
  if (falta.length) { res.fatal = `Faltan columnas: ${falta.map(k => NOMBRE_COL[k]).join(', ')}.`; return res; }

  // Pasada 1: leer y validar cada fila por sí sola
  const leidas = [];
  filas.slice(1).forEach((f, i) => {
    if (f.every(c => c.trim() === '')) return;
    const linea = i + 2, g = k => (k in idx ? f[idx[k]] ?? '' : '').trim();
    const err = motivo => res.errores.push({ linea, motivo });
    const tipo = { compra: 'compra', venta: 'venta', dividendo: 'dividendo' }[norm(g('tipo'))];
    if (!tipo) return err(`Tipo no soportado: «${g('tipo')}»`);
    const sim = clave(g('simbolo'));
    if (!sim) return err('Falta el símbolo');
    const fecha = fechaISO(g('fecha'));
    if (!fecha) return err(`Fecha no válida: «${g('fecha')}»`);
    if (/^\d{1,3}(\.\d{3})+$/.test(g('titulos'))) return err(`Número de acciones ambiguo: «${g('titulos')}» (¿miles o decimales?). Escríbelo sin punto`);
    const titulos = numero(g('titulos')), precio = numero(g('precio')), c = numero(g('comisiones')), total = numero(g('total'));
    const com = c === null ? 0 : c;
    if (!Number.isFinite(titulos) || titulos <= 0) return err('Número de acciones no válido');
    if (!Number.isFinite(precio) || precio < 0) return err('Precio no válido');
    if (!Number.isFinite(com) || com < 0) return err('Comisiones no válidas');
    if (Number.isNaN(total)) return err('Importe total no válido');
    const l = { linea, tipo, sim, simOrig: g('simbolo').toUpperCase(), nombre: g('valor') || sim, fecha, titulos, precio, com };
    if (tipo === 'dividendo') {
      l.bruto = total ?? Math.round(titulos * precio * 100) / 100;
      if (com > l.bruto) return err('La retención/comisión supera el importe del dividendo');
    }
    leidas.push(l);
  });

  // Pasada 2: orden cronológico (compras antes que ventas el mismo día), duplicados y coherencia de ventas
  const orden = { compra: 0, venta: 1, dividendo: 2 };
  leidas.sort((a, b) => a.fecha.localeCompare(b.fecha) || orden[a.tipo] - orden[b.tipo] || b.linea - a.linea);
  const porClave = new Map(activos.map(a => [clave(a.ticker), a]));
  const cuenta = new Map();
  const suma = (k, n = 1) => cuenta.set(k, (cuenta.get(k) || 0) + n);
  const kOp = (aid, o) => `o|${aid}|${o.fecha}|${o.tipo}|${r8(o.titulos)}|${r8(o.precio)}|${r8(o.comisiones || 0)}`;
  const kDiv = (aid, d) => `d|${aid}|${d.fecha}|${r8(d.importeBruto)}|${r8(d.retencion)}`;
  ops.forEach(o => suma(kOp(o.activoId, o)));
  divs.forEach(d => suma(kDiv(d.activoId, d)));
  const simuladas = [...ops];
  let sigActivo = opts.sigActivoId ?? Math.max(0, ...activos.map(a => a.id)) + 1, sigOp = Math.max(0, ...ops.map(o => o.id)) + 1;

  for (const l of leidas) {
    let a = porClave.get(l.sim);
    const nuevo = !a;
    if (nuevo) a = { id: sigActivo, ticker: l.simOrig, isin: '', nombre: l.nombre, tipo: 'acción', carteraId: opts.carteraId };
    const aceptar = () => { if (nuevo) { sigActivo++; porClave.set(l.sim, a); res.activosNuevos.push(a); } };
    if (l.tipo === 'dividendo') {
      const d = { activoId: a.id, fecha: l.fecha, importeBruto: l.bruto, retencion: l.com, gastos: gastosDeDividendo({ importeBruto: l.bruto, retencion: l.com }) }, k = kDiv(a.id, d);
      if (cuenta.get(k) > 0) { cuenta.set(k, cuenta.get(k) - 1); res.duplicadas++; continue; }
      aceptar(); res.dividendos.push(d);
    } else {
      const o = { id: sigOp, activoId: a.id, fecha: l.fecha, tipo: l.tipo, titulos: l.titulos, precio: l.precio, comisiones: l.com, gastos: l.com > 0 ? [{ conceptoId: ID_OTROS, importe: l.com }] : [] }, k = kOp(a.id, o);
      if (cuenta.get(k) > 0) { cuenta.set(k, cuenta.get(k) - 1); res.duplicadas++; continue; }
      const m = validarOperacion(simuladas.filter(x => x.activoId === a.id), o);
      if (m) { res.errores.push({ linea: l.linea, motivo: `${l.simOrig}: ${m}` }); continue; }
      sigOp++; aceptar(); simuladas.push(o);
      const { id, ...sinId } = o; res.operaciones.push(sinId);
    }
  }
  res.errores.sort((a, b) => a.linea - b.linea);
  return res;
}
