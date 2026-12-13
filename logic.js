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

/* ---------- Conceptos de gasto ---------- */
const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
export const ID_BANCO = 5, ID_OTROS = 6, ID_RETENCION = 7;
export const TIPOS_GASTO = ['compra', 'venta', 'dividendo'];
export const CONCEPTOS_SERIE = [
  { id: 1, nombre: 'Corretaje', aplica: ['compra', 'venta'], grupo: 'mercado', archivado: false, orden: 1 },
  { id: 2, nombre: 'Liquidación', aplica: ['compra', 'venta'], grupo: 'mercado', archivado: false, orden: 2 },
  { id: 3, nombre: 'Canon de bolsa', aplica: ['compra', 'venta'], grupo: 'mercado', archivado: false, orden: 3 },
  { id: 4, nombre: 'Tasa financiera', aplica: ['compra', 'venta'], grupo: 'mercado', archivado: false, orden: 4 },
  { id: 5, nombre: 'Comisión del banco', aplica: ['compra', 'venta', 'dividendo'], grupo: 'banco', archivado: false, orden: 5 },
  { id: 6, nombre: 'Otros', aplica: ['compra', 'venta', 'dividendo'], grupo: 'mercado', archivado: false, orden: 99, sistema: 'otros' },
  { id: 7, nombre: 'Retención fiscal', aplica: ['dividendo'], grupo: 'mercado', archivado: false, orden: 0, sistema: 'retencion' }
];
export const sumaGastos = g => (g || []).reduce((t, x) => t + x.importe, 0);

/** Migración de datos antiguos: la comisión total pasa a «Otros»; la deducción del dividendo se separa en retención (hasta el 19 % del bruto) y comisión del banco. */
export const gastosDeOperacion = o => (o.comisiones || 0) > 0 ? [{ conceptoId: ID_OTROS, importe: o.comisiones }] : [];
export function gastosDeDividendo(d) {
  const ret = Math.min(d.retencion, r2(d.importeBruto * RETENCION_DEFECTO)), resto = r2(d.retencion - ret), g = [];
  if (ret > 0) g.push({ conceptoId: ID_RETENCION, importe: ret });
  if (resto > 0) g.push({ conceptoId: ID_BANCO, importe: resto });
  return g;
}
export const migrarOperacion = o => o.gastos ? o : { ...o, gastos: gastosDeOperacion(o) };
export const migrarDividendo = d => d.gastos ? d : { ...d, gastos: gastosDeDividendo(d) };

/* ---------- Carteras y copia de seguridad ---------- */
export const claveTicker = t => String(t ?? '').trim().toUpperCase().replace(/\.MC$/, ''); // SAN y SAN.MC son el mismo valor
export const FORMATO = 'bolsa-personal';
export const VERSION_DATOS = 3;
export const SECCIONES = ['carteras', 'conceptos', 'activos', 'operaciones', 'dividendos', 'previstos', 'precios'];
const TIPOS_ACTIVO = ['acción', 'ETF', 'fondo'];
const esFecha = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const esNum = (n, min = 0) => typeof n === 'number' && Number.isFinite(n) && n >= min;
const idOk = (x, vistos) => Number.isInteger(x.id) && x.id >= 1 && !vistos.has(x.id) && !!vistos.add(x.id);

/** v1 → v2: sin carteras y con cotizaciones por activo; todo va a la cartera «Mi cartera». */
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
/** v2 → v3: conceptos de gasto de serie, desglose de gastos y calendario de previstos vacío. */
export function migrarDatosV2(d) {
  if (!Array.isArray(d.operaciones) || !Array.isArray(d.dividendos)) return d;
  return { ...d, version: 3, conceptos: CONCEPTOS_SERIE.map(c => ({ ...c, aplica: [...c.aplica] })),
    operaciones: d.operaciones.map(migrarOperacion), dividendos: d.dividendos.map(migrarDividendo), previstos: [] };
}
/** Lleva una copia de cualquier versión conocida a la actual. */
export function migrarDatos(d) {
  if (d?.formato !== FORMATO) return d;
  if (d.version === 1) d = migrarDatosV1(d);
  if (d?.version === 2) d = migrarDatosV2(d);
  return d;
}

