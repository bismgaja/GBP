import * as db from './db.js';
import { posicion, valoracion, totales, dividendoNeto, validarOperacion, retencionPorDefecto } from './logic.js';

const $app = document.getElementById('app');
const eur = n => n == null ? '—' : n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
const pct = n => n == null ? '' : (n >= 0 ? '+' : '') + n.toLocaleString('es-ES', { maximumFractionDigits: 2 }) + ' %';
const cls = n => n == null ? '' : n >= 0 ? 'pos' : 'neg';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = s => { const t = String(s ?? '').trim().replace(',', '.'); return t === '' ? NaN : Number(t); };
const hoy = () => new Date().toLocaleDateString('sv-SE');
const por = (x, y) => y.fecha.localeCompare(x.fecha);

/* ---------- Formulario genérico ---------- */
const campo = (c, v) => `<label>${c.label}${c.type === 'select'
  ? `<select name="${c.n}">${c.opts.map(([k, t]) => `<option value="${k}"${k == v ? ' selected' : ''}>${t}</option>`).join('')}</select>`
  : `<input name="${c.n}" type="${c.type === 'date' ? 'date' : 'text'}"${c.type === 'num' ? ' inputmode="decimal"' : ''} value="${esc(v)}"${c.req ? ' required' : ''} autocomplete="off">`}</label>`;

function formulario({ titulo, volver, campos, valores = {}, guardar, borrar, trasBorrar }) {
  $app.innerHTML = `<header><a href="${volver}" class="sub">‹ Volver</a><h1>${titulo}</h1></header>
    <form id="f">${campos.map(c => campo(c, valores[c.n])).join('')}<p id="err" class="neg" role="alert"></p>
    <button type="submit">Guardar</button>${borrar ? '<button type="button" id="del" class="sec">Borrar</button>' : ''}</form>`;
  const f = document.getElementById('f'), err = document.getElementById('err');
  const intentar = async (fn, destino) => {
    try { const m = await fn(); if (m) err.textContent = m; else location.hash = destino; }
    catch (e) { err.textContent = e.name === 'ConstraintError' ? 'Ya existe un activo con ese ticker.' : e.message; }
  };
  f.onsubmit = e => { e.preventDefault(); intentar(() => guardar(Object.fromEntries(new FormData(f))), volver); };
  if (borrar) document.getElementById('del').onclick = () => confirm('¿Borrar? No se puede deshacer.') && intentar(borrar, trasBorrar || volver);
}

/* ---------- Activos ---------- */
async function formActivo(id) {
  const a = id ? await db.obtener('activos', id) : null;
  if (id && !a) return noEncontrado();
  formulario({
    titulo: a ? 'Editar activo' : 'Nuevo activo', volver: a ? `#/activo/${id}` : '#/',
    campos: [
      { n: 'ticker', label: 'Ticker (ej. SAN.MC)', req: true }, { n: 'isin', label: 'ISIN (opcional)' },
      { n: 'nombre', label: 'Nombre', req: true },
      { n: 'tipo', label: 'Tipo', type: 'select', opts: [['acción', 'Acción'], ['ETF', 'ETF'], ['fondo', 'Fondo']] }],
    valores: a || { tipo: 'acción' },
    guardar: async v => {
      await db.guardar('activos', { ...(a || {}), ticker: v.ticker.trim().toUpperCase(), isin: v.isin.trim().toUpperCase(), nombre: v.nombre.trim(), tipo: v.tipo });
    },
    borrar: a && (() => db.borrarActivo(id)), trasBorrar: '#/'
  });
}

/* ---------- Operaciones ---------- */
async function formOperacion(activoId, opId) {
  const op = opId ? await db.obtener('operaciones', opId) : null;
  if (opId && !op) return noEncontrado();
  const aid = op ? op.activoId : activoId;
  const ops = await db.porActivo('operaciones', aid);
  formulario({
    titulo: op ? 'Editar operación' : 'Nueva operación', volver: `#/activo/${aid}`,
    campos: [
      { n: 'fecha', label: 'Fecha', type: 'date', req: true },
      { n: 'tipo', label: 'Tipo', type: 'select', opts: [['compra', 'Compra'], ['venta', 'Venta']] },
      { n: 'titulos', label: 'Títulos', type: 'num', req: true }, { n: 'precio', label: 'Precio por título (€)', type: 'num', req: true },
      { n: 'comisiones', label: 'Comisiones (€)', type: 'num' }],
    valores: op || { fecha: hoy(), tipo: 'compra', comisiones: 0 },
    guardar: async v => {
      const o = { ...(op || {}), activoId: aid, fecha: v.fecha, tipo: v.tipo, titulos: num(v.titulos), precio: num(v.precio), comisiones: v.comisiones.trim() === '' ? 0 : num(v.comisiones) };
      if ([o.titulos, o.precio, o.comisiones].some(Number.isNaN)) return 'Revisa los importes: deben ser números.';
      const m = validarOperacion(ops, o);
      if (m) return m;
      await db.guardar('operaciones', o);
    },
    borrar: op && (async () => {
      try { posicion(ops.filter(o => o.id !== opId)); } catch (e) { return 'No se puede borrar: dejaría una venta sin títulos. ' + e.message; }
      await db.borrar('operaciones', opId);
    })
  });
}

