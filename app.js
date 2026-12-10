import * as db from './db.js';
import { prepararImportacion } from './csv.js';
import { posicion, valoracion, totales, dividendoNeto, validarOperacion, retencionPorDefecto, validarDatos, canonico, claveTicker, migrarDatosV1, FORMATO, filtrarCatalogo } from './logic.js';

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
const avisoPrecio = cot => !cot ? '<div class="sub neg">Sin precio</div>'
  : dias(cot.fechaActualizacion) > DIAS_OBSOLETO ? `<div class="sub neg">Precio del ${fechaES(cot.fechaActualizacion)}: desactualizado</div>` : '';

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

/* ---------- Formulario genérico ---------- */
const campo = (c, v) => `<label>${c.label}${c.type === 'select'
  ? `<select name="${c.n}">${c.opts.map(([k, t]) => `<option value="${k}"${k == v ? ' selected' : ''}>${t}</option>`).join('')}</select>`
  : c.type === 'area' ? `<textarea name="${c.n}" rows="3">${esc(v)}</textarea>`
  : `<input name="${c.n}" type="${c.type === 'date' ? 'date' : 'text'}"${c.type === 'num' ? ' inputmode="decimal"' : ''} value="${esc(v)}"${c.req ? ' required' : ''} autocomplete="off">`}</label>`;

function formulario({ titulo, volver, campos, valores = {}, guardar, borrar, trasBorrar, msgBorrar, msgDup, nota, extra = '', alMontar }) {
  $app.innerHTML = `<header><a href="${volver}" class="sub">‹ Volver</a><h1>${titulo}</h1></header>
    <form id="f">${extra}${campos.map(c => campo(c, valores[c.n])).join('')}${nota ? `<p class="sub" style="padding:0 16px">${nota}</p>` : ''}<p id="err" class="neg" role="alert"></p>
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
  const [c, cs] = await Promise.all([activa(), db.todos('carteras')]);
  const { activos, ops, precios } = await datos(c);
  const todas = activos.map(a => {
    const pos = posicion(ops.filter(o => o.activoId === a.id)), cot = precioDe(precios, a);
    return { a, pos, cot, val: valoracion(pos, cot?.precio) };
  });
  const filas = todas.filter(f => f.pos.titulos > 0), cerradas = todas.filter(f => !f.pos.titulos);
  const t = totales(filas);
  $app.innerHTML = `
    <header><select id="sel" aria-label="Cartera activa">${cs.map(x => `<option value="${x.id}"${x.id === c.id ? ' selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select>
      ${c.descripcion ? `<div class="sub">${esc(c.descripcion)}</div>` : ''}<a class="sub" href="#/carteras">Gestionar carteras</a></header>
    <div class="total"><div class="v num">${eur(t.valor)}</div>
      <div class="sub num"><span class="${cls(t.pl)}">${eur(t.pl)} ${pct(t.coste ? t.pl / t.coste * 100 : null)}</span> · coste ${eur(t.coste)}${t.sinPrecio ? ` · ${t.sinPrecio} sin cotización` : ''}</div></div>
    ${filas.length ? `<ul>${filas.map(({ a, pos, val, cot }) => `
      <li class="fila"><a class="fl" href="#/activo/${a.id}"><div><b>${esc(a.nombre)}</b><div class="sub num">${pos.titulos} tít. · medio ${eur(pos.costeMedio)}</div>${avisoPrecio(cot)}</div>
      <div class="der num"><b>${eur(val.valor)}</b><div class="sub ${cls(val.pl)}">${eur(val.pl)} ${pct(val.plPct)}</div></div></a></li>`).join('')}</ul>`
      : '<div class="vacio">Esta cartera no tiene posiciones. Añade un activo y registra tu primera compra.</div>'}
    <div class="acc"><a class="btn" href="#/activo/nuevo">Añadir activo</a><a class="btn sec" href="#/precios">Actualizar precios</a></div>
    ${cerradas.length ? `<h2>Sin posición</h2><ul>${cerradas.map(({ a, pos }) => `<li class="fila"><a class="fl" href="#/activo/${a.id}"><div><b>${esc(a.nombre)}</b><div class="sub">${esc(a.ticker)}</div></div><div class="der sub num">realizado ${eur(pos.realizado)}</div></a></li>`).join('')}</ul>` : ''}`;
  document.getElementById('sel').onchange = e => { elegir(Number(e.target.value)); route(); };
}

async function detalle(id) {
  const [a, ops, divs] = await Promise.all([db.obtener('activos', id), db.porActivo('operaciones', id), db.porActivo('dividendos', id)]);
  if (!a) return noEncontrado();
  const cot = await db.obtener('precios', claveTicker(a.ticker));
  const p = posicion(ops), val = valoracion(p, cot?.precio);
  $app.innerHTML = `
    <header><a href="#/" class="sub">‹ Cartera</a><h1>${esc(a.nombre)}</h1><div class="sub">${esc(a.ticker)} · ${esc(a.tipo)}</div></header>
    <div class="total"><div class="sub num">${p.titulos} títulos · coste medio ${eur(p.costeMedio)} · realizado ${eur(p.realizado)}</div>
      <div class="sub num">Precio ${eur(cot?.precio)} · valor ${eur(val.valor)} · <span class="${cls(val.pl)}">${eur(val.pl)} ${pct(val.plPct)}</span></div>${avisoPrecio(cot)}</div>
    <div class="acc"><a class="btn" href="#/operacion/nueva/${id}">Nueva operación</a><a class="btn" href="#/dividendo/nuevo/${id}">Nuevo dividendo</a><a class="btn sec" href="#/activo/editar/${id}">Editar activo</a></div>
    <h2>Operaciones</h2>
    ${ops.length ? `<ul>${[...ops].sort(por).map(o => `<li class="fila"><a class="fl" href="#/operacion/${o.id}"><div><b>${o.tipo === 'compra' ? 'Compra' : 'Venta'}</b><div class="sub">${o.fecha}</div></div>
      <div class="der num">${o.titulos} × ${eur(o.precio)}<div class="sub">comisión ${eur(o.comisiones || 0)}</div></div></a></li>`).join('')}</ul>` : '<div class="vacio">Sin operaciones.</div>'}
    <h2>Dividendos</h2>
    ${divs.length ? `<ul>${[...divs].sort(por).map(d => `<li class="fila"><a class="fl" href="#/dividendo/${d.id}"><div class="sub">${d.fecha}</div>
      <div class="der num"><b>${eur(dividendoNeto(d))}</b><div class="sub">bruto ${eur(d.importeBruto)}</div></div></a></li>`).join('')}</ul>` : '<div class="vacio">Sin dividendos.</div>'}`;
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
  await db.guardar('operaciones', { activoId: id, fecha: '2026-01-15', tipo: 'compra', titulos: 10, precio: 5, comisiones: 0 });
  await db.guardar('dividendos', { activoId: id, fecha: '2026-05-02', importeBruto: 4, retencion: 0.76 });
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
async function exportar() {
  const datos = await db.exportarTodo(), nombre = `cartera-${hoy()}.json`;
  const file = new File([JSON.stringify(datos, null, 2)], nombre, { type: 'application/json' });
  let via = 'descargada';
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: nombre }); via = 'compartida'; }
    catch (e) { if (e.name === 'AbortError') return 'Exportación cancelada.'; via = null; }
  } else via = null;
  if (!via) {
    const url = URL.createObjectURL(file), a = document.createElement('a');
    a.href = url; a.download = nombre; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000); via = 'descargada';
  }
  try { localStorage.setItem('ultimaCopia', new Date().toISOString()); } catch {}
  return `Copia ${via}: ${nombre} (${datos.carteras.length} carteras, ${datos.activos.length} activos, ${datos.operaciones.length} operaciones, ${datos.dividendos.length} dividendos).`;
}