/** Valida una copia importada (v3). Devuelve null si es válida o el mensaje del primer problema. */
export function validarDatos(d) {
  if (!d || typeof d !== 'object') return 'El archivo no es una copia válida.';
  if (d.formato !== FORMATO) return 'El archivo no es una copia de esta aplicación.';
  if (d.version !== VERSION_DATOS) return `Versión de copia no soportada (${d.version}).`;
  for (const s of SECCIONES) if (!Array.isArray(d[s])) return `Falta la sección «${s}».`;
  if (!d.carteras.length) return 'La copia no contiene ninguna cartera.';
  const idsC = new Set(), nombres = new Set(), idsA = new Set(), pares = new Set(), idsO = new Set(), idsD = new Set(), tickers = new Set(), idsK = new Set(), nombresK = new Set(), idsP = new Set();
  for (const c of d.carteras) {
    if (!idOk(c, idsC)) return 'Hay carteras con id no válido o repetido.';
    if (typeof c.nombre !== 'string' || !c.nombre.trim() || (c.descripcion != null && typeof c.descripcion !== 'string')) return `Datos no válidos en la cartera ${c.id}.`;
    const n = c.nombre.toLowerCase();
    if (nombres.has(n)) return `Nombre de cartera repetido: ${c.nombre}.`;
    nombres.add(n);
  }
  for (const k of d.conceptos) {
    if (!idOk(k, idsK)) return 'Hay conceptos de gasto con id no válido o repetido.';
    const n = typeof k.nombre === 'string' ? k.nombre.trim().toLowerCase() : '';
    if (!n || nombresK.has(n)) return `Concepto de gasto no válido o repetido: ${k.nombre}.`;
    nombresK.add(n);
    if (!Array.isArray(k.aplica) || !k.aplica.length || k.aplica.some(t => !TIPOS_GASTO.includes(t)) || !['mercado', 'banco'].includes(k.grupo) || typeof k.archivado !== 'boolean' || !esNum(k.orden, -1e9)) return `Datos no válidos en el concepto «${k.nombre}».`;
  }
  for (const s of ['otros', 'retencion']) if (!d.conceptos.some(k => k.sistema === s)) return `Falta el concepto de sistema «${s}».`;
  const gastosOk = (g, esperado) => {
    if (g === undefined) return true;
    if (!Array.isArray(g)) return false;
    let t = 0;
    for (const x of g) { if (!idsK.has(x.conceptoId) || !esNum(x.importe, 1e-12)) return false; t += x.importe; }
    return Math.abs(t - esperado) <= 0.005;
  };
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
    if (!gastosOk(o.gastos, o.comisiones || 0)) return `El desglose de gastos de la operación ${o.id} no suma sus comisiones.`;
  }
  for (const v of d.dividendos) {
    if (!idOk(v, idsD) || !idsA.has(v.activoId)) return 'Hay dividendos con id repetido o de un activo inexistente.';
    if (!esFecha(v.fecha) || !esNum(v.importeBruto) || !esNum(v.retencion) || v.retencion > v.importeBruto) return `Datos no válidos en el dividendo ${v.id}.`;
    if (!gastosOk(v.gastos, v.retencion)) return `El desglose del dividendo ${v.id} no suma sus deducciones.`;
  }
  for (const p of d.previstos) {
    if (!idOk(p, idsP) || !idsA.has(p.activoId)) return 'Hay dividendos previstos con id repetido o de un activo inexistente.';
    if (!esFecha(p.fecha) || !esNum(p.porAccion, 1e-12) || !['pendiente', 'cobrado'].includes(p.estado) || (p.dividendoId != null && !idsD.has(p.dividendoId))) return `Datos no válidos en el dividendo previsto ${p.id}.`;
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
const CLAVES = { carteras: 'id', conceptos: 'id', activos: 'id', operaciones: 'id', dividendos: 'id', previstos: 'id', precios: 'ticker' };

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

/* ---------- Calendario de dividendos ---------- */
/** Títulos que había en una fecha (operaciones del activo hasta ese día, incluido). */
export const titulosEn = (ops, fecha) => posicion(ops.filter(o => o.fecha <= fecha)).titulos;
/** Bruto estimado de un dividendo previsto: dividendo por acción × títulos que se tendrán ese día. */
export function estimarPrevisto(ops, p) { const t = titulosEn(ops, p.fecha); return { titulos: t, bruto: r2(t * p.porAccion) }; }
/** Dividendo por acción de un cobro real (bruto / títulos ese día), o null si no había títulos registrados. */
export function porAccionDe(ops, d) { const t = titulosEn(ops, d.fecha); return t > 0 ? d.importeBruto / t : null; }
