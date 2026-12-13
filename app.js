import * as db from './db.js';
import { prepararImportacion } from './csv.js';
import { crearLibro } from './exportar.js';
import { posicion, valoracion, totales, dividendoNeto, validarOperacion, retencionPorDefecto, validarDatos, canonico, claveTicker, migrarDatos, FORMATO, filtrarCatalogo, sumaGastos, gastosDeOperacion, gastosDeDividendo, estimarPrevisto, porAccionDe } from './logic.js';

const $app = document.getElementById('app');
const eur = n => n == null ? '—' : n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });
const pct = n => n == null ? '' : (n >= 0 ? '+' : '') + n.toLocaleString('es-ES', { maximumFractionDigits: 2 }) + ' %';
const cls = n => n == null ? '' : n >= 0 ? 'pos' : 'neg';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = s => { const t = String(s ?? '').trim().replace(',', '.'); return t === '' ? NaN : Number(t); };
const hoy = () => new Date().toLocaleDateString('sv-SE');
const por = (x, y) => y.fecha.localeCompare(x.fecha);
const DIAS_OBSOLETO = 5;
const dias = iso => Math.floor((Date.now() - new Date(iso)) / 864e5);
const fechaES = iso => new Date(iso).toLocaleDateString('es-ES');
const avisoPrecio = cot => !cot ? '<div><span class="p y">Sin precio</span></div>'
  : dias(cot.fechaActualizacion) > DIAS_OBSOLETO ? `<div><span class="p y">Precio de hace ${dias(cot.fechaActualizacion)} días</span></div>` : '';

/* ---------- Cartera activa ---------- */
/** Cartera con la que se trabaja: la guardada en este dispositivo o, si no existe, la primera. */
async function activa() {
  let cs = await db.todos('carteras');
  if (!cs.length) { await db.guardar('carteras', { nombre: 'Mi cartera', descripcion: '' }); cs = await db.todos('carteras'); }
  let id = null; try { id = Number(localStorage.getItem('carteraActiva')); } catch {}
  return cs.find(c => c.id === id) || cs[0];
}
const elegir = id => { try { localStorage.setItem('carteraActiva', String(id)); } catch {} };

/** Activos, operaciones y dividendos de una cartera, más los precios (compartidos por ticker). */
async function datos(c) {
  const [activos, ops, divs, precios] = await Promise.all([db.porCartera(c.id), db.todos('operaciones'), db.todos('dividendos'), db.todos('precios')]);
  const ids = new Set(activos.map(a => a.id));
  return { activos, ops: ops.filter(o => ids.has(o.activoId)), divs: divs.filter(d => ids.has(d.activoId)), precios };
}
const precioDe = (precios, a) => precios.find(p => p.ticker === claveTicker(a.ticker));
const fechaDia = iso => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };   // las fechas sin hora se formatean a mano: sin desfases de zona horaria
const eurAcc = n => n.toLocaleString('es-ES', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 4 });
const AV = [['#CCFBF1', '#0B5D5A'], ['#E0E7FF', '#3730A3'], ['#FEF3C7', '#8A3A0B'], ['#FFE4E6', '#9F1239'], ['#DDF7EA', '#066B45'], ['#F3E8FF', '#6B21A8']];
/** Avatar con las iniciales; el color sale del ticker, así cada valor siempre tiene el mismo. */
const avatar = a => { let h = 0; for (const ch of a.ticker) h = (h * 31 + ch.charCodeAt(0)) >>> 0; const [bg, fg] = AV[h % AV.length]; return `<div class="av" style="background:${bg};color:${fg}" aria-hidden="true">${esc(a.nombre.trim().slice(0, 2).toUpperCase())}</div>`; };
const COLORES_ALLOC = ['#fff', '#A7F3D0', '#FDE68A', '#C7D2FE', '#FBCFE8', '#ffffff66'];
const segmentado = (c, v) => `<div class="seg" role="radiogroup" aria-label="${esc(c.label)}">${c.opts.map(([k, t]) => `<label><input type="radio" name="${c.n}" value="${k}"${k == v ? ' checked' : ''}><span>${t}</span></label>`).join('')}</div>`;

/* ---------- Conceptos de gasto ---------- */
const AMBITO = { cv: ['compra', 'venta'], c: ['compra'], v: ['venta'], d: ['dividendo'], cvd: ['compra', 'venta', 'dividendo'] };
const NOMBRE_AMBITO = { cv: 'Compra y venta', c: 'Solo compra', v: 'Solo venta', d: 'Solo dividendos', cvd: 'Compra, venta y dividendos' };
const claveAmbito = ap => Object.entries(AMBITO).find(([, v]) => v.length === ap.length && v.every(t => ap.includes(t)))?.[0] ?? 'cvd';
const textoGastos = (gastos, ks) => (gastos || []).map(g => `${esc(ks.get(g.conceptoId)?.nombre ?? 'Concepto')} ${eur(g.importe)}`).join(' · ');
const mapaConceptos = async () => new Map((await db.todos('conceptos')).map(k => [k.id, k]));

/** Campos de gastos del formulario: un importe por concepto activo del tipo en curso (más los ya usados por el registro), total en vivo y «Añadir concepto…». */
function montarGastos(f, conceptos, { tipoDe, iniciales = [], aplicaNuevo, ph = () => '', resumen }) {
  const cont = f.querySelector('#gastos'), tot = f.querySelector('#totg');
  const valores = new Map(iniciales.map(g => [g.conceptoId, String(g.importe).replace('.', ',')]));
  const total = () => { let t = 0; cont.querySelectorAll('input[data-c]').forEach(i => { const n = num(i.value); if (n > 0) t += n; }); tot.textContent = `Total gastos: ${eur(t)}`; if (resumen) { const [l, v] = resumen(t); f.querySelector('#rlbl').textContent = l; f.querySelector('#rval').textContent = v; } };
  const pintar = () => {
    const t = tipoDe();
    const vis = conceptos.filter(c => (!c.archivado && c.aplica.includes(t)) || (valores.get(c.id) ?? '') !== '').sort((x, y) => x.orden - y.orden || x.id - y.id);
    cont.innerHTML = vis.map(c => `<label>${esc(c.nombre)}${c.archivado ? ' (archivado)' : ''} (€)<input data-c="${c.id}" name="g_${c.id}" type="text" inputmode="decimal" placeholder="${esc(ph(c))}" value="${esc(valores.get(c.id) ?? '')}" autocomplete="off"></label>`).join('')
      + '<button type="button" id="addc" class="dash">Añadir concepto…</button>';
    cont.querySelectorAll('input[data-c]').forEach(i => { i.oninput = () => { valores.set(+i.dataset.c, i.value); total(); }; });
    cont.querySelector('#addc').onclick = async () => {
      const nombre = (prompt('Nombre del nuevo concepto de gasto') || '').trim();
      if (!nombre) return;
      if (conceptos.some(c => c.nombre.toLowerCase() === nombre.toLowerCase())) { alert('Ya existe un concepto con ese nombre.'); return; }
      const nuevo = { nombre, aplica: aplicaNuevo(), grupo: 'mercado', archivado: false, orden: Math.max(0, ...conceptos.filter(c => c.orden < 99).map(c => c.orden)) + 1 };
      nuevo.id = await db.guardar('conceptos', nuevo);
      conceptos.push(nuevo); pintar();
    };
    total();
  };
  f.addEventListener('change', e => { if (e.target.name === 'tipo') pintar(); });
  f.addEventListener('input', total);
  pintar();
}
const BLOQUE_GASTOS = '<h2>Gastos</h2><div id="gastos"></div><p id="totg"></p><div class="resumen"><span id="rlbl"></span><b id="rval"></b></div>';

