/* FRAP · ventana de Captura (la abre el módulo «Captura» del panel derecho).
 * Script clásico (funciona en file://). Nunca innerHTML: todo con h() y textContent.
 *
 * Las pantallas y la grabación viven en FRAP (index.js), no aquí: así cerrar esta ventana no desconecta las pantallas
 * (no hay que volver a elegirlas en el diálogo del sistema) y un video sigue grabando. Esta ventana es el control
 * remoto y el editor de fotos:
 * - Muestra el estado que le manda FRAP (`cap-state`: pantallas, cuál capturar, grabación, último aviso) y le pide las
 *   acciones (`cap` + type 'cmd': connect, disconnect, target, photo, video, pause, resume, stop).
 * - 📷 Foto: FRAP compone la imagen de las pantallas elegidas y se la manda (`cap-cmd` edit) → editor: región y recorte,
 *   zoom, lápiz, deshacer, copiar y guardar (`save`: FRAP la sube a local/capturas/). Sin FRAP, se descarga.
 */
(function () {
  'use strict';

  // ---------- utilidades ----------
  function h(tag, attrs) {
    const m = tag.match(/^([a-z0-9]+)((?:[.#][\w-]+)*)$/i);
    const el = document.createElement(m ? m[1] : tag);
    if (m && m[2]) for (const p of m[2].match(/[.#][\w-]+/g)) { if (p[0] === '.') el.classList.add(p.slice(1)); else el.id = p.slice(1); }
    let rest = Array.prototype.slice.call(arguments, 1);
    if (attrs && typeof attrs === 'object' && !(attrs instanceof Node) && !Array.isArray(attrs)) {
      rest = rest.slice(1);
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'class') el.className = v;
        else if (k === 'style') el.style.cssText = v;
        else if (k in el && typeof v !== 'string') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    const add = (c) => { if (c == null || c === false) return; if (Array.isArray(c)) c.forEach(add); else el.append(c instanceof Node ? c : String(c)); };
    rest.forEach(add);
    return el;
  }
  const $ = (s) => document.querySelector(s);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`; };
  const fmtTime = (ms) => { const s = Math.floor(ms / 1000); return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- FRAP (la ventana que abrió esta) ----------
  const frap = () => (window.opener && !window.opener.closed ? window.opener : null);
  let reqN = 0;
  const pending = new Map();
  /** Pide algo a FRAP y espera su respuesta ({ok, data|error}). */
  function ask(type, data, timeout) {
    const w = frap();
    if (!w) return Promise.reject(new Error('FRAP no está abierto'));
    const id = ++reqN;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('FRAP no respondió')); }, timeout || 120000);
      pending.set(id, { resolve, reject, timer });
      w.postMessage(Object.assign({ frap: 'cap', type, id }, data), '*');
    });
  }
  function tell(type, data) { const w = frap(); if (w) w.postMessage(Object.assign({ frap: 'cap', type }, data), '*'); }
  /** Una acción en FRAP (las pantallas y la grabación están allá). */
  function cmd(name, extra) {
    if (!frap()) { setMsg('Abre esta ventana desde FRAP (pestaña Captura → 📸 Tomar captura).', 'err'); return; }
    tell('cmd', Object.assign({ cmd: name }, extra || {}));
  }
  let st = { screens: [], target: 'all', rec: null, msg: null }; // lo último que contó FRAP
  let recBase = null; // {elapsed, at}: para contar los segundos entre avisos
  window.addEventListener('message', (e) => {
    if (!e.data || e.source !== window.opener) return;
    const d = e.data;
    if (d.frap === 'cap-re' && pending.has(d.re)) {
      const p = pending.get(d.re);
      pending.delete(d.re);
      clearTimeout(p.timer);
      if (d.ok) p.resolve(d.data); else p.reject(new Error(d.error || 'error'));
      return;
    }
    if (d.frap === 'cap-state') {
      st = { screens: d.screens || [], target: d.target || 'all', rec: d.rec || null, msg: d.msg || null };
      recBase = st.rec ? { elapsed: st.rec.elapsed || 0, at: Date.now() } : null;
      if (st.msg && st.msg.text) status = { text: st.msg.text, cls: st.msg.cls || '' };
      renderCtl();
      return;
    }
    if (d.frap === 'cap-cmd' && d.cmd === 'edit' && d.blob) { window.focus(); editBlob(d.blob, d.name); }
  });
  let status = { text: '', cls: '' };
  const setMsg = (text, cls) => { status = { text, cls: cls || '' }; renderCtl(); };

  async function editBlob(blob, name) {
    try {
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0);
      openEditor(c, name || null);
    } catch (e) { setMsg(`No se pudo abrir la imagen: ${e.message || e}`, 'err'); }
  }
  function sendState() { tell('state', { mode: editing ? 'editor' : 'ctl' }); }

  // ---------- editor ----------
  let editing = null; // {base, view, ctx, zoom, tool, sel, undo[], color, width, from}
  const COLORS = ['#f7768e', '#e0af68', '#9ece6a', '#7aa2f7', '#ffffff', '#000000'];
  const WIDTHS = [[3, 'Fino'], [6, 'Medio'], [12, 'Grueso']];
  let ctlSize = null;

  function openEditor(canvas, from) {
    editing = { base: canvas, zoom: 1, tool: 'select', sel: null, undo: [], color: COLORS[0], width: 6, from };
    ctlSize = ctlSize || [window.outerWidth, window.outerHeight];
    try { window.resizeTo(Math.round(screen.availWidth * 0.92), Math.round(screen.availHeight * 0.92)); } catch (_) { /* no es una ventana emergente */ }
    $('#ctl').classList.add('hidden');
    $('#ed').classList.remove('hidden');
    buildEditor();
    setTimeout(() => { fit(); }, 120);
    sendState();
  }
  function closeEditor() {
    editing = null;
    $('#ed').classList.add('hidden');
    $('#ed').replaceChildren();
    $('#ctl').classList.remove('hidden');
    if (ctlSize) { try { window.resizeTo(ctlSize[0], ctlSize[1]); } catch (_) { /* */ } }
    renderCtl(); sendState();
  }

  function buildEditor() {
    const E = editing;
    const view = h('canvas');
    E.view = view; E.ctx = view.getContext('2d');
    const stage = h('div#stage.select', view);
    E.stage = stage;
    const zoomLbl = h('span.zoom');
    E.zoomLbl = zoomLbl;
    const tool = (k, label, title) => h(`button${E.tool === k ? '.on' : ''}`, { title, onclick: () => setTool(k) }, label);
    const tSel = tool('select', '▭ Seleccionar', 'Arrastra para elegir una región (luego ✂ Recortar o Enter)');
    const tPen = tool('pen', '✏ Lápiz', 'Pintar encima (P)');
    E.toolBtns = { select: tSel, pen: tPen };
    const sw = COLORS.map((c) => h(`button.sw${c === E.color ? '.on' : ''}`, { style: `background:${c}`, title: 'Color del lápiz', onclick: (ev) => { E.color = c; sw.forEach((b) => b.classList.toggle('on', b === ev.currentTarget)); setTool('pen'); } }));
    const wsel = h('select', { title: 'Grosor del lápiz', onchange: (ev) => { E.width = +ev.target.value; setTool('pen'); } }, WIDTHS.map(([w, n]) => h('option', { value: String(w) }, n)));
    wsel.value = String(E.width);
    const crop = h('button', { title: 'Recortar a la región seleccionada (Enter)', disabled: true, onclick: doCrop }, '✂ Recortar');
    E.cropBtn = crop;
    const undoB = h('button', { title: 'Deshacer (Ctrl+Z)', disabled: true, onclick: undo }, '↶ Deshacer');
    E.undoBtn = undoB;
    const info = h('span');
    E.info = info;
    const bar = h('div.bar',
      tSel, tPen, ...sw, wsel,
      h('span.sep'), crop, undoB,
      h('span.sep'),
      h('button', { title: 'Alejar (−)', onclick: () => setZoom(E.zoom / 1.25) }, '−'), zoomLbl,
      h('button', { title: 'Acercar (+)', onclick: () => setZoom(E.zoom * 1.25) }, '+'),
      h('button', { title: 'Ajustar a la ventana (0)', onclick: fit }, '⤢ Ajustar'),
      h('button', { title: 'Tamaño real (1)', onclick: () => setZoom(1) }, '1:1'),
      h('span.grow'),
      h('button', { title: 'Descartar esta foto (Esc)', onclick: discard }, '✕ Descartar'),
      h('button', { title: 'Copiar al portapapeles (Ctrl+C)', onclick: () => copyImg(true) }, '📋 Copiar'),
      h('button.primary', { title: 'Guardar en local/capturas y copiar (Ctrl+S)', onclick: save }, '💾 Guardar'));
    const foot = h('div.foot', info, h('span.grow'), h('span', 'Arrastra: seleccionar · Enter: recortar · P: lápiz · Ctrl+rueda: zoom · Ctrl+Z: deshacer'));
    $('#ed').replaceChildren(bar, stage, foot);
    view.addEventListener('pointerdown', down);
    view.addEventListener('pointermove', move);
    view.addEventListener('pointerup', up);
    view.addEventListener('pointercancel', up);
    stage.addEventListener('wheel', (ev) => { if (!ev.ctrlKey) return; ev.preventDefault(); setZoom(E.zoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15)); }, { passive: false });
    render();
  }
  function setTool(k) {
    const E = editing;
    E.tool = k;
    for (const [n, b] of Object.entries(E.toolBtns)) b.classList.toggle('on', n === k);
    E.stage.className = k;
    render();
  }
  function setZoom(z) {
    const E = editing;
    E.zoom = Math.max(0.05, Math.min(8, z));
    E.view.style.width = `${Math.round(E.base.width * E.zoom)}px`;
    E.view.style.height = `${Math.round(E.base.height * E.zoom)}px`;
    E.zoomLbl.textContent = `${Math.round(E.zoom * 100)}%`;
  }
  function fit() {
    const E = editing;
    if (!E) return;
    const r = E.stage.getBoundingClientRect();
    setZoom(Math.min(1, (r.width - 24) / E.base.width, (r.height - 24) / E.base.height));
  }
  function render() {
    const E = editing;
    const v = E.view;
    if (v.width !== E.base.width || v.height !== E.base.height) { v.width = E.base.width; v.height = E.base.height; setZoom(E.zoom); }
    const x = E.ctx;
    x.drawImage(E.base, 0, 0);
    const s = normSel(E.sel);
    if (s && E.tool === 'select') {
      x.save();
      x.fillStyle = 'rgba(0,0,0,.55)';
      x.beginPath();
      x.rect(0, 0, v.width, v.height);
      x.rect(s.x, s.y, s.w, s.h);
      x.fill('evenodd');
      x.strokeStyle = '#7aa2f7';
      x.lineWidth = Math.max(1, 2 / E.zoom);
      x.setLineDash([8 / E.zoom, 5 / E.zoom]);
      x.strokeRect(s.x + 0.5, s.y + 0.5, s.w, s.h);
      x.restore();
    }
    E.cropBtn.disabled = !(s && s.w > 2 && s.h > 2);
    E.undoBtn.disabled = !E.undo.length;
    E.info.textContent = `${E.base.width}×${E.base.height}${s && s.w > 2 ? ` · selección ${s.w}×${s.h}` : ''}`;
  }
  const normSel = (s) => (s ? { x: Math.round(Math.min(s.x0, s.x1)), y: Math.round(Math.min(s.y0, s.y1)), w: Math.round(Math.abs(s.x1 - s.x0)), h: Math.round(Math.abs(s.y1 - s.y0)) } : null);
  function pt(ev) {
    const E = editing;
    const r = E.view.getBoundingClientRect();
    return { x: Math.max(0, Math.min(E.base.width, (ev.clientX - r.left) / E.zoom)), y: Math.max(0, Math.min(E.base.height, (ev.clientY - r.top) / E.zoom)) };
  }
  let drag = null;
  function down(ev) {
    const E = editing;
    if (ev.button !== 0) return;
    E.view.setPointerCapture(ev.pointerId);
    const p = pt(ev);
    if (E.tool === 'select') { E.sel = { x0: p.x, y0: p.y, x1: p.x, y1: p.y }; drag = 'sel'; }
    else if (E.tool === 'pen') {
      pushUndo();
      drag = 'pen';
      const x = E.base.getContext('2d');
      x.strokeStyle = E.color; x.fillStyle = E.color; x.lineWidth = E.width; x.lineCap = 'round'; x.lineJoin = 'round';
      x.beginPath(); x.arc(p.x, p.y, E.width / 2, 0, Math.PI * 2); x.fill();
      x.beginPath(); x.moveTo(p.x, p.y);
      E.last = p;
    }
    render();
  }
  function move(ev) {
    const E = editing;
    if (!drag) return;
    const p = pt(ev);
    if (drag === 'sel') { E.sel.x1 = p.x; E.sel.y1 = p.y; }
    else if (drag === 'pen') { const x = E.base.getContext('2d'); x.lineTo(p.x, p.y); x.stroke(); x.beginPath(); x.moveTo(p.x, p.y); E.last = p; }
    render();
  }
  function up() {
    const E = editing;
    if (drag === 'sel') { const s = normSel(E.sel); if (!s || s.w < 3 || s.h < 3) E.sel = null; }
    drag = null;
    render();
  }
  function pushUndo() {
    const E = editing;
    const c = document.createElement('canvas');
    c.width = E.base.width; c.height = E.base.height;
    c.getContext('2d').drawImage(E.base, 0, 0);
    E.undo.push(c);
    if (E.undo.length > 20) E.undo.shift();
  }
  function undo() {
    const E = editing;
    if (!E.undo.length) return;
    E.base = E.undo.pop();
    E.sel = null;
    render();
  }
  function doCrop() {
    const E = editing;
    const s = normSel(E.sel);
    if (!s || s.w < 3 || s.h < 3) return;
    pushUndo();
    const c = document.createElement('canvas');
    c.width = s.w; c.height = s.h;
    c.getContext('2d').drawImage(E.base, s.x, s.y, s.w, s.h, 0, 0, s.w, s.h);
    E.base = c;
    E.sel = null;
    render();
    fit();
  }
  function discard() {
    if (editing && editing.undo.length && !window.confirm('¿Descartar esta foto con sus cambios?')) return;
    closeEditor();
  }
  const pngBlob = () => new Promise((res, rej) => editing.base.toBlob((b) => (b ? res(b) : rej(new Error('No se pudo crear la imagen'))), 'image/png'));
  async function copyImg(say) {
    try {
      const b = await pngBlob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]);
      if (say) flash('📋 Copiada al portapapeles');
      return true;
    } catch (e) { if (say) flash(`No se pudo copiar: ${e.message || e}`, true); return false; }
  }
  function flash(text, err) {
    if (!editing) { setMsg(text, err ? 'err' : 'ok'); return; }
    editing.info.textContent = text;
    editing.info.style.color = err ? 'var(--err)' : 'var(--ok)';
    setTimeout(() => { if (editing) { editing.info.style.color = ''; render(); } }, 2500);
  }
  async function save() {
    let b;
    try { b = await pngBlob(); } catch (e) { flash(e.message, true); return; }
    const base = editing.from ? editing.from.replace(/\.png$/i, '') + ' (editada).png' : `captura-${stamp()}.png`;
    const copied = await copyImg(false);
    try {
      const r = await ask('save', { name: base, blob: b, kind: 'foto' });
      closeEditor();
      setMsg(`💾 Guardada: ${r.name}${copied ? ' · copiada al portapapeles' : ''}`, 'ok');
    } catch (e) {
      download(b, base);
      closeEditor();
      setMsg(`FRAP no la pudo guardar (${e.message}): se descargó ${base}.`, 'err');
    }
  }
  function download(blob, name) {
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  document.addEventListener('keydown', (ev) => {
    if (!editing) return;
    const k = ev.key;
    if (ev.target && /^(INPUT|SELECT)$/.test(ev.target.tagName) && k !== 'Escape') return;
    if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === 'z') { ev.preventDefault(); undo(); }
    else if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === 's') { ev.preventDefault(); save(); }
    else if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === 'c') { ev.preventDefault(); copyImg(true); }
    else if (k === 'Enter') { ev.preventDefault(); doCrop(); }
    else if (k === 'Escape') { ev.preventDefault(); if (editing.sel) { editing.sel = null; render(); } else discard(); }
    else if (k === 'p' || k === 'P') setTool('pen');
    else if (k === 's' || k === 'S' || k === 'v' || k === 'V') setTool('select');
    else if (k === '+' || k === '=') setZoom(editing.zoom * 1.25);
    else if (k === '-') setZoom(editing.zoom / 1.25);
    else if (k === '0') fit();
    else if (k === '1') setZoom(1);
  });

  // ---------- controles ----------
  const elapsed = () => (st.rec ? (st.rec.paused || !recBase ? st.rec.elapsed || 0 : recBase.elapsed + (Date.now() - recBase.at)) : 0);
  setInterval(() => { const t = $('#rec-time'); if (t) t.textContent = fmtTime(elapsed()); }, 500);
  function renderCtl() {
    const box = $('#ctl');
    if (!box || editing) return;
    const screens = st.screens;
    const rec = st.rec;
    const sel = h('select', { title: 'Qué pantalla capturar y grabar', onchange: (e) => cmd('target', { target: e.target.value }), disabled: !!rec },
      h('option', { value: 'all' }, screens.length > 1 ? `Todas (${screens.length}) a la vez` : 'La pantalla conectada'),
      screens.length > 1 ? screens.map((s) => h('option', { value: s.id }, s.name)) : null);
    sel.value = st.target;
    const chips = screens.map((s) => h('span.screen', { title: s.label || '' }, `🖥 ${s.name}`, rec ? null : h('button', { title: 'Desconectar esta pantalla', onclick: () => cmd('disconnect', { id: s.id }) }, '✕')));
    const big = rec
      ? h(`div.rec${rec.paused ? '.paused' : ''}`,
        h('span.dot'), h('span#rec-time.time', fmtTime(elapsed())), h('span.hint', rec.paused ? 'En pausa' : `Grabando ${rec.label || ''}`),
        h('span.grow'),
        rec.paused ? h('button.primary', { onclick: () => cmd('resume'), title: 'Seguir grabando' }, '▶ Continuar') : h('button', { onclick: () => cmd('pause'), title: 'Pausar la grabación' }, '⏸ Pausar'),
        h('button.danger', { onclick: () => cmd('stop'), title: 'Terminar y guardar el video' }, '⏹ Detener'))
      : h('div.big',
        h('button', { onclick: () => cmd('photo'), title: 'Foto de la pantalla: luego eliges la región, recortas y pintas encima' }, h('span', '📷'), 'Foto'),
        h('button', { onclick: () => cmd('video'), title: 'Grabar la pantalla (WebM)' }, h('span', '🎥'), 'Video'));
    box.replaceChildren(...[
      h('div.head', h('b', '📸 Captura'), h('span.grow'), frap() ? null : h('span.hint', 'FRAP cerrado')),
      h('div.screens', chips.length ? chips : h('span.hint', 'Ninguna pantalla conectada.'),
        rec ? null : h('button', { onclick: () => cmd('connect'), title: 'Elegir otra pantalla en el diálogo del sistema' }, '＋ Conectar pantalla')),
      screens.length > 1 ? h('div.row', h('span.hint', 'Capturar:'), sel) : null,
      big,
      h(`div.msg${status.cls ? `.${status.cls}` : ''}`, status.text),
      h('div.hint', screens.length
        ? 'Las pantallas quedan conectadas en FRAP: puedes cerrar esta ventana sin perderlas (hasta recargar FRAP). Si cierras la ventana mientras grabas, el video sigue grabando: detenlo desde la pestaña Captura.'
        : 'La primera vez el sistema pregunta qué pantalla compartir; queda conectada en FRAP aunque cierres esta ventana (para varias pantallas: ＋ Conectar pantalla otra vez).'),
    ].filter(Boolean)); // replaceChildren convierte null en el texto «null»
  }
  window.addEventListener('beforeunload', (e) => { if (editing && editing.undo.length) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('pagehide', () => { tell('closed', {}); });

  renderCtl();
  tell('hello', {});
  setInterval(() => tell('hello', {}), 5000); // si FRAP se recargó, así vuelve a saber de esta ventana
})();