/* ---------- Dividendos ---------- */
async function formDividendo(activoId, divId) {
  const d = divId ? await db.obtener('dividendos', divId) : null;
  if (divId && !d) return noEncontrado();
  const aid = d ? d.activoId : activoId;
  formulario({
    titulo: d ? 'Editar dividendo' : 'Nuevo dividendo', volver: `#/activo/${aid}`,
    campos: [
      { n: 'fecha', label: 'Fecha de cobro', type: 'date', req: true },
      { n: 'importeBruto', label: 'Importe bruto (€)', type: 'num', req: true },
      { n: 'retencion', label: 'Retención (€). Vacío = 19 % del bruto', type: 'num' }],
    valores: d || { fecha: hoy() },
    guardar: async v => {
      const bruto = num(v.importeBruto);
      if (!(bruto >= 0)) return 'El importe bruto debe ser un número.';
      const ret = v.retencion.trim() === '' ? retencionPorDefecto(bruto) : num(v.retencion);
      if (!(ret >= 0) || ret > bruto) return 'La retención debe estar entre 0 y el importe bruto.';
      await db.guardar('dividendos', { ...(d || {}), activoId: aid, fecha: v.fecha, importeBruto: bruto, retencion: ret });
    },
    borrar: d && (() => db.borrar('dividendos', divId))
  });
}

/* ---------- Pantallas ---------- */
const noEncontrado = () => { $app.innerHTML = '<div class="vacio">No encontrado. <a href="#/">Volver a la cartera</a></div>'; };

async function cartera() {
  const [activos, ops, cots] = await Promise.all([db.todos('activos'), db.todos('operaciones'), db.todos('cotizaciones')]);
  const todas = activos.map(a => {
    const pos = posicion(ops.filter(o => o.activoId === a.id));
    const cot = cots.find(c => c.activoId === a.id);
    return { a, pos, cot, val: valoracion(pos, cot?.precio) };
  });
  const filas = todas.filter(f => f.pos.titulos > 0), cerradas = todas.filter(f => !f.pos.titulos);
  const t = totales(filas);
  $app.innerHTML = `
    <header><h1>Mi cartera</h1></header>
    <div class="total"><div class="v num">${eur(t.valor)}</div>
      <div class="sub num"><span class="${cls(t.pl)}">${eur(t.pl)} ${pct(t.coste ? t.pl / t.coste * 100 : null)}</span> · coste ${eur(t.coste)}${t.sinPrecio ? ` · ${t.sinPrecio} sin cotización` : ''}</div></div>
    ${filas.length ? `<ul>${filas.map(({ a, pos, val }) => `
      <li class="fila"><a class="fl" href="#/activo/${a.id}"><div><b>${esc(a.nombre)}</b><div class="sub num">${pos.titulos} tít. · medio ${eur(pos.costeMedio)}</div></div>
      <div class="der num"><b>${eur(val.valor)}</b><div class="sub ${cls(val.pl)}">${eur(val.pl)} ${pct(val.plPct)}</div></div></a></li>`).join('')}</ul>`
      : '<div class="vacio">Aún no tienes posiciones. Añade un activo y registra tu primera compra.</div>'}
    <div class="acc"><a class="btn" href="#/activo/nuevo">Añadir activo</a></div>
    ${cerradas.length ? `<h2>Sin posición</h2><ul>${cerradas.map(({ a, pos }) => `<li class="fila"><a class="fl" href="#/activo/${a.id}"><div><b>${esc(a.nombre)}</b><div class="sub">${esc(a.ticker)}</div></div><div class="der sub num">realizado ${eur(pos.realizado)}</div></a></li>`).join('')}</ul>` : ''}`;
}