/** Lee los importes de gastos del formulario. Devuelve { gastos, total } o { error }. */
function leerGastos(v, conceptos) {
  const gastos = [];
  for (const c of conceptos) {
    const raw = v[`g_${c.id}`];
    if (raw == null || raw.trim() === '') continue;
    const n = num(raw);
    if (!(n >= 0)) return { error: `Importe no válido en «${c.nombre}».` };
    if (n > 0) gastos.push({ conceptoId: c.id, importe: Math.round(n * 1e4) / 1e4 });
  }
  return { gastos, total: Math.round(sumaGastos(gastos) * 1e4) / 1e4 };
}

/* ---------- Formulario genérico ---------- */
const campo = (c, v) => `<label>${c.label}${c.type === 'select'
  ? `<select name="${c.n}">${c.opts.map(([k, t]) => `<option value="${k}"${k == v ? ' selected' : ''}>${t}</option>`).join('')}</select>`
  : c.type === 'area' ? `<textarea name="${c.n}" rows="3">${esc(v)}</textarea>`
  : `<input name="${c.n}" type="${c.type === 'date' ? 'date' : 'text'}"${c.type === 'num' ? ' inputmode="decimal"' : ''} value="${esc(v)}"${c.req ? ' required' : ''} autocomplete="off">`}</label>`;

function formulario({ titulo, volver, campos, valores = {}, guardar, borrar, trasBorrar, msgBorrar, msgDup, nota, extra = '', despues = '', alMontar }) {
  $app.innerHTML = `<header><a href="${volver}" class="sub">‹ Volver</a><h1>${titulo}</h1></header>
    <form id="f">${extra}${campos.map(c => c.type === 'seg' ? segmentado(c, valores[c.n]) : campo(c, valores[c.n])).join('')}${despues}${nota ? `<p class="sub" style="padding:0 16px">${nota}</p>` : ''}<p id="err" class="neg" role="alert"></p>
    <button type="submit">Guardar</button>${borrar ? '<button type="button" id="del" class="sec">Borrar</button>' : ''}</form>`;
  const f = document.getElementById('f'), err = document.getElementById('err');
  const intentar = async (fn, destino) => {
    try { const m = await fn(); if (m) err.textContent = m; else location.hash = destino; }
    catch (e) { err.textContent = e.name === 'ConstraintError' ? (msgDup || 'Ya existe un registro con esos datos.') : e.message; }
  };
  f.onsubmit = e => { e.preventDefault(); intentar(() => guardar(Object.fromEntries(new FormData(f))), volver); };
  alMontar?.(f);
  if (borrar) document.getElementById('del').onclick = () => confirm(msgBorrar || '¿Borrar? No se puede deshacer.') && intentar(borrar, trasBorrar || volver);
}

/* ---------- Carteras ---------- */
async function carteras() {
  const [cs, activos, act] = await Promise.all([db.todos('carteras'), db.todos('activos'), activa()]);
  $app.innerHTML = `<header><a href="#/" class="sub">‹ Cartera</a><h1>Carteras</h1></header>
    <ul>${cs.map(c => `<li class="fila"><a class="fl" href="#/cartera/${c.id}"><div><b>${esc(c.nombre)}</b>${c.id === act.id ? ' <span class="sub">· activa</span>' : ''}<div class="sub">${esc(c.descripcion)}</div></div>
      <div class="der sub num">${activos.filter(a => a.carteraId === c.id).length} activos</div></a></li>`).join('')}</ul>
    <div class="acc"><a class="btn" href="#/cartera/nueva">Nueva cartera</a></div>
    <div class="vacio">La cartera activa se elige con el selector de la pantalla Cartera.</div>`;
}

async function formCartera(id) {
  const c = id ? await db.obtener('carteras', id) : null;
  if (id && !c) return noEncontrado();
  const todas = await db.todos('carteras');
  formulario({
    titulo: c ? 'Editar cartera' : 'Nueva cartera', volver: c ? '#/carteras' : '#/',
    campos: [{ n: 'nombre', label: 'Nombre', req: true }, { n: 'descripcion', label: 'Descripción (opcional)', type: 'area' }],
    valores: c || {}, msgDup: 'Ya existe una cartera con ese nombre.',
    guardar: async v => {
      const nombre = v.nombre.trim();
      if (!nombre) return 'El nombre es obligatorio.';
      if (todas.some(x => x.id !== c?.id && x.nombre.toLowerCase() === nombre.toLowerCase())) return 'Ya existe una cartera con ese nombre.';
      const nid = await db.guardar('carteras', { ...(c || {}), nombre, descripcion: v.descripcion.trim() });
      if (!c) elegir(nid);
    },
    borrar: c && (async () => {
      if (todas.length <= 1) return 'No puedes borrar la última cartera.';
      await db.borrarCartera(id);
    }),
    msgBorrar: 'Se borrarán la cartera y todos sus activos, operaciones y dividendos. ¿Continuar?', trasBorrar: '#/carteras'
  });
}

/* ---------- Activos ---------- */
let _catalogo;
/** Catálogo de valores de BME (bme.json, generado por scripts/actualizar_bme.py). Si no existe o está vacío, el formulario funciona a mano. */
async function catalogo() {
  if (_catalogo) return _catalogo;
  try { const r = await fetch('bme.json'); _catalogo = await r.json(); } catch { _catalogo = { valores: [] }; }
  if (!Array.isArray(_catalogo.valores)) _catalogo = { valores: [] };
  return _catalogo;
}

