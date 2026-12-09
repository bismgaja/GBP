import * as db from './db.js';
import { posicion, valoracion, totales, dividendoNeto } from './logic.js';

const $app = document.getElementById('app');
const eur = n => n == null ? '—' : n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
const pct = n => n == null ? '' : (n >= 0 ? '+' : '') + n.toLocaleString('es-ES', { maximumFractionDigits: 2 }) + ' %';
const cls = n => n == null ? '' : n >= 0 ? 'pos' : 'neg';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function cartera() {
  const [activos, ops, cots] = await Promise.all([db.todos('activos'), db.todos('operaciones'), db.todos('cotizaciones')]);
  const filas = activos.map(a => {
    const pos = posicion(ops.filter(o => o.activoId === a.id));
    const cot = cots.find(c => c.activoId === a.id);
    return { a, pos, cot, val: valoracion(pos, cot?.precio) };
  }).filter(f => f.pos.titulos > 0);
  const t = totales(filas);
  $app.innerHTML = `
    <header><h1>Mi cartera</h1></header>
    <div class="total"><div class="v num">${eur(t.valor)}</div>
      <div class="sub num"><span class="${cls(t.pl)}">${eur(t.pl)} ${pct(t.coste ? t.pl / t.coste * 100 : null)}</span> · coste ${eur(t.coste)}${t.sinPrecio ? ` · ${t.sinPrecio} sin cotización` : ''}</div></div>
    ${filas.length ? `<ul>${filas.map(({ a, pos, cot, val }) => `
      <li class="fila"><a href="#/activo/${a.id}"><b>${esc(a.nombre)}</b><div class="sub num">${pos.titulos} tít. · medio ${eur(pos.costeMedio)}</div></a>
      <div class="der num"><b>${eur(val.valor)}</b><div class="sub ${cls(val.pl)}">${eur(val.pl)} ${pct(val.plPct)}</div></div></li>`).join('')}</ul>`
      : `<div class="vacio">Aún no tienes posiciones. Carga datos de ejemplo en Ajustes para probar la app.</div>`}`;
}

async function detalle(id) {
  const [a, ops, divs] = await Promise.all([db.obtener('activos', id), db.porActivo('operaciones', id), db.porActivo('dividendos', id)]);
  if (!a) { $app.innerHTML = '<div class="vacio">Activo no encontrado.</div>'; return; }
  const p = posicion(ops);
  const por = (x, y) => y.fecha.localeCompare(x.fecha);
  $app.innerHTML = `
    <header><a href="#/" class="sub">‹ Cartera</a><h1>${esc(a.nombre)}</h1><div class="sub">${esc(a.ticker)} · ${esc(a.tipo)}</div></header>
    <div class="total"><div class="sub num">${p.titulos} títulos · coste medio ${eur(p.costeMedio)} · realizado ${eur(p.realizado)}</div></div>
    <h2>Operaciones</h2>
    ${ops.length ? `<ul>${[...ops].sort(por).map(o => `<li class="fila"><div><b>${o.tipo === 'compra' ? 'Compra' : 'Venta'}</b><div class="sub">${o.fecha}</div></div>
      <div class="der num">${o.titulos} × ${eur(o.precio)}<div class="sub">comisión ${eur(o.comisiones || 0)}</div></div></li>`).join('')}</ul>` : '<div class="vacio">Sin operaciones.</div>'}
    <h2>Dividendos</h2>
    ${divs.length ? `<ul>${[...divs].sort(por).map(d => `<li class="fila"><div class="sub">${d.fecha}</div>
      <div class="der num"><b>${eur(dividendoNeto(d))}</b><div class="sub">bruto ${eur(d.importeBruto)}</div></div></li>`).join('')}</ul>` : '<div class="vacio">Sin dividendos.</div>'}`;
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

async function cargarDemo() {
  if ((await db.todos('activos')).length) return;
  const id = await db.guardar('activos', { ticker: 'SAN.MC', isin: 'ES0113900J37', nombre: 'Banco Santander', tipo: 'acción' });
  await db.guardar('operaciones', { activoId: id, fecha: '2026-01-15', tipo: 'compra', titulos: 10, precio: 5, comisiones: 0 });
  await db.guardar('dividendos', { activoId: id, fecha: '2026-05-02', importeBruto: 4, retencion: 0.76 });
  await db.guardar('cotizaciones', { activoId: id, precio: 6.2, fechaActualizacion: new Date().toISOString() });
}

async function route() {
  const h = location.hash || '#/';
  document.getElementById('n-cartera').ariaCurrent = h === '#/' || h.startsWith('#/activo') ? 'page' : null;
  document.getElementById('n-ajustes').ariaCurrent = h === '#/ajustes' ? 'page' : null;
  try {
    if (h.startsWith('#/activo/')) await detalle(Number(h.split('/')[2]));
    else if (h === '#/ajustes') await ajustes();
    else await cartera();
  } catch (e) { $app.innerHTML = `<div class="vacio">Error: ${esc(e.message)}</div>`; }
}
addEventListener('hashchange', route);
route();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