async function detalle(id) {
  const [a, ops, divs] = await Promise.all([db.obtener('activos', id), db.porActivo('operaciones', id), db.porActivo('dividendos', id)]);
  if (!a) return noEncontrado();
  const p = posicion(ops);
  $app.innerHTML = `
    <header><a href="#/" class="sub">‹ Cartera</a><h1>${esc(a.nombre)}</h1><div class="sub">${esc(a.ticker)} · ${esc(a.tipo)}</div></header>
    <div class="total"><div class="sub num">${p.titulos} títulos · coste medio ${eur(p.costeMedio)} · realizado ${eur(p.realizado)}</div></div>
    <div class="acc"><a class="btn" href="#/operacion/nueva/${id}">Nueva operación</a><a class="btn" href="#/dividendo/nuevo/${id}">Nuevo dividendo</a><a class="btn sec" href="#/activo/editar/${id}">Editar activo</a></div>
    <h2>Operaciones</h2>
    ${ops.length ? `<ul>${[...ops].sort(por).map(o => `<li class="fila"><a class="fl" href="#/operacion/${o.id}"><div><b>${o.tipo === 'compra' ? 'Compra' : 'Venta'}</b><div class="sub">${o.fecha}</div></div>
      <div class="der num">${o.titulos} × ${eur(o.precio)}<div class="sub">comisión ${eur(o.comisiones || 0)}</div></div></a></li>`).join('')}</ul>` : '<div class="vacio">Sin operaciones.</div>'}
    <h2>Dividendos</h2>
    ${divs.length ? `<ul>${[...divs].sort(por).map(d => `<li class="fila"><a class="fl" href="#/dividendo/${d.id}"><div class="sub">${d.fecha}</div>
      <div class="der num"><b>${eur(dividendoNeto(d))}</b><div class="sub">bruto ${eur(d.importeBruto)}</div></div></a></li>`).join('')}</ul>` : '<div class="vacio">Sin dividendos.</div>'}`;
}

async function cargarDemo() {
  if ((await db.todos('activos')).length) return;
  const id = await db.guardar('activos', { ticker: 'SAN.MC', isin: 'ES0113900J37', nombre: 'Banco Santander', tipo: 'acción' });
  await db.guardar('operaciones', { activoId: id, fecha: '2026-01-15', tipo: 'compra', titulos: 10, precio: 5, comisiones: 0 });
  await db.guardar('dividendos', { activoId: id, fecha: '2026-05-02', importeBruto: 4, retencion: 0.76 });
  await db.guardar('cotizaciones', { activoId: id, precio: 6.2, fechaActualizacion: new Date().toISOString() });
}

async function ajustes() {
  $app.innerHTML = `<header><h1>Ajustes</h1></header>
    <button id="demo">Cargar datos de ejemplo</button><br>
    <button id="reset" class="sec">Borrar todos los datos</button>
    <div class="vacio">Exportar/importar JSON y clave de API llegarán en la tarea 8.</div>`;
  document.getElementById('demo').onclick = async () => { await cargarDemo(); location.hash = '#/'; };
  document.getElementById('reset').onclick = async () => {
    if (!confirm('¿Borrar todos los datos de este dispositivo?')) return;
    for (const a of await db.todos('activos')) await db.borrarActivo(a.id);
    location.hash = '#/'; route();
  };
}

/* ---------- Router ---------- */
async function route() {
  const h = location.hash || '#/', p = h.split('/'), n = Number(p[p.length - 1]);
  document.getElementById('n-cartera').ariaCurrent = h !== '#/ajustes' ? 'page' : null;
  document.getElementById('n-ajustes').ariaCurrent = h === '#/ajustes' ? 'page' : null;
  try {
    if (h === '#/ajustes') await ajustes();
    else if (h === '#/activo/nuevo') await formActivo();
    else if (h.startsWith('#/activo/editar/')) await formActivo(n);
    else if (h.startsWith('#/activo/')) await detalle(n);
    else if (h.startsWith('#/operacion/nueva/')) await formOperacion(n);
    else if (h.startsWith('#/operacion/')) await formOperacion(null, n);
    else if (h.startsWith('#/dividendo/nuevo/')) await formDividendo(n);
    else if (h.startsWith('#/dividendo/')) await formDividendo(null, n);
    else await cartera();
  } catch (e) { $app.innerHTML = `<div class="vacio">Error: ${esc(e.message)}</div>`; }
  scrollTo(0, 0);
}
addEventListener('hashchange', route);
route();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