async function formActivo(id) {
  const a = id ? await db.obtener('activos', id) : null;
  if (id && !a) return noEncontrado();
  const c = a ? { id: a.carteraId } : await activa();
  const cat = a ? null : await catalogo(), vals = cat?.valores || [];
  const extra = a ? '' : vals.length
    ? `<label>Buscar en BME (${vals.length} valores${cat.generado ? `, actualizado ${fechaES(cat.generado)}` : ''})<input id="q" type="search" placeholder="Nombre, ticker o ISIN" autocomplete="off"></label>
       <label>Valor de BME<select id="bme"></select></label>`
    : '<p class="sub" style="padding:0 16px">El catálogo de BME aún no está cargado: escribe los datos a mano.</p>';
  formulario({
    titulo: a ? 'Editar activo' : 'Nuevo activo', volver: a ? `#/activo/${id}` : '#/', extra,
    alMontar: f => {
      if (!vals.length || a) return;
      const q = f.querySelector('#q'), sel = f.querySelector('#bme');
      const pintar = () => {
        const r = filtrarCatalogo(vals, q.value);
        sel.innerHTML = `<option value="">— ${r.length}${r.length === 200 ? '+' : ''} resultados —</option>` + r.map(({ v, i }) => `<option value="${i}">${esc(v.nombre)}${v.ticker ? ` (${esc(v.ticker)})` : ''}</option>`).join('');
      };
      q.oninput = pintar; pintar();
      sel.onchange = () => {
        const v = vals[Number(sel.value)];
        if (sel.value === '' || !v) return;
        f.elements.ticker.value = v.ticker || ''; f.elements.isin.value = v.isin || ''; f.elements.nombre.value = v.nombre || '';
        if ([...f.elements.tipo.options].some(o => o.value === v.tipo)) f.elements.tipo.value = v.tipo;
      };
    },
    campos: [
      { n: 'ticker', label: 'Ticker (ej. SAN)', req: true }, { n: 'isin', label: 'ISIN (opcional)' },
      { n: 'nombre', label: 'Nombre', req: true },
      { n: 'tipo', label: 'Tipo', type: 'select', opts: [['acción', 'Acción'], ['ETF', 'ETF'], ['fondo', 'Fondo']] }],
    valores: a || { tipo: 'acción' }, msgDup: 'Ya existe un activo con ese ticker en esta cartera.',
    guardar: async v => {
      const ticker = v.ticker.trim().toUpperCase();
      if ((await db.porCartera(c.id)).some(x => x.id !== id && claveTicker(x.ticker) === claveTicker(ticker))) return 'Ya existe un activo con ese ticker en esta cartera.';
      await db.guardar('activos', { ...(a || {}), carteraId: c.id, ticker, isin: v.isin.trim().toUpperCase(), nombre: v.nombre.trim(), tipo: v.tipo });
    },
    borrar: a && (() => db.borrarActivo(id)), trasBorrar: '#/'
  });
}

