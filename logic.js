// Lógica de negocio pura (sin DOM ni IndexedDB). Coste medio ponderado con comisiones.
const EPS = 1e-9;
export const RETENCION_DEFECTO = 0.19;

const orden = (a, b) => a.fecha.localeCompare(b.fecha) || (a.id || 0) - (b.id || 0);

/** Calcula posición a partir de las operaciones de un activo. Lanza error si alguna venta excede la posición. */
export function posicion(ops) {
  let titulos = 0, coste = 0, realizado = 0;
  for (const o of [...ops].sort(orden)) {
    const com = o.comisiones || 0;
    if (o.tipo === 'compra') {
      titulos += o.titulos;
      coste += o.titulos * o.precio + com;
    } else if (o.tipo === 'venta') {
      if (o.titulos > titulos + EPS) throw new Error(`Venta superior a la posición (${o.fecha}: tienes ${titulos}, vendes ${o.titulos})`);
      const medio = titulos ? coste / titulos : 0;
      realizado += o.titulos * (o.precio - medio) - com;
      coste -= medio * o.titulos;
      titulos -= o.titulos;
    } else throw new Error('Tipo de operación no válido');
  }
  if (titulos < EPS) { titulos = 0; coste = 0; }
  return { titulos, coste, costeMedio: titulos ? coste / titulos : 0, realizado };
}

/** Comprueba que añadir/editar una operación deja un histórico coherente. Devuelve null si es válida, o el mensaje de error. */
export function validarOperacion(opsExistentes, nueva) {
  if (!(nueva.titulos > 0)) return 'Los títulos deben ser mayores que 0';
  if (!(nueva.precio >= 0)) return 'El precio no puede ser negativo';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nueva.fecha || '')) return 'Fecha no válida';
  const resto = opsExistentes.filter(o => o.id == null || o.id !== nueva.id);
  try { posicion([...resto, nueva]); return null; } catch (e) { return e.message; }
}

/** Valor actual y P/L latente de una posición dada la última cotización. */
export function valoracion(pos, precio) {
  if (precio == null) return { valor: null, pl: null, plPct: null };
  const valor = pos.titulos * precio;
  const pl = valor - pos.coste;
  return { valor, pl, plPct: pos.coste ? (pl / pos.coste) * 100 : null };
}

export const dividendoNeto = d => d.importeBruto - d.retencion;
export const retencionPorDefecto = bruto => Math.round(bruto * RETENCION_DEFECTO * 100) / 100;

/** Totales de cartera a partir de filas {pos, val}. Los activos sin cotización no suman valor (se cuentan aparte). */
export function totales(filas) {
  const t = { coste: 0, valor: 0, pl: 0, sinPrecio: 0 };
  for (const { pos, val } of filas) {
    if (!pos.titulos) continue;
    t.coste += pos.coste;
    if (val.valor == null) { t.sinPrecio++; continue; }
    t.valor += val.valor;
    t.pl += val.pl;
  }
  return t;
}

/* ---------- Carteras y copia de seguridad ---------- */
export const claveTicker = t => String(t ?? '').trim().toUpperCase().replace(/\.MC$/, ''); // SAN y SAN.MC son el mismo valor
export const FORMATO = 'bolsa-personal';
export const VERSION_DATOS = 2;
export const SECCIONES = ['carteras', 'activos', 'operaciones', 'dividendos', 'precios'];
const TIPOS_ACTIVO = ['acción', 'ETF', 'fondo'];
const esFecha = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const esNum = (n, min = 0) => typeof n === 'number' && Number.isFinite(n) && n >= min;
const idOk = (x, vistos) => Number.isInteger(x.id) && x.id >= 1 && !vistos.has(x.id) && !!vistos.add(x.id);

/** Convierte una copia v1 (sin carteras, cotizaciones por activo) a v2: todo va a la cartera «Mi cartera». */
export function migrarDatosV1(d) {
  if (![d.activos, d.operaciones, d.dividendos, d.cotizaciones].every(Array.isArray)) return d;
  const precios = new Map();
  for (const c of d.cotizaciones) {
    const a = d.activos.find(x => x.id === c.activoId);
    if (!a || typeof a.ticker !== 'string') continue;
    const t = claveTicker(a.ticker), previo = precios.get(t);
    if (!previo || String(c.fechaActualizacion) > String(previo.fechaActualizacion)) precios.set(t, { ticker: t, precio: c.precio, fechaActualizacion: c.fechaActualizacion });
  }
  return { formato: FORMATO, version: 2, exportado: d.exportado, carteras: [{ id: 1, nombre: 'Mi cartera', descripcion: '' }],
    activos: d.activos.map(a => ({ ...a, carteraId: 1 })), operaciones: d.operaciones, dividendos: d.dividendos, precios: [...precios.values()] };
}

