// Exportación a Excel: reconstruye lotes (una compra = un lote, ventas por FIFO) y genera un libro parecido al CuentaValores.xlsx.
import { crearXlsx } from './xlsx.js';
import { claveTicker, RETENCION_DEFECTO, gastosDeOperacion, gastosDeDividendo, estimarPrevisto, porAccionDe } from './logic.js';

const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = n => Math.round((n + Number.EPSILON) * 1e4) / 1e4;
const es = n => String(+Number(n).toFixed(6)).replace('.', ',');   // 3,5 (como en los códigos de lote del Excel)
const serie = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5 + 25569;
const fecha = iso => ({ v: serie(iso), s: 'fecha' });

/** Reparte un total en céntimos proporcionalmente a los pesos; la suma sale exacta. */
export function repartir(total, pesos) {
  const suma = pesos.reduce((a, b) => a + b, 0), out = [];
  let acum = 0, acumPeso = 0;
  pesos.forEach((p, i) => {
    acumPeso += p;
    const objetivo = i === pesos.length - 1 ? r2(total) : r2(total * acumPeso / suma);
    out.push(r2(objetivo - acum)); acum = r2(acum + out[i]);
  });
  return out;
}

/** Lotes, movimientos y dividendos a partir de los datos de la app. */
export function calcular({ carteras, activos, operaciones, dividendos, precios, conceptos = [], previstos = [] }) {
  const nombreC = new Map(carteras.map(c => [c.id, c.nombre])), K = new Map(conceptos.map(k => [k.id, k]));
  const lineasGasto = (gastos, base) => (gastos || []).map(g => { const k = K.get(g.conceptoId); return { tipo: `${base} - ${k?.grupo === 'banco' ? 'Com. Ban.' : 'Gastos mer.'}`, concepto: k?.nombre ?? 'Gastos', importe: g.importe }; });
  const lotes = [], movs = [], divs = [], cal = [], codigos = new Set();
  let n = 0;
  const mov = (f, cartera, codigo, tipo, concepto, gasto, ingreso) => {
    if (!gasto && !ingreso) return;
    movs.push({ fecha: f, cartera, codigo, tipo, concepto, gasto: gasto ? -r4(Math.abs(gasto)) : null, ingreso: ingreso ? r4(ingreso) : null, n: n++ });
  };
  for (const a of [...activos].sort((x, y) => x.carteraId - y.carteraId || x.nombre.localeCompare(y.nombre))) {
    const cartera = nombreC.get(a.carteraId) ?? '', sigla = claveTicker(a.ticker).replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'XXX';
    const precio = precios.find(p => p.ticker === claveTicker(a.ticker))?.precio ?? null;
    const unico = (pref, suf) => { for (let k = 1; ; k++) { const c = `${pref}_${k === 1 ? sigla : sigla + k}_${suf}`; if (!codigos.has(cartera + '|' + c)) { codigos.add(cartera + '|' + c); return c; } } };
    const propios = [];
    const eventos = [
      ...operaciones.filter(o => o.activoId === a.id).map(o => ({ ...o, k: o.tipo === 'compra' ? 0 : 1 })),
      ...dividendos.filter(d => d.activoId === a.id).map(d => ({ ...d, k: 2, tipo: 'dividendo' }))
    ].sort((x, y) => x.fecha.localeCompare(y.fecha) || x.k - y.k || (x.id || 0) - (y.id || 0));

    for (const e of eventos) {
      if (e.tipo === 'compra') {
        const l = { codigo: unico(e.fecha.slice(2, 4) + e.fecha.slice(5, 7) + e.fecha.slice(8, 10), es(e.titulos)), cartera, a, fecha: e.fecha, titulos: e.titulos, restantes: e.titulos, precio: e.precio, gastos: e.comisiones || 0, precioActual: precio };
        propios.push(l); lotes.push(l);
        mov(e.fecha, cartera, l.codigo, 'Compra', 'Compra mercado', e.titulos * e.precio, 0);
        for (const g of lineasGasto(e.gastos ?? gastosDeOperacion(e), 'Compra')) mov(e.fecha, cartera, l.codigo, g.tipo, g.concepto, g.importe, 0);
      } else if (e.tipo === 'venta') {
        let falta = e.titulos; const piezas = [];
        for (const l of propios) {
          if (falta <= 1e-9) break;
          if (l.restantes <= 1e-9) continue;
          const t = Math.min(l.restantes, falta);
          l.restantes = l.restantes - t < 1e-9 ? 0 : l.restantes - t; falta -= t; l.vendidos = (l.vendidos || 0) + t; piezas.push({ l, t });
        }
        const reparto = lineasGasto(e.gastos ?? gastosDeOperacion(e), 'Venta').map(g => ({ ...g, partes: repartir(g.importe, piezas.map(p => p.t)) }));
        piezas.forEach(({ l, t }, i) => {
          mov(e.fecha, cartera, l.codigo, 'Venta', `Venta ${es(t)} * ${es(e.precio)}`, 0, t * e.precio);
          for (const g of reparto) mov(e.fecha, cartera, l.codigo, g.tipo, g.concepto + (piezas.length > 1 ? ' (prorrateo)' : ''), g.partes[i], 0);
        });
      } else {
        let tenidos = propios.filter(l => l.restantes > 0), pesos = tenidos.map(l => l.restantes);
        if (!tenidos.length) {   // dividendo de un valor sin compras registradas: lote ficticio
          let p = propios.find(l => l.pseudo);
          if (!p) { p = { codigo: unico('SIN_LOTE', '0'), cartera, a, fecha: e.fecha, titulos: 0, restantes: 0, precio: 0, gastos: 0, precioActual: precio, pseudo: true }; propios.push(p); lotes.push(p); }
          tenidos = [p]; pesos = [1];
        }
        const total = pesos.reduce((x, y) => x + y, 0), bruto = repartir(e.importeBruto, pesos);
        const gs = (e.gastos ?? gastosDeDividendo(e)).map(g => {
          const k = K.get(g.conceptoId), es19 = k?.sistema === 'retencion' && Math.abs(g.importe - r2(e.importeBruto * RETENCION_DEFECTO)) < 0.011;
          return { concepto: es19 ? 'Retención fiscal - 19%' : (k?.nombre ?? 'Gastos'), partes: repartir(g.importe, pesos) };
        });
        tenidos.forEach((l, i) => {
          mov(e.fecha, cartera, l.codigo, 'Dividendo', `Dividendo - ${es(r4(e.importeBruto / (l.pseudo ? 1 : total)))}`, 0, bruto[i]);
          for (const g of gs) mov(e.fecha, cartera, l.codigo, 'Dividendo', g.concepto, g.partes[i], 0);
        });
        divs.push({ fecha: e.fecha, cartera, valor: a.nombre, ticker: a.ticker, bruto: e.importeBruto, ret: e.retencion });
      }
    }
  }
  for (const a of activos) {
    const opsA = operaciones.filter(o => o.activoId === a.id);
    const ultimo = dividendos.filter(d => d.activoId === a.id).sort((p, q) => q.fecha.localeCompare(p.fecha))[0];
    const sig = previstos.filter(p => p.activoId === a.id && p.estado === 'pendiente').sort((p, q) => p.fecha.localeCompare(q.fecha))[0];
    if (!ultimo && !sig) continue;
    let pa = null; try { pa = ultimo ? porAccionDe(opsA, ultimo) : null; } catch {}
    cal.push({ cartera: nombreC.get(a.carteraId) ?? '', valor: a.nombre, ultima: ultimo?.fecha ?? null, porAccion: pa, sigFecha: sig?.fecha ?? null, sigPorAccion: sig?.porAccion ?? null, sigBruto: sig ? estimarPrevisto(opsA, sig).bruto : null });
  }
  movs.sort((x, y) => x.fecha.localeCompare(y.fecha) || x.n - y.n);
  cal.sort((p, q) => p.cartera.localeCompare(q.cartera) || p.valor.localeCompare(q.valor));
  return { lotes, movs, cal, divs: divs.sort((x, y) => x.fecha.localeCompare(y.fecha)) };
}