/* ---------- Operaciones ---------- */
async function formOperacion(activoId, opId) {
  const op = opId ? await db.obtener('operaciones', opId) : null;
  if (opId && !op) return noEncontrado();
  const aid = op ? op.activoId : activoId;
  const [ops, conceptos] = await Promise.all([db.porActivo('operaciones', aid), db.todos('conceptos')]);
  formulario({
    titulo: op ? 'Editar operación' : 'Nueva operación', volver: `#/activo/${aid}`,
    campos: [
      { n: 'tipo', label: 'Tipo de operación', type: 'seg', opts: [['compra', 'Compra'], ['venta', 'Venta']] },
      { n: 'fecha', label: 'Fecha', type: 'date', req: true },
      { n: 'titulos', label: 'Títulos', type: 'num', req: true }, { n: 'precio', label: 'Precio por título (€)', type: 'num', req: true }],
    valores: op || { fecha: hoy(), tipo: 'compra' }, despues: BLOQUE_GASTOS,
    alMontar: f => montarGastos(f, conceptos, { tipoDe: () => f.elements.tipo.value, iniciales: op ? (op.gastos ?? gastosDeOperacion(op)) : [], aplicaNuevo: () => ['compra', 'venta'],
      resumen: t => { const base = (num(f.elements.titulos.value) || 0) * (num(f.elements.precio.value) || 0); return f.elements.tipo.value === 'compra' ? ['Coste de la operación', eur(base + t)] : ['Importe neto de la venta', eur(base - t)]; } }),
    guardar: async v => {
      const g = leerGastos(v, conceptos);
      if (g.error) return g.error;
      const o = { ...(op || {}), activoId: aid, fecha: v.fecha, tipo: v.tipo, titulos: num(v.titulos), precio: num(v.precio), comisiones: g.total, gastos: g.gastos };
      if ([o.titulos, o.precio].some(Number.isNaN)) return 'Revisa los importes: deben ser números.';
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
/** Alta/edición de un dividendo. Con previstoId registra el cobro de un dividendo previsto (importes precargados). */
async function formDividendo(activoId, divId, previstoId) {
  const d = divId ? await db.obtener('dividendos', divId) : null;
  if (divId && !d) return noEncontrado();
  const p = previstoId ? await db.obtener('previstos', previstoId) : null;
  if (previstoId && (!p || p.estado !== 'pendiente')) return noEncontrado();
  const aid = d ? d.activoId : p ? p.activoId : activoId;
  const [conceptos, opsA] = await Promise.all([db.todos('conceptos'), db.porActivo('operaciones', aid)]);
  const retencionC = conceptos.find(c => c.sistema === 'retencion');
  const nuevo = !d;
  const valores = d || (p ? { fecha: p.fecha, importeBruto: String(estimarPrevisto(opsA, p).bruto).replace('.', ',') } : { fecha: hoy() });
  formulario({
    titulo: d ? 'Editar dividendo' : p ? 'Registrar cobro' : 'Nuevo dividendo', volver: p ? '#/calendario' : `#/activo/${aid}`,
    campos: [{ n: 'fecha', label: 'Fecha de cobro', type: 'date', req: true }, { n: 'importeBruto', label: 'Importe bruto (€)', type: 'num', req: true }],
    valores, despues: BLOQUE_GASTOS, nota: nuevo ? 'Si dejas la retención fiscal vacía se aplica el 19 % del bruto. Escribe 0 si no hay retención.' : '',
    alMontar: f => montarGastos(f, conceptos, { tipoDe: () => 'dividendo', iniciales: d ? (d.gastos ?? gastosDeDividendo(d)) : [], aplicaNuevo: () => ['dividendo'], resumen: t => ['Neto del dividendo', eur((num(f.elements.importeBruto.value) || 0) - t)], ph: c => nuevo && c.sistema === 'retencion' ? '19 % del bruto' : '' }),
    guardar: async v => {
      const bruto = num(v.importeBruto);
      if (!(bruto >= 0)) return 'El importe bruto debe ser un número.';
      const g = leerGastos(v, conceptos);
      if (g.error) return g.error;
      let gastos = g.gastos;
      if (nuevo && retencionC && (v[`g_${retencionC.id}`] ?? '').trim() === '') {
        const r = retencionPorDefecto(bruto);
        if (r > 0) gastos = [{ conceptoId: retencionC.id, importe: r }, ...gastos];
      }
      const total = Math.round(sumaGastos(gastos) * 1e4) / 1e4;
      if (total > bruto) return 'Las deducciones superan el importe bruto.';
      const nd = { ...(d || {}), activoId: aid, fecha: v.fecha, importeBruto: bruto, retencion: total, gastos };
      if (p) await db.registrarCobro(previstoId, nd); else await db.guardar('dividendos', nd);
    },
    borrar: d && (() => db.borrarDividendo(divId))
  });
}

/* ---------- Dividendos previstos ---------- */
async function formPrevisto(id) {
  const p = id ? await db.obtener('previstos', id) : null;
  if (id && (!p || p.estado !== 'pendiente')) return noEncontrado();
  const [cs, act, activos] = await Promise.all([db.todos('carteras'), activa(), db.todos('activos')]);
  const todas = ambitoCal() === 'todas', nomC = new Map(cs.map(c => [c.id, c.nombre]));
  const lista = activos.filter(a => p ? a.id === p.activoId : todas || a.carteraId === act.id).sort((x, y) => x.nombre.localeCompare(y.nombre));
  if (!lista.length) { $app.innerHTML = '<header><a href="#/calendario" class="sub">‹ Dividendos</a><h1>Dividendo previsto</h1></header><div class="vacio">Primero añade un activo a la cartera.</div>'; return; }
  formulario({
    titulo: p ? 'Editar dividendo previsto' : 'Nuevo dividendo previsto', volver: '#/calendario',
    campos: [
      { n: 'activoId', label: 'Valor', type: 'select', opts: lista.map(a => [a.id, `${esc(a.nombre)}${cs.length > 1 ? ` · ${esc(nomC.get(a.carteraId))}` : ''}`]) },
      { n: 'fecha', label: 'Fecha prevista de cobro', type: 'date', req: true },
      { n: 'porAccion', label: 'Dividendo por acción (€)', type: 'num', req: true }],
    valores: p ? { ...p, porAccion: String(p.porAccion).replace('.', ',') } : { fecha: hoy() },
    nota: 'El bruto se estima con los títulos que tengas en esa fecha.',
    guardar: async v => {
      const porAccion = num(v.porAccion);
      if (!(porAccion > 0)) return 'El dividendo por acción debe ser un número mayor que 0.';
      await db.guardar('previstos', { ...(p || {}), activoId: Number(v.activoId), fecha: v.fecha, porAccion, estado: p?.estado ?? 'pendiente', dividendoId: p?.dividendoId ?? null });
    },
    borrar: p && (() => db.borrar('previstos', id))
  });
}

/* ---------- Gestión de conceptos de gasto ---------- */
async function conceptos() {
  const ks = (await db.todos('conceptos')).sort((x, y) => x.orden - y.orden || x.id - y.id);
  const fila = k => `<li class="fila"><a class="fl" href="#/concepto/${k.id}"><div><b>${esc(k.nombre)}</b>${k.sistema ? ' <span class="sub">· de sistema</span>' : ''}
    <div class="sub">${NOMBRE_AMBITO[claveAmbito(k.aplica)]} · ${k.grupo === 'banco' ? 'banco' : 'mercado'}</div></div><div class="der sub num">orden ${k.orden}</div></a></li>`;
  const act = ks.filter(k => !k.archivado), arch = ks.filter(k => k.archivado);
  $app.innerHTML = `<header><a href="#/ajustes" class="sub">‹ Ajustes</a><h1>Conceptos de gasto</h1></header>
    <ul>${act.map(fila).join('')}</ul>
    <div class="acc"><a class="btn" href="#/concepto/nuevo">Nuevo concepto</a></div>
    ${arch.length ? `<h2>Archivados</h2><ul>${arch.map(fila).join('')}</ul>` : ''}
    <div class="vacio">Los conceptos que ya se han usado no se pueden borrar: se archivan y siguen apareciendo en el histórico. El grupo (mercado o banco) solo afecta al Excel.</div>`;
}

async function formConcepto(id) {
  const k = id ? await db.obtener('conceptos', id) : null;
  if (id && !k) return noEncontrado();
  const todos = await db.todos('conceptos');
  formulario({
    titulo: k ? 'Editar concepto' : 'Nuevo concepto', volver: '#/conceptos',
    campos: [
      { n: 'nombre', label: 'Nombre', req: true },
      { n: 'aplica', label: 'Se usa en', type: 'select', opts: Object.entries(NOMBRE_AMBITO) },
      { n: 'grupo', label: 'Grupo (para el Excel)', type: 'select', opts: [['mercado', 'Gastos de mercado'], ['banco', 'Comisión del banco']] },
      { n: 'orden', label: 'Orden en los formularios (menor = antes)', type: 'num', req: true },
      { n: 'estado', label: 'Estado', type: 'select', opts: [['activo', 'Activo'], ['archivado', 'Archivado']] }],
    valores: k ? { ...k, aplica: claveAmbito(k.aplica), estado: k.archivado ? 'archivado' : 'activo' }
      : { aplica: 'cv', grupo: 'mercado', estado: 'activo', orden: Math.max(0, ...todos.filter(x => x.orden < 99).map(x => x.orden)) + 1 },
    msgDup: 'Ya existe un concepto con ese nombre.',
    guardar: async v => {
      const nombre = v.nombre.trim(), orden = num(v.orden);
      if (!nombre) return 'El nombre es obligatorio.';
      if (todos.some(x => x.id !== id && x.nombre.toLowerCase() === nombre.toLowerCase())) return 'Ya existe un concepto con ese nombre.';
      if (!Number.isFinite(orden)) return 'El orden debe ser un número.';
      const aplica = AMBITO[v.aplica];
      if (k?.sistema === 'retencion' && !aplica.includes('dividendo')) return 'La retención fiscal debe poder usarse en dividendos.';
      if (k?.sistema && v.estado === 'archivado') return 'Es un concepto de sistema: no se puede archivar.';
      await db.guardar('conceptos', { ...(k || {}), nombre, aplica: [...aplica], grupo: v.grupo, orden, archivado: v.estado === 'archivado' });
    },
    borrar: k && !k.sistema && (async () => {
      const usos = await db.usosConcepto(id);
      if (usos > 0) {
        if (!confirm(`«${k.nombre}» se ha usado en ${usos} registros y no se puede borrar. ¿Archivarlo?`)) return 'No se ha borrado.';
        await db.guardar('conceptos', { ...k, archivado: true });
        return null;
      }
      await db.borrar('conceptos', id);
    }),
    msgBorrar: 'Se borrará el concepto. Si ya se ha usado, se te ofrecerá archivarlo. ¿Continuar?'
  });
}

/* ---------- Pantallas ---------- */
const noEncontrado = () => { $app.innerHTML = '<div class="vacio">No encontrado. <a href="#/">Volver a la cartera</a></div>'; };

async function cartera() {
  const [c, cs] = await Promise.all([activa(), db.todos('carteras')]);
  const { activos, ops, divs, precios } = await datos(c);
  const todas = activos.map(a => {
    const pos = posicion(ops.filter(o => o.activoId === a.id)), cot = precioDe(precios, a);
    return { a, pos, cot, val: valoracion(pos, cot?.precio) };
  });
  const filas = todas.filter(f => f.pos.titulos > 0), cerradas = todas.filter(f => !f.pos.titulos);
  const t = totales(filas), anio = String(new Date().getFullYear());
  const netoAnio = divs.filter(d => d.fecha.startsWith(anio)).reduce((s, d) => s + dividendoNeto(d), 0);
  const ord = filas.filter(f => f.val.valor > 0).sort((x, y) => y.val.valor - x.val.valor);
  const partes = [...ord.slice(0, 5).map(f => f.val.valor), ...(ord.length > 5 ? [ord.slice(5).reduce((s, f) => s + f.val.valor, 0)] : [])];
  const alloc = partes.length ? `<div class="alloc" aria-hidden="true">${partes.map((v, i) => `<i style="flex:${v};background:${COLORES_ALLOC[i]}"></i>`).join('')}</div>` : '';
  $app.innerHTML = `
    <header style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px"><div><div class="sub">Cartera activa</div>
      <select id="sel" aria-label="Cartera activa">${cs.map(x => `<option value="${x.id}"${x.id === c.id ? ' selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select>
      ${c.descripcion ? `<div class="sub">${esc(c.descripcion)}</div>` : ''}</div><a class="sub" style="font-weight:800;color:var(--pri);padding-top:2px" href="#/carteras">Gestionar</a></header>
    <div class="hero"><div class="lbl">Valor de la cartera</div><div class="big">${eur(t.valor)}</div>
      <span class="p pill">${t.pl >= 0 ? '▲' : '▼'} ${eur(Math.abs(t.pl))}${t.coste ? ` · ${pct(t.pl / t.coste * 100)}` : ''}</span>${alloc}
      <div class="fila2"><span>Coste ${eur(t.coste)}${t.sinPrecio ? ` · ${t.sinPrecio} sin cotización` : ''}</span><span>Dividendos ${anio} +${eur(netoAnio)}</span></div></div>
    <div class="acc"><a class="btn" href="#/activo/nuevo">＋ Añadir activo</a><a class="btn sec" href="#/precios">Actualizar precios</a></div>
    ${filas.length ? `<div style="display:flex;justify-content:space-between;padding:16px 20px 8px"><b style="font-size:1.05rem">Posiciones</b><span class="sub">${filas.length} activos</span></div><ul>${filas.map(({ a, pos, val, cot }) => `
      <li class="fila"><a class="fl" href="#/activo/${a.id}">${avatar(a)}<div style="flex:1;min-width:0"><b>${esc(a.nombre)}</b><div class="sub">${pos.titulos} tít. · medio ${eur(pos.costeMedio)}</div>${avisoPrecio(cot)}</div>
      <div class="der"><b>${eur(val.valor)}</b>${val.plPct != null ? `<div><span class="p ${val.pl >= 0 ? 'g' : 'r'}">${pct(val.plPct)}</span></div>` : ''}</div></a></li>`).join('')}</ul>`
      : '<div class="vacio">Esta cartera no tiene posiciones. Añade un activo y registra tu primera compra.</div>'}
    ${cerradas.length ? `<h2>Sin posición</h2><ul>${cerradas.map(({ a, pos }) => `<li class="fila"><a class="fl" href="#/activo/${a.id}">${avatar(a)}<div style="flex:1"><b>${esc(a.nombre)}</b><div class="sub">${esc(a.ticker)}</div></div><div class="der sub">realizado ${eur(pos.realizado)}</div></a></li>`).join('')}</ul>` : ''}`;
  document.getElementById('sel').onchange = e => { elegir(Number(e.target.value)); route(); };
}

async function detalle(id) {
  const [a, ops, divs] = await Promise.all([db.obtener('activos', id), db.porActivo('operaciones', id), db.porActivo('dividendos', id)]);
  if (!a) return noEncontrado();
  const [cot, ks] = await Promise.all([db.obtener('precios', claveTicker(a.ticker)), mapaConceptos()]);
  const p = posicion(ops), val = valoracion(p, cot?.precio);
  $app.innerHTML = `
    <header><a href="#/" class="sub">‹ Cartera</a><h1>${esc(a.nombre)}</h1><div class="sub">${esc(a.ticker)} · ${esc(a.tipo)}</div></header>
    <div class="hero"><div class="lbl">Valor actual</div><div class="big">${eur(val.valor)}</div>
      ${val.pl != null ? `<span class="p pill">${val.pl >= 0 ? '▲' : '▼'} ${eur(Math.abs(val.pl))} ${pct(val.plPct)}</span>` : ''}
      <div class="fila2"><span>${p.titulos} títulos · medio ${eur(p.costeMedio)}</span><span>Precio ${eur(cot?.precio)}</span></div>
      <div class="fila2"><span>Realizado ${eur(p.realizado)}</span><span></span></div></div>
    <div style="padding:8px 20px 0">${avisoPrecio(cot)}</div>
    <div class="acc"><a class="btn" href="#/operacion/nueva/${id}">Nueva operación</a><a class="btn" href="#/dividendo/nuevo/${id}">Nuevo dividendo</a><a class="btn sec" href="#/activo/editar/${id}">Editar activo</a></div>
    <h2>Operaciones</h2>
    ${ops.length ? `<ul>${[...ops].sort(por).map(o => `<li class="fila"><a class="fl" href="#/operacion/${o.id}"><div><b>${o.tipo === 'compra' ? 'Compra' : 'Venta'}</b><div class="sub">${o.fecha}</div>${o.gastos?.length ? `<div class="sub">${textoGastos(o.gastos, ks)}</div>` : ''}</div>
      <div class="der num">${o.titulos} × ${eur(o.precio)}<div class="sub">gastos ${eur(o.comisiones || 0)}</div></div></a></li>`).join('')}</ul>` : '<div class="vacio">Sin operaciones.</div>'}
    <h2>Dividendos</h2>
    ${divs.length ? `<ul>${[...divs].sort(por).map(d => `<li class="fila"><a class="fl" href="#/dividendo/${d.id}"><div><div class="sub">${d.fecha}</div>${d.gastos?.length ? `<div class="sub">${textoGastos(d.gastos, ks)}</div>` : ''}</div>
      <div class="der num"><b>${eur(dividendoNeto(d))}</b><div class="sub">bruto ${eur(d.importeBruto)} · deducido ${eur(d.retencion)}</div></div></a></li>`).join('')}</ul>` : '<div class="vacio">Sin dividendos.</div>'}`;
}

const ambitoCal = () => { try { return localStorage.getItem('calAmbito') === 'todas' ? 'todas' : 'activa'; } catch { return 'activa'; } };
const MES = m => { const n = new Date(2000, m - 1, 1).toLocaleDateString('es-ES', { month: 'long' }); return n[0].toUpperCase() + n.slice(1); };

let vistaCal = 'prox';
const MES3 = m => new Date(2000, m - 1, 1).toLocaleDateString('es-ES', { month: 'short' }).replace('.', '').toUpperCase();

async function calendario() {
  const [cs, act, todosA, ops, divs, prevs] = await Promise.all([db.todos('carteras'), activa(), db.todos('activos'), db.todos('operaciones'), db.todos('dividendos'), db.todos('previstos')]);
  const todas = ambitoCal() === 'todas', nomC = new Map(cs.map(c => [c.id, c.nombre]));
  const activos = todosA.filter(a => todas || a.carteraId === act.id), A = new Map(activos.map(a => [a.id, a]));
  const opsDe = id => ops.filter(o => o.activoId === id);
  const quien = a => esc(a.nombre) + (todas && cs.length > 1 ? ` <span class="sub">· ${esc(nomC.get(a.carteraId))}</span>` : '');
  const hoyISO = hoy(), lim = new Date(); lim.setFullYear(lim.getFullYear() + 1);
  const limiteISO = lim.toLocaleDateString('sv-SE');

  const prox = prevs.filter(p => p.estado === 'pendiente' && A.has(p.activoId)).sort((x, y) => x.fecha.localeCompare(y.fecha))
    .map(p => ({ p, a: A.get(p.activoId), est: estimarPrevisto(opsDe(p.activoId), p), d: Math.round((Date.parse(p.fecha) - Date.parse(hoyISO)) / 864e5) }));
  const previsto12 = prox.filter(x => x.p.fecha >= hoyISO && x.p.fecha <= limiteISO).reduce((t, x) => t + x.est.bruto, 0);
  const barras = Array.from({ length: 12 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + i); const k = d.toLocaleDateString('sv-SE').slice(0, 7); return prox.filter(x => x.p.fecha.startsWith(k)).reduce((s, x) => s + x.est.bruto, 0); });
  const max = Math.max(...barras, 1), primero = barras.findIndex(v => v > 0);
  const rects = barras.map((v, i) => { const h = Math.max(4, Math.round(v / max * 40)); return `<rect x="${i * 25}" y="${44 - h}" width="18" height="${h}" rx="4" fill="${i === primero ? '#FBBF24' : '#fff'}" fill-opacity="${i === primero ? 1 : 0.45}"/>`; }).join('');

  const cobrados = divs.filter(d => A.has(d.activoId)).sort(por);
  const netoAnio = cobrados.filter(d => d.fecha.startsWith(hoyISO.slice(0, 4))).reduce((s, d) => s + dividendoNeto(d), 0);
  const anios = new Map();
  for (const d of cobrados) {
    const y = d.fecha.slice(0, 4), m = d.fecha.slice(5, 7);
    const Y = anios.get(y) ?? anios.set(y, { bruto: 0, neto: 0, meses: new Map() }).get(y);
    const M = Y.meses.get(m) ?? Y.meses.set(m, { bruto: 0, neto: 0, filas: [] }).get(m);
    for (const T of [Y, M]) { T.bruto += d.importeBruto; T.neto += dividendoNeto(d); }
    M.filas.push(d);
  }
  const fila = d => {
    let pa = null; try { pa = porAccionDe(opsDe(d.activoId), d); } catch {}
    return `<li class="fila"><a class="fl" href="#/dividendo/${d.id}"><div class="tile" style="background:var(--g-bg);color:var(--pos)"><b>${d.fecha.slice(8, 10)}</b><span>${MES3(+d.fecha.slice(5, 7))}</span></div>
      <div style="flex:1;min-width:0"><b>${quien(A.get(d.activoId))}</b><div class="sub">${pa ? `${eurAcc(pa)}/acc · ` : ''}deducido ${eur(d.retencion)}</div></div>
      <div class="der"><b>${eur(dividendoNeto(d))}</b><div class="sub">bruto ${eur(d.importeBruto)}</div></div></a></li>`;
  };
  const tarjeta = ({ p, a, est, d }) => `<li class="fila" style="display:block"><a class="fl" href="#/previsto/${p.id}"><div class="tile${d < 0 ? ' r' : ''}"><b>${p.fecha.slice(8, 10)}</b><span>${MES3(+p.fecha.slice(5, 7))}</span></div>
      <div style="flex:1;min-width:0"><b>${quien(a)}</b><div class="sub${d < 0 ? ' neg' : ''}">${eurAcc(p.porAccion)}/acc × ${est.titulos} tít. · ${d < 0 ? `vencido hace ${-d} d` : d === 0 ? 'hoy' : `en ${d} d`}</div></div>
      <div class="der"><b>${est.titulos ? eur(est.bruto) : '—'}</b></div></a><div style="padding:0 14px 12px"><a class="btn" style="margin:0" href="#/previsto/cobro/${p.id}">Registrar cobro</a></div></li>`;
  $app.innerHTML = `<header><h1>Dividendos</h1>
      <select id="amb" aria-label="Ámbito" style="font-size:.9rem;margin:6px 0 0;width:auto"><option value="activa">Cartera activa: ${esc(act.nombre)}</option><option value="todas"${todas ? ' selected' : ''}>Todas las carteras</option></select></header>
    <div class="hero ind"><div class="lbl">Previsto próximos 12 meses · bruto</div><div class="big">${eur(previsto12)}</div>
      <svg class="bars" viewBox="0 0 300 44" aria-hidden="true">${rects}</svg>
      <div class="fila2"><span>Cobrado ${hoyISO.slice(0, 4)} · neto ${eur(netoAnio)}</span><span>${prox.length} pendientes</span></div></div>
    <div class="seg"><button type="button" id="v-prox" class="${vistaCal === 'prox' ? 'on' : ''}">Próximos</button><button type="button" id="v-cob" class="${vistaCal === 'cob' ? 'on' : ''}">Cobrados</button></div>
    ${vistaCal === 'prox' ? `<ul>${prox.map(tarjeta).join('')}</ul>${prox.length ? '' : '<div class="vacio">No hay dividendos previstos. Añade uno con «Nuevo dividendo previsto».</div>'}
      <div class="acc"><a class="btn sec" href="#/previsto/nuevo">＋ Nuevo dividendo previsto</a></div>`
    : anios.size ? [...anios].sort((x, y) => y[0].localeCompare(x[0])).map(([y, Y]) => `<h2>${y} · neto ${eur(Y.neto)} <span class="sub">(bruto ${eur(Y.bruto)})</span></h2>
      ${[...Y.meses].sort((x, z) => z[0].localeCompare(x[0])).map(([m, M]) => `<div class="sub" style="padding:6px 20px"><b>${MES(+m)}</b> · neto ${eur(M.neto)}</div><ul>${M.filas.map(fila).join('')}</ul>`).join('')}`).join('')
      : '<div class="vacio">Aún no hay dividendos cobrados.</div>'}`;
  document.getElementById('amb').onchange = e => { try { localStorage.setItem('calAmbito', e.target.value); } catch {} route(); };
  document.getElementById('v-prox').onclick = () => { vistaCal = 'prox'; route(); };
  document.getElementById('v-cob').onclick = () => { vistaCal = 'cob'; route(); };
}

async function formPrecios() {
  const c = await activa(), { activos, ops, precios } = await datos(c);
  const filas = activos.map(a => ({ a, pos: posicion(ops.filter(o => o.activoId === a.id)), cot: precioDe(precios, a) })).filter(f => f.pos.titulos > 0);
  if (!filas.length) { $app.innerHTML = `<header><a href="#/" class="sub">‹ Cartera</a><h1>Actualizar precios</h1></header><div class="vacio">«${esc(c.nombre)}» no tiene posiciones abiertas.</div>`; return; }
  formulario({
    titulo: `Precios · ${esc(c.nombre)}`, volver: '#/',
    nota: 'Solo se actualizan los precios que cambies. Un precio vale para ese ticker en todas las carteras.',
    campos: filas.map(({ a, cot }) => ({ n: `p_${a.id}`, type: 'num',
      label: `${esc(a.nombre)} (${esc(a.ticker)}) · ${cot ? `último ${eur(cot.precio)}, ${fechaES(cot.fechaActualizacion)}` : 'sin precio'}` })),
    valores: Object.fromEntries(filas.filter(f => f.cot).map(f => [`p_${f.a.id}`, String(f.cot.precio).replace('.', ',')])),
    guardar: async v => {
      const cambios = [];
      for (const { a, cot } of filas) {
        const raw = v[`p_${a.id}`].trim();
        if (raw === '') continue;
        const n = num(raw);
        if (!(n > 0)) return `Precio no válido en ${a.nombre}: debe ser un número mayor que 0.`;
        if (n !== cot?.precio) cambios.push({ ticker: claveTicker(a.ticker), precio: n, fechaActualizacion: new Date().toISOString() });
      }
      for (const p of cambios) await db.guardar('precios', p);
    }
  });
}

async function cargarDemo(c) {
  if ((await db.porCartera(c.id)).length) return;
  const id = await db.guardar('activos', { carteraId: c.id, ticker: 'SAN.MC', isin: 'ES0113900J37', nombre: 'Banco Santander', tipo: 'acción' });
  await db.guardar('operaciones', { activoId: id, fecha: '2026-01-15', tipo: 'compra', titulos: 10, precio: 5, comisiones: 0, gastos: [] });
  await db.guardar('dividendos', { activoId: id, fecha: '2026-05-02', importeBruto: 4, retencion: 0.76, gastos: gastosDeDividendo({ importeBruto: 4, retencion: 0.76 }) });
  await db.guardar('precios', { ticker: 'SAN', precio: 6.2, fechaActualizacion: new Date().toISOString() });
}

/* ---------- Importar CSV (en la cartera activa) ---------- */
async function leerTexto(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}

async function previaCSV(file) {
  const c = await activa(), [d, todosActivos] = await Promise.all([datos(c), db.todos('activos')]);
  const p = prepararImportacion(await leerTexto(file), d.activos, d.ops, d.divs, { carteraId: c.id, sigActivoId: Math.max(0, ...todosActivos.map(a => a.id)) + 1 });
  const $prev = document.getElementById('prev'), say = t => { document.getElementById('msg').textContent = t; };
  $prev.innerHTML = '';
  if (p.fatal) return p.fatal;
  const nC = p.operaciones.filter(o => o.tipo === 'compra').length, nV = p.operaciones.length - nC;
  const total = p.operaciones.length + p.dividendos.length;
  $prev.innerHTML = `<div class="sub">
    <p>${total ? `Se importarán en «${esc(c.nombre)}»: ${nC} compras, ${nV} ventas y ${p.dividendos.length} dividendos.` : 'No hay nada nuevo que importar.'}</p>
    ${p.activosNuevos.length ? `<p>Activos nuevos (${p.activosNuevos.length}): ${p.activosNuevos.map(a => esc(a.nombre)).join(', ')}.</p>` : ''}
    ${p.duplicadas ? `<p>Ya existentes, se ignoran: ${p.duplicadas}.</p>` : ''}
    ${p.errores.length ? `<p class="neg">${p.errores.length} filas con error, no se importarán:<br>${p.errores.slice(0, 10).map(e => `Línea ${e.linea}: ${esc(e.motivo)}`).join('<br>')}${p.errores.length > 10 ? '<br>…' : ''}</p>` : ''}</div>
    ${total ? '<button id="ok" style="margin:0 16px 0 0">Confirmar importación</button><button id="no" class="sec" style="margin:0">Cancelar</button>' : ''}`;
  if (total) {
    document.getElementById('no').onclick = () => { $prev.innerHTML = ''; say('Importación cancelada.'); };
    document.getElementById('ok').onclick = async () => {
      try {
        await db.importarFilas(p);
        const d2 = await datos(c);
        const bien = d2.activos.length === d.activos.length + p.activosNuevos.length && d2.ops.length === d.ops.length + p.operaciones.length && d2.divs.length === d.divs.length + p.dividendos.length;
        $prev.innerHTML = '';
        say(bien ? `Importación verificada en «${c.nombre}»: ${nC} compras, ${nV} ventas, ${p.dividendos.length} dividendos y ${p.activosNuevos.length} activos nuevos.` : 'Atención: los recuentos no coinciden. Revisa la cartera.');
      } catch (e) { say('Error al importar, no se ha cambiado nada: ' + e.message); }
    };
  }
  return p.errores.length ? 'Revisa los errores antes de confirmar.' : 'Revisa el resumen y confirma.';
}

/* ---------- Copia de seguridad (todas las carteras) ---------- */
/** Entrega un archivo: hoja de compartir si el móvil la ofrece; si no, descarga. Devuelve 'compartido', 'descargado' o null si se cancela. */
async function entregar(file) {
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return 'compartido'; }
    catch (e) { if (e.name === 'AbortError') return null; }
  }
  const url = URL.createObjectURL(file), a = document.createElement('a');
  a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return 'descargado';
}

async function exportar() {
  const datos = await db.exportarTodo(), nombre = `cartera-${hoy()}.json`;
  const via = await entregar(new File([JSON.stringify(datos, null, 2)], nombre, { type: 'application/json' }));
  if (!via) return 'Exportación cancelada.';
  try { localStorage.setItem('ultimaCopia', new Date().toISOString()); } catch {}
  return `Copia ${via}: ${nombre} (${datos.carteras.length} carteras, ${datos.activos.length} activos, ${datos.operaciones.length} operaciones, ${datos.dividendos.length} dividendos).`;
}

async function exportarExcel() {
  const datos = await db.exportarTodo(), nombre = `cartera-${hoy()}.xlsx`;
  const via = await entregar(new File([crearLibro(datos)], nombre, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  return via ? `Excel ${via}: ${nombre} (${datos.carteras.length} carteras, ${datos.operaciones.length} operaciones, ${datos.dividendos.length} dividendos). No sirve como copia de seguridad: para eso usa la copia JSON.` : 'Exportación cancelada.';
}

async function importar(file) {
  let datos;
  try { datos = JSON.parse(await file.text()); } catch { return 'El archivo no es un JSON válido.'; }
  const version0 = datos?.formato === FORMATO ? datos.version : null;
  datos = migrarDatos(datos);
  const m = validarDatos(datos);
  if (m) return `Importación rechazada: ${m} No se ha cambiado nada.`;
  const actual = await db.todos('activos');
  if (!confirm(`Se sustituirán TODOS los datos actuales (${actual.length} activos) por los de la copia (${datos.carteras.length} carteras, ${datos.activos.length} activos, ${datos.operaciones.length} operaciones, ${datos.dividendos.length} dividendos).${version0 === 1 ? ' Es una copia antigua: se cargará en una cartera «Mi cartera».' : version0 === 2 ? ' Es una copia de una versión anterior: se añadirán los conceptos de gasto.' : ''} ¿Continuar?`)) return 'Importación cancelada.';
  await db.reemplazarTodo(datos);
  const releido = await db.exportarTodo();
  return canonico(releido) === canonico(datos)
    ? `Importación verificada: ${datos.carteras.length} carteras, ${datos.activos.length} activos, ${datos.operaciones.length} operaciones y ${datos.dividendos.length} dividendos, idénticos a la copia.`
    : 'Atención: los datos guardados no coinciden con la copia. Vuelve a importarla.';
}

async function ajustes() {
  const c = await activa();
  let ultima = null; try { ultima = localStorage.getItem('ultimaCopia'); } catch {}
  $app.innerHTML = `<header><h1>Ajustes</h1></header>
    <h2>Copia de seguridad (todas las carteras)</h2>
    <div class="sub" style="padding:0 16px">Tus datos solo están en este dispositivo. ${ultima ? `Última copia: ${fechaES(ultima)}.` : 'Aún no has hecho ninguna copia.'}</div>
    <button id="exp">Exportar copia (JSON)</button><br>
    <button id="imp" class="sec">Importar copia</button>
    <input id="file" type="file" accept="application/json,.json" style="display:none">
    <p id="msg" class="sub" role="status" style="padding:0 16px"></p>
    <h2>Conceptos de gasto</h2>
    <div class="acc"><a class="btn sec" href="#/conceptos">Gestionar conceptos de gasto</a></div>
    <h2>Exportar a Excel</h2>
    <div class="sub" style="padding:0 16px">Todas las carteras: resumen por lote, movimientos, productos y dividendos.</div>
    <button id="xls" class="sec">Exportar Excel (.xlsx)</button>
    <h2>Importar operaciones (CSV)</h2>
    <div class="sub" style="padding:0 16px">Se añadirán a la cartera activa: <b>${esc(c.nombre)}</b>.</div>
    <button id="impcsv" class="sec">Importar CSV del bróker</button>
    <input id="filecsv" type="file" accept=".csv,text/csv,text/plain" style="display:none">
    <div id="prev" style="padding:8px 16px"></div>
    <h2>Datos</h2>
    <button id="demo" class="sec">Cargar datos de ejemplo en «${esc(c.nombre)}»</button><br>
    <button id="reset" class="sec">Vaciar «${esc(c.nombre)}»</button>`;
  const msg = t => { document.getElementById('msg').textContent = t; };
  const seguro = fn => async (...a) => { try { msg(await fn(...a)); } catch (e) { msg('Error: ' + e.message); } };
  document.getElementById('exp').onclick = seguro(exportar);
  document.getElementById('xls').onclick = seguro(exportarExcel);
  document.getElementById('imp').onclick = () => document.getElementById('file').click();
  document.getElementById('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) seguro(importar)(f); };
  document.getElementById('impcsv').onclick = () => document.getElementById('filecsv').click();
  document.getElementById('filecsv').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) seguro(previaCSV)(f); };
  document.getElementById('demo').onclick = async () => { await cargarDemo(c); location.hash = '#/'; };
  document.getElementById('reset').onclick = async () => {
    if (!confirm(`¿Borrar todos los activos, operaciones y dividendos de «${c.nombre}»? Haz antes una copia si no quieres perderlos.`)) return;
    for (const a of await db.porCartera(c.id)) await db.borrarActivo(a.id);
    location.hash = '#/'; route();
  };
}

/* ---------- Router ---------- */
async function route() {
  const h = location.hash || '#/', p = h.split('/'), n = Number(p[p.length - 1]);
  const sec = h === '#/ajustes' || h.startsWith('#/concepto') ? 'ajustes' : h === '#/precios' ? 'precios' : h === '#/calendario' || h.startsWith('#/previsto') ? 'calendario' : 'cartera';
  for (const k of ['cartera', 'precios', 'calendario', 'ajustes']) document.getElementById('n-' + k).ariaCurrent = k === sec ? 'page' : null;
  try {
    if (h === '#/ajustes') await ajustes();
    else if (h === '#/precios') await formPrecios();
    else if (h === '#/calendario') await calendario();
    else if (h === '#/previsto/nuevo') await formPrevisto();
    else if (h.startsWith('#/previsto/cobro/')) await formDividendo(null, null, n);
    else if (h.startsWith('#/previsto/')) await formPrevisto(n);
    else if (h === '#/conceptos') await conceptos();
    else if (h === '#/concepto/nuevo') await formConcepto();
    else if (h.startsWith('#/concepto/')) await formConcepto(n);
    else if (h === '#/carteras') await carteras();
    else if (h === '#/cartera/nueva') await formCartera();
    else if (h.startsWith('#/cartera/')) await formCartera(n);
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