/** Valida una copia importada (v2). Devuelve null si es válida o el mensaje del primer problema. */
export function validarDatos(d) {
  if (!d || typeof d !== 'object') return 'El archivo no es una copia válida.';
  if (d.formato !== FORMATO) return 'El archivo no es una copia de esta aplicación.';
  if (d.version !== VERSION_DATOS) return `Versión de copia no soportada (${d.version}).`;
  for (const s of SECCIONES) if (!Array.isArray(d[s])) return `Falta la sección «${s}».`;
  if (!d.carteras.length) return 'La copia no contiene ninguna cartera.';
  const idsC = new Set(), nombres = new Set(), idsA = new Set(), pares = new Set(), idsO = new Set(), idsD = new Set(), tickers = new Set();
  for (const c of d.carteras) {
    if (!idOk(c, idsC)) return 'Hay carteras con id no válido o repetido.';
    if (typeof c.nombre !== 'string' || !c.nombre.trim() || (c.descripcion != null && typeof c.descripcion !== 'string')) return `Datos no válidos en la cartera ${c.id}.`;
    const n = c.nombre.toLowerCase();
    if (nombres.has(n)) return `Nombre de cartera repetido: ${c.nombre}.`;
    nombres.add(n);
  }
  for (const a of d.activos) {
    if (!idOk(a, idsA)) return 'Hay activos con id no válido o repetido.';
    if (!idsC.has(a.carteraId)) return `El activo ${a.id} pertenece a una cartera inexistente.`;
    if (typeof a.ticker !== 'string' || !a.ticker.trim() || typeof a.nombre !== 'string' || !a.nombre.trim() || !TIPOS_ACTIVO.includes(a.tipo)) return `Datos no válidos en el activo ${a.id}.`;
    const par = `${a.carteraId}|${a.ticker}`;
    if (pares.has(par)) return `Ticker repetido en una cartera: ${a.ticker}.`;
    pares.add(par);
  }
  for (const o of d.operaciones) {
    if (!idOk(o, idsO) || !idsA.has(o.activoId)) return 'Hay operaciones con id repetido o de un activo inexistente.';
    if (!esFecha(o.fecha) || !['compra', 'venta'].includes(o.tipo) || !esNum(o.titulos, 1e-12) || !esNum(o.precio) || !esNum(o.comisiones ?? 0)) return `Datos no válidos en la operación ${o.id}.`;
  }
  for (const v of d.dividendos) {
    if (!idOk(v, idsD) || !idsA.has(v.activoId)) return 'Hay dividendos con id repetido o de un activo inexistente.';
    if (!esFecha(v.fecha) || !esNum(v.importeBruto) || !esNum(v.retencion) || v.retencion > v.importeBruto) return `Datos no válidos en el dividendo ${v.id}.`;
  }
  for (const p of d.precios) {
    if (typeof p.ticker !== 'string' || !p.ticker || p.ticker !== claveTicker(p.ticker) || tickers.has(p.ticker) || !esNum(p.precio, 1e-12) || Number.isNaN(Date.parse(p.fechaActualizacion))) return 'Hay precios no válidos.';
    tickers.add(p.ticker);
  }
  for (const a of d.activos) {
    try { posicion(d.operaciones.filter(o => o.activoId === a.id)); }
    catch (e) { return `Operaciones incoherentes en ${a.ticker}: ${e.message}`; }
  }
  return null;
}

const ordenar = x => Array.isArray(x) ? x.map(ordenar)
  : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, ordenar(x[k])])) : x;
const CLAVES = { carteras: 'id', activos: 'id', operaciones: 'id', dividendos: 'id', precios: 'ticker' };

/** Forma canónica de los datos (ignora orden de filas y de claves) para comparar dos copias. */
export function canonico(d) {
  const o = {};
  for (const s of SECCIONES) { const k = CLAVES[s]; o[s] = [...(d[s] || [])].sort((a, b) => a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0); }
  return JSON.stringify(ordenar(o));
}

/* ---------- Catálogo BME ---------- */
export const sinAcentos = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Valores del catálogo que contienen todas las palabras del texto (en nombre, ticker o ISIN). Devuelve {v, i} con el índice original. */
export function filtrarCatalogo(valores, texto, max = 200) {
  const palabras = sinAcentos(texto).split(/\s+/).filter(Boolean), salida = [];
  for (let i = 0; i < valores.length && salida.length < max; i++) {
    const v = valores[i], hay = sinAcentos(`${v.nombre} ${v.ticker} ${v.isin}`);
    if (palabras.every(p => hay.includes(p))) salida.push({ v, i });
  }
  return salida;
}