const cab = (...t) => t.map(v => ({ v, s: 'cab' }));

export function crearLibro(datos, ahora = new Date()) {
  const { lotes, movs, divs, cal } = calcular(datos), N = movs.length;

  // Movimientos: A Seq · B Fecha · C Cartera · D Código valor · E Tipo concepto · F Concepto · G Gasto · H Ingreso
  const mFilas = [cab('Seq', 'Fecha', 'Cartera', 'Código valor', 'Tipo concepto', 'Concepto', 'Gasto', 'Ingreso'),
    ...movs.map((m, i) => [i + 1, fecha(m.fecha), m.cartera, m.codigo, m.tipo, m.concepto, { v: m.gasto, s: 'eur' }, { v: m.ingreso, s: 'eur' }])];
  mFilas.push([], [null, null, null, null, null, { v: 'Total', s: 'tot' }, { f: `SUBTOTAL(109,G2:G${N + 1})`, s: 'toteur' }, { f: `SUBTOTAL(109,H2:H${N + 1})`, s: 'toteur' }]);

  // Resumen por lote (fórmulas SUMIFS sobre Movimientos)
  const orden = [...lotes].sort((x, y) => x.cartera.localeCompare(y.cartera) || x.fecha.localeCompare(y.fecha));
  const suma = (r, c, tipo) => `SUMIFS(Movimientos!$${c}:$${c},Movimientos!$C:$C,$A${r},Movimientos!$D:$D,$B${r},Movimientos!$E:$E,"${tipo}")`;
  const rFilas = [cab('Cartera', 'Código valor', 'Valor', 'Compra', 'Gastos compra', 'Dividendos (neto)', 'Ventas', 'Gastos venta', 'Títulos restantes', 'Precio actual', 'Valor actual', 'Beneficio', 'Rentabilidad'),
    ...orden.map((l, i) => { const r = i + 2; return [l.cartera, l.codigo, l.a.nombre,
      { f: suma(r, 'G', 'Compra'), s: 'eur' }, { f: `${suma(r, 'G', 'Compra - Gastos mer.')}+${suma(r, 'G', 'Compra - Com. Ban.')}`, s: 'eur' },
      { f: `${suma(r, 'H', 'Dividendo')}+${suma(r, 'G', 'Dividendo')}`, s: 'eur' },
      { f: suma(r, 'H', 'Venta'), s: 'eur' }, { f: `${suma(r, 'G', 'Venta - Gastos mer.')}+${suma(r, 'G', 'Venta - Com. Ban.')}`, s: 'eur' },
      { v: l.restantes, s: 'num' }, { v: l.precioActual, s: 'eurp' },
      { f: `IF(ISNUMBER(J${r}),I${r}*J${r},"")`, s: 'eur' },
      { f: `D${r}+E${r}+F${r}+G${r}+H${r}+N(K${r})`, s: 'eur' },
      { f: `IF((D${r}+E${r})=0,"",L${r}/-(D${r}+E${r}))`, s: 'pct' }]; })];
  const U = orden.length + 1, T = U + 2, sm = c => ({ f: `SUM(${c}2:${c}${U})`, s: 'toteur' });
  rFilas.push([], [{ v: 'Total', s: 'tot' }, { v: '', s: 'tot' }, { v: '', s: 'tot' }, sm('D'), sm('E'), sm('F'), sm('G'), sm('H'), { v: '', s: 'tot' }, { v: '', s: 'tot' }, sm('K'), sm('L'),
    { f: `IF((D${T}+E${T})=0,"",L${T}/-(D${T}+E${T}))`, s: 'totpct' }]);

  // Productos: un lote por compra
  const reales = orden.filter(l => !l.pseudo);
  const pFilas = [cab('Código', 'Fecha', 'Valor', 'NumAcciones', 'Precio', 'Gastos', 'Importe', 'Importe Total', 'Vendido', 'Cartera', 'Ticker', 'ISIN'),
    ...reales.map((l, i) => { const r = i + 2; return [l.codigo, fecha(l.fecha), l.a.nombre, { v: l.titulos, s: 'num' }, { v: l.precio, s: 'eurp' }, { v: l.gastos, s: 'eur' },
      { f: `E${r}*D${r}`, s: 'eur' }, { f: `G${r}+F${r}`, s: 'eur' }, l.restantes === 0 ? 'Si' : l.restantes < l.titulos ? 'Parcial' : 'No', l.cartera, l.a.ticker, l.a.isin || '']; })];

  // Dividendos cobrados
  const dFilas = [cab('Fecha', 'Cartera', 'Valor', 'Ticker', 'Importe bruto', 'Retención y comisión', 'Neto'),
    ...divs.map((d, i) => [fecha(d.fecha), d.cartera, d.valor, d.ticker, { v: d.bruto, s: 'eur' }, { v: d.ret, s: 'eur' }, { f: `E${i + 2}-F${i + 2}`, s: 'eur' }])];
  const ud = divs.length + 1;
  dFilas.push([], [{ v: 'Total', s: 'tot' }, null, null, null, { f: `SUM(E2:E${ud})`, s: 'toteur' }, { f: `SUM(F2:F${ud})`, s: 'toteur' }, { f: `SUM(G2:G${ud})`, s: 'toteur' }]);

  const tipos = [['Compra', 'Importe de los títulos comprados (títulos × precio), sin gastos.'], ['Compra - Gastos mer.', 'Gastos de compra de los conceptos del grupo «mercado» (corretaje, canon…).'],
    ['Compra - Com. Ban.', 'Gastos de compra de los conceptos del grupo «banco».'], ['Venta', 'Importe de los títulos vendidos, asignados a los lotes por FIFO.'],
    ['Venta - Gastos mer.', 'Gastos de venta del grupo «mercado», repartidos entre los lotes vendidos.'], ['Venta - Com. Ban.', 'Gastos de venta del grupo «banco».'],
    ['Dividendo', 'Dividendo bruto (ingreso) y sus deducciones (gastos): retención fiscal, comisión del banco y los conceptos que hayas creado.']];
  const ks = [...(datos.conceptos || [])].sort((p, q) => p.orden - q.orden || p.id - q.id);
  const NOMBRE_AMB = t => ({ 'compra,venta': 'Compra y venta', compra: 'Solo compra', venta: 'Solo venta', dividendo: 'Solo dividendos', 'compra,venta,dividendo': 'Compra, venta y dividendos' }[[...t].sort((p, q) => ['compra', 'venta', 'dividendo'].indexOf(p) - ['compra', 'venta', 'dividendo'].indexOf(q)).join(',')] ?? t.join(', '));
  const cFilas = [cab('Tipo concepto', 'Descripción'), ...tipos, [], cab('Concepto de gasto', 'Se usa en', 'Grupo', 'Estado'),
    ...ks.map(k => [k.nombre, NOMBRE_AMB(k.aplica), k.grupo === 'banco' ? 'Banco' : 'Mercado', k.archivado ? 'Archivado' : 'Activo'])];
  const calFilas = [cab('Empresa', 'Cartera', 'Último cobro', 'Div. por acción', 'Siguiente fecha', 'Siguiente div.', 'Bruto estimado'),
    ...cal.map(c => [c.valor, c.cartera, c.ultima ? fecha(c.ultima) : null, { v: c.porAccion, s: 'eurp' }, c.sigFecha ? fecha(c.sigFecha) : null, { v: c.sigPorAccion, s: 'eurp' }, { v: c.sigBruto, s: 'eur' }])];

  const dd = ahora.toLocaleDateString('es-ES'), hh = ahora.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  const notas = [`Generado por la app el ${dd} a las ${hh}. Los datos de la app son la fuente de verdad; este libro es una copia.`,
    'Cada compra es un lote con código AAMMDD_TICKER_títulos. Las ventas se asignan a los lotes por FIFO (método fiscal en España).',
    'Dividendos: se reparten entre los lotes con títulos en la fecha de cobro, con cada deducción (retención fiscal, comisión del banco, conceptos propios) en su línea.',
    'Los lotes SIN_LOTE_… recogen dividendos de valores sin compras registradas en la app.',
    'Los gastos de compra y venta salen desglosados por concepto: los del grupo «banco» como Com. Ban. y el resto como Gastos mer. Los gastos anteriores al desglose figuran como «Otros».',
    'Calendario Div: último cobro por valor (dividendo por acción = bruto / títulos ese día) y siguiente dividendo previsto con su bruto estimado.',
    'Resumen: Beneficio = compras + gastos + dividendos netos + ventas + valor actual de los títulos restantes. Usa el último precio guardado en la app y sustituye a las ventas simuladas.',
    'Si un valor no tiene precio, su Valor actual queda vacío y su Beneficio no incluye los títulos que aún tiene.',
    'Las fórmulas (Resumen, Importe, totales) se recalculan al abrir el archivo. Rentabilidad = Beneficio / (Compra + Gastos de compra).'];

  return crearXlsx([
    { nombre: 'Resumen', anchos: [16, 20, 22, 13, 13, 14, 13, 13, 11, 12, 13, 13, 13], filas: rFilas, filtro: orden.length + 1 },
    { nombre: 'Movimientos', anchos: [7, 12, 16, 20, 22, 28, 13, 13], filas: mFilas, filtro: N + 1 },
    { nombre: 'Productos', anchos: [20, 12, 22, 12, 12, 11, 13, 13, 10, 16, 10, 15], filas: pFilas, filtro: reales.length + 1 },
    { nombre: 'Dividendos', anchos: [12, 16, 22, 10, 13, 18, 13], filas: dFilas, filtro: divs.length + 1 },
    { nombre: 'Calendario Div', anchos: [24, 16, 14, 14, 14, 14, 14], filas: calFilas, filtro: cal.length + 1 },
    { nombre: 'Conceptos', anchos: [26, 90, 14, 12], filas: cFilas },
    { nombre: 'Notas', anchos: [130], filas: [[{ v: 'Notas', s: 'negrita' }], ...notas.map(t => [{ v: t, s: 'nota' }])] }
  ]);
}