async function importar(file) {
  let datos;
  try { datos = JSON.parse(await file.text()); } catch { return 'El archivo no es un JSON válido.'; }
  let antigua = false;
  if (datos?.formato === FORMATO && datos.version === 1) { datos = migrarDatosV1(datos); antigua = true; }
  const m = validarDatos(datos);
  if (m) return `Importación rechazada: ${m} No se ha cambiado nada.`;
  const actual = await db.todos('activos');
  if (!confirm(`Se sustituirán TODOS los datos actuales (${actual.length} activos) por los de la copia (${datos.carteras.length} carteras, ${datos.activos.length} activos, ${datos.operaciones.length} operaciones, ${datos.dividendos.length} dividendos).${antigua ? ' Es una copia antigua: se cargará en una cartera «Mi cartera».' : ''} ¿Continuar?`)) return 'Importación cancelada.';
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
  document.getElementById('n-cartera').ariaCurrent = h !== '#/ajustes' && h !== '#/precios' ? 'page' : null;
  document.getElementById('n-precios').ariaCurrent = h === '#/precios' ? 'page' : null;
  document.getElementById('n-ajustes').ariaCurrent = h === '#/ajustes' ? 'page' : null;
  try {
    if (h === '#/ajustes') await ajustes();
    else if (h === '#/precios') await formPrecios();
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
