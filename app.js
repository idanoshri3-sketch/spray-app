'use strict';
{
/* ================= utils ================= */
const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtD = s => s ? parseD(s).toLocaleDateString(I18N.loc, {day:'numeric', month:'numeric', year:'2-digit'}) : '';
const fmtN = (n, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toLocaleString(I18N.loc);
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const weekStart = (d = new Date()) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - x.getDay()); return x; }; // Sunday
const hmToMin = s => { if (!s) return null; const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const ic = (n, cls = '') => `<svg class="i ${cls}"><use href="#i-${n}"/></svg>`;
const vib = () => { try { navigator.vibrate?.(12); } catch {} };
function toast(msg, undo, label) {
  const t = $('#toast'); t.firstElementChild.textContent = msg; t.classList.toggle('undo', !!undo); t.hidden = false; t.lastElementChild.textContent = label || 'ביטול';
  t.lastElementChild.onclick = () => { t.hidden = true; undo?.(); };
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, undo ? 5000 : 2600);
}
const DAYS = ['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'];
const fmtRel = s => { if (!s) return ''; const d = Math.round((parseD(s) - parseD(today())) / 864e5);
  return d === 0 ? 'היום' : d === 1 ? 'מחר' : d === -1 ? 'אתמול' : d > 1 && d < 7 ? 'יום ' + DAYS[parseD(s).getDay()] : fmtD(s); };
function download(name, text, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ================= data store ================= */
const KEY = 'agri.v1';
const DB = {
  data: {},
  load() { try { this.data = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { this.data = {}; } },
  save() { try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch (e) { toast('האחסון במכשיר מלא'); } },
  list(kind) { return Object.values(this.data[kind] || {}).filter(r => !r.deleted); },
  get(kind, id) { return this.data[kind]?.[id]; },
  put(kind, rec, silent) {
    rec.id ||= uid();
    if (!rec.created_at && !rec.by) { try { rec.by = Auth.member?.username || me() || ''; } catch {} } // who wrote it (message history)
    rec.created_at ||= new Date().toISOString();
    rec.updated_at = new Date().toISOString();
    (this.data[kind] ||= {})[rec.id] = rec;
    this.save(); Sync.push(kind, rec);
    if (!silent) render();
    return rec;
  },
  putMany(kind, recs) { for (const r of recs) this.put(kind, r, true); render(); },
  del(kind, id) { const r = this.get(kind, id); if (r) { r.deleted = true; this.put(kind, r); } },
  merge(kind, rec) { // from server
    const cur = this.data[kind]?.[rec.id];
    if (cur && cur.updated_at >= rec.updated_at) return false;
    (this.data[kind] ||= {})[rec.id] = rec; return true;
  }
};

/* ================= sync (Supabase) ================= */
const Sync = {
  sb: null, queue: {},
  cfg() {
    let c = {}; try { c = JSON.parse(localStorage.getItem('agri.cfg')) || {}; } catch {}
    return { url: c.url || window.APP_CONFIG?.supabaseUrl || '', key: c.key || window.APP_CONFIG?.supabaseKey || '' };
  },
  status(txt, cls) { const s = $('#sync'); this.st = [txt, cls]; const n = Object.keys(this.queue).length;
    if (!navigator.onLine && this.sb) { txt = n ? `לא מקוון · ${n} ממתינים` : 'לא מקוון'; cls = 'offline'; }
    s.lastElementChild.textContent = txt; s.className = 'sync ' + cls; s.title = txt; },
  async client() {
    if (this.sb) return this.sb;
    const {url, key} = this.cfg(); if (!url || !key) return null;
    if (!window.supabase) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'lib/supabase.js'; s.onload = ok; s.onerror = no; document.head.append(s); });
    return this.sb = window.supabase.createClient(url, key);
  },
  async start() {
    try { this.queue = JSON.parse(localStorage.getItem('agri.queue')) || {}; } catch {}
    const {url, key} = this.cfg();
    if (!url || !key) { this.status('מקומי', 'off'); return; }
    try {
      await this.client();
      await this.pull();
      await this.flush();
      this.sb.channel('items').on('postgres_changes', {event: '*', schema: 'public', table: 'items'}, p => {
        const r = p.new; if (r && r.data && DB.merge(r.kind, r.data)) { DB.save(); render(); }
      }).subscribe();
      this.status('מחובר', 'on');
    } catch (e) { console.error(e); this.status('שגיאת חיבור', 'err'); }
  },
  async pull() {
    let from = 0, changed = false;
    for (;;) {
      const {data, error} = await this.sb.from('items').select('kind,data').range(from, from + 999);
      if (error) throw error;
      for (const r of data) changed = DB.merge(r.kind, r.data) || changed;
      if (data.length < 1000) break; from += 1000;
    }
    if (changed) { DB.save(); render(); }
  },
  push(kind, rec) {
    this.queue[kind + ':' + rec.id] = {kind, id: rec.id};
    try { localStorage.setItem('agri.queue', JSON.stringify(this.queue)); } catch {}
    if (!navigator.onLine && this.st) this.status(...this.st);
    clearTimeout(this.t); this.t = setTimeout(() => this.flush(), 400);
  },
  async flush() {
    if (!this.sb || !navigator.onLine) return;
    const keys = Object.keys(this.queue); if (!keys.length) return;
    const rows = keys.map(k => { const {kind, id} = this.queue[k]; const d = DB.get(kind, id); return d && {id: kind + ':' + id, kind, data: d, updated_at: d.updated_at}; }).filter(Boolean);
    const {error} = await this.sb.from('items').upsert(rows);
    if (error) { console.error(error); this.status('לא מסונכרן', 'err'); return; }
    keys.forEach(k => delete this.queue[k]);
    localStorage.setItem('agri.queue', JSON.stringify(this.queue));
    this.status('מחובר', 'on');
  }
};
addEventListener('online', () => { Sync.flush(); Sync.st && Sync.status(...Sync.st); });
addEventListener('offline', () => Sync.st && Sync.status(...Sync.st));

/* ================= schemas ================= */
const STATUS_CLS = {
  'פתוחה':'s-wait','בביצוע':'s-info','הושלמה':'s-done','בוטלה':'s-bad',
  'חדשה':'s-wait','אושרה':'s-info','שובצה':'s-info','בוצעה':'s-done',
  'תקין':'s-ok','דורש טיפול':'s-warn','בתיקון':'s-warn','לא תקין':'s-bad'
};
const workerOpts = () => DB.list('workers').map(w => w.name);
const SCHEMAS = {
  tasks: { one: 'משימה', title: 'משימות', statusKey: 'status',
    fields: [
      {k:'title', l:'מה צריך לעשות', t:'text', req:1},
      {k:'status', l:'סטטוס', t:'select', o:['פתוחה','בביצוע','הושלמה','בוטלה'], d:'פתוחה'},
      {k:'priority', l:'עדיפות', t:'select', o:['רגילה','גבוהה','דחופה'], d:'רגילה'},
      {k:'assignee', l:'אחראי', t:'select', o: workerOpts, blank:1},
      {k:'due', l:'תאריך יעד', t:'date'},
      {k:'equipment', l:'ציוד קשור', t:'select', o: () => DB.list('equipment').map(e => e.name), blank:1},
      {k:'notes', l:'הערות', t:'textarea'}
    ] },
  requests: { one: 'בקשה', title: 'בקשות לקוחות', statusKey: 'status',
    fields: [
      {k:'grower', l:'מגדל / לקוח', t:'text', req:1},
      {k:'phone', l:'טלפון', t:'tel'},
      {k:'place', l:'מיקום / חלקה', t:'text'},
      {k:'dunam', l:'דונם', t:'number'},
      {k:'date', l:'תאריך מבוקש', t:'date'},
      {k:'material', l:'חומר ריסוס', t:'text'},
      {k:'status', l:'סטטוס', t:'select', o:['חדשה','אושרה','שובצה','בוצעה','בוטלה'], d:'חדשה'},
      {k:'notes', l:'הערות', t:'textarea'}
    ] },
  events: { one: 'אירוע', title: 'יומן',
    fields: [
      {k:'title', l:'כותרת', t:'text', req:1},
      {k:'date', l:'תאריך', t:'date', req:1},
      {k:'time', l:'שעה', t:'time'},
      {k:'type', l:'סוג', t:'select', o:['עבודת ריסוס','פגישה','תחזוקה','חופש/היעדרות','אחר'], d:'עבודת ריסוס'},
      {k:'who', l:'משתתפים', t:'text'},
      {k:'notes', l:'הערות', t:'textarea'}
    ] },
  equipment: { one: 'פריט ציוד', title: 'ציוד ורחפנים', statusKey: 'status',
    fields: [
      {k:'name', l:'שם', t:'text', req:1},
      {k:'type', l:'סוג', t:'select', o:['רחפן','סוללה','מטען','גנרטור','מיכל/משאבה','רכב','שלט/בקר','טאבלט','אחר'], d:'רחפן'},
      {k:'model', l:'דגם', t:'text'},
      {k:'serial', l:'מספר סידורי', t:'text'},
      {k:'pair', l:'זוג (רחפן ↔ שלט)', t:'select', o: () => DB.list('equipment').filter(e => ['רחפן','שלט/בקר'].includes(e.type)).map(e => e.name), blank:1},
      {k:'status', l:'מצב', t:'select', o:['תקין','דורש טיפול','בתיקון','לא תקין'], d:'תקין'},
      {k:'hours', l:'שעות טיסה קודמות (לפני האפליקציה)', t:'number'},
      {k:'svcEvery', l:'טיפול כל (שעות טיסה)', t:'number'},
      {k:'lastService', l:'טיפול אחרון', t:'date'},
      {k:'nextService', l:'טיפול הבא', t:'date'},
      {k:'notes', l:'הערות', t:'textarea'}
    ] },
  workers: { one: 'עובד', title: 'עובדים',
    fields: [
      {k:'name', l:'שם', t:'text', req:1},
      {k:'role', l:'תפקיד', t:'select', o:['בעלים','מתכלל עבודה','מתאמת','מטיס','שותף','אחר'], d:'מטיס'},
      {k:'phone', l:'טלפון', t:'tel'},
      {k:'rate', l:'תעריף לשעה (₪)', t:'number'},
      {k:'notes', l:'הערות', t:'textarea'}
    ] },
  hours: { one: 'דיווח שעות', title: 'שעות',
    fields: [
      {k:'worker', l:'עובד', t:'select', o: workerOpts, req:1},
      {k:'date', l:'תאריך', t:'date', req:1, d: today},
      {k:'start', l:'התחלה', t:'time'},
      {k:'end', l:'סיום', t:'time'},
      {k:'brk', l:'הפסקה (דקות)', t:'number'},
      {k:'dunam', l:'דונם שרוססו', t:'number'},
      {k:'notes', l:'הערות', t:'textarea'}
    ] },
  fields: { one: 'חלקה', title: 'חלקה',
    fields: [
      {k:'name', l:'שם החלקה', t:'text'},
      {k:'status', l:'סטטוס', t:'select', o:['ממתין','בוצע','חלקי','נדחה'], d:'ממתין'},
      {k:'group', l:'קבוצה ידנית', t:'text', list:'grpList'},
      {k:'day', l:'יום עבודה', t:'date'},
      {k:'grower', l:'מגדל', t:'text'},
      {k:'notes', l:'הערות', t:'textarea'},
      {k:'role', l:'סוג הסימון', t:'select', o:['אוטומטי','חלקה','אזור צהוב','קו מתאר','נקודת מידע'], d:'אוטומטי'}
    ] }
};
const hoursOf = h => { const s = hmToMin(h.start), e = hmToMin(h.end); if (s == null || e == null) return 0; return Math.max(0, (e - s + (e < s ? 1440 : 0) - (+h.brk || 0)) / 60); };

/* ================= generic form ================= */
function openForm(kind, rec = {}, onSave) {
  const S = SCHEMAS[kind]; const isNew = !rec.id;
  const box = $('#modalBox');
  const input = f => {
    const v = rec[f.k] ?? (isNew ? (typeof f.d === 'function' ? f.d() : f.d) : '') ?? '';
    const req = f.req ? 'required' : '';
    if (f.t === 'select' && typeof f.o !== 'function' && f.o.length <= 6) {
      return `<div class="seg" role="radiogroup">${f.o.map(o => `<label><input type="radio" name="${f.k}" value="${esc(o)}" ${o === v ? 'checked' : ''}><span>${esc(o)}</span></label>`).join('')}</div>`;
    }
    if (f.t === 'select') {
      const opts = typeof f.o === 'function' ? f.o() : f.o;
      if (v && !opts.includes(v)) opts.push(v);
      return `<select name="${f.k}" ${req}>${f.blank || !v ? '<option value="">—</option>' : ''}${opts.map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    }
    if (f.t === 'textarea') return `<textarea name="${f.k}">${esc(v)}</textarea>`;
    return `<input name="${f.k}" type="${f.t}" value="${esc(v)}" ${req} ${f.t === 'number' ? 'step="any" inputmode="decimal"' : ''} ${f.list ? `list="${f.list}"` : ''}>`;
  };
  const groups = [...new Set(DB.list('fields').map(f => f.group).filter(Boolean))];
  box.innerHTML = `<h2>${isNew ? 'הוספת ' : 'עריכת '}${S.one}</h2>
    <datalist id="grpList">${groups.map(g => `<option value="${esc(g)}">`).join('')}</datalist>
    ${S.fields.map(f => f.t === 'select' && typeof f.o !== 'function' && f.o.length <= 6 ? `<div class="lbl">${f.l}${input(f)}</div>` : `<label>${f.l}${f.req ? ' *' : ''}${input(f)}</label>`).join('')}
    <div class="row">
      <button class="btn pri" type="submit">שמירה</button>
      <button class="btn" type="button" data-x="cancel">ביטול</button>
      <span class="sp"></span>
      ${isNew ? '' : '<button class="btn danger" type="button" data-x="del">מחיקה</button>'}
    </div>`;
  box.onsubmit = e => {
    e.preventDefault();
    const fd = new FormData(box);
    for (const f of S.fields) if (f.req && !fd.get(f.k)) { toast('חסר: ' + f.l); return; }
    const out = {...rec};
    for (const f of S.fields) { let v = fd.get(f.k); if (f.t === 'number') v = v === '' ? '' : +v; out[f.k] = v; }
    closeModal(true); const saved = DB.put(kind, out); onSave?.(saved); toast('נשמר'); vib();
  };
  box.onclick = e => {
    const x = e.target.dataset.x;
    if (x === 'del') confirmBox('למחוק את ה' + S.one + '?', () => { DB.del(kind, rec.id); toast('נמחק'); });
  };
  $('#modal').hidden = false;
  setTimeout(() => box.querySelector('input,select,textarea')?.focus(), 50);
}
function closeModal(force) {
  const box = $('#modalBox');
  if ($('#modal').hidden) return;
  if (!force && box.dataset.dirty) return confirmBox('לצאת בלי לשמור את השינויים?', () => closeModal(true), {yes: 'יציאה בלי שמירה', no: 'חזרה לטופס'});
  $('#modal').hidden = true; box.innerHTML = ''; delete box.dataset.dirty;
  const wasOpen = render.pending; render.pending = false; if (wasOpen) render();
}
function confirmBox(msg, yes, o = {}) {
  $('#dlgMsg').textContent = msg; $('#dlgYes').textContent = o.yes || 'כן'; $('#dlgNo').textContent = o.no || 'ביטול';
  $('#dlg').hidden = false; $('#dlgYes').focus();
  $('#dlgYes').onclick = () => { $('#dlg').hidden = true; if (!o.keep && !$('#modal').hidden && !o.yes?.startsWith('יציאה')) closeModal(true); yes(); };
  $('#dlgNo').onclick = () => { $('#dlg').hidden = true; };
}
$('#dlg').addEventListener('click', e => { if (e.target.id === 'dlg') $('#dlg').hidden = true; });
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#dlg').hidden) $('#dlg').hidden = true; else closeModal(); menu(false); } });
{ // every form opens as a sheet: sticky title with close, sticky actions, unsaved-changes guard
  const box = $('#modalBox');
  new MutationObserver(() => {
    const h = box.firstElementChild;
    if (h && h.tagName === 'H2' && !box.querySelector('.sh-head')) {
      const head = document.createElement('div'); head.className = 'sh-head';
      h.replaceWith(head); head.append(h);
      head.insertAdjacentHTML('beforeend', `<button type="button" class="icon" data-x="close" aria-label="סגירה">${ic('x')}</button>`);
    }
    const foot = [...box.children].reverse().find(el => el.classList?.contains('row') && el.querySelector('[type=submit],[data-y]'));
    if (foot && !foot.classList.contains('sh-foot')) { foot.classList.add('sh-foot'); foot.removeAttribute('style'); }
  }).observe(box, {childList: true});
  box.addEventListener('input', () => { box.dataset.dirty = 1; });
  box.addEventListener('click', e => {
    if (e.target.closest('[data-x=close]')) { e.stopImmediatePropagation(); closeModal(); }
    else if (e.target.closest('[data-x=cancel]')) { e.stopImmediatePropagation(); closeModal(); }
    else if (e.target.closest('.tog,.seg,[data-madd],[data-mdel],[data-delph],[data-type],[data-item]')) box.dataset.dirty = 1;
  }, true);
}

/* ================= menu & routing ================= */
const ROUTES = { check:'בדיקה לפני יציאה', home:'היום', map:'מפה שבועית', tasks:'משימות', requests:'בקשות לקוחות', calendar:'יומן', sprays:'ימי ריסוס', materials:'חומרים ומלאי', equipment:'ציוד ורחפנים', faults:'תקלות', hours:'עובדים ושעות', settings:'הגדרות וסנכרון' };
function menu(open) {
  $('#drawer').classList.toggle('open', open); $('#scrim').hidden = !open;
}
$('#menuBtn').onclick = () => menu(true);
const setTheme = t => { document.documentElement.dataset.theme = t; try { localStorage.setItem('agri.theme', t); } catch {} $('#themeBtn').innerHTML = ic(t === 'dark' ? 'sun' : 'moon'); $('meta[name=theme-color]').content = t === 'dark' ? '#000000' : '#15803d'; };
setTheme((() => { try { return localStorage.getItem('agri.theme'); } catch {} })() || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#langBtn b').textContent = I18N.lang === 'en' ? 'עב' : 'EN';
$('#langBtn').onclick = () => I18N.set(I18N.lang === 'en' ? 'he' : 'en');
$('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
$('#scrim').onclick = () => menu(false);
$('#drawer').addEventListener('click', e => { if (e.target.closest('a')) menu(false); });
document.addEventListener('click', e => { if (e.target.closest('#tabbar a[data-r="map"], #drawer a[data-r="map"]') && UI.mapDay) { UI.mapDay = false; MapV.fitted = null; MapV.shot = null; if (UI.map) setTimeout(() => MapV.refresh()); } }, true);
const route = () => (location.hash.slice(1) in ROUTES ? location.hash.slice(1) : 'home');
addEventListener('hashchange', () => { menu(false); render(true); });

const UI = { filter: {}, q: {}, calMonth: null, map: null };
function render(nav) {
  if (Auth.need()) {
    document.body.classList.add('locked'); $('.fab')?.remove(); $('#pageTitle').textContent = 'ניהול ריסוס';
    const v = $('#view'); v.className = ''; v.onclick = null; VIEWS.gate(v); return;
  }
  document.body.classList.remove('locked');
  const r = route();
  if (r === 'map' && !nav && UI.map) { MapV.refresh(); return; } // keep map state on data change
  if (!$('#modal').hidden && !nav) { render.pending = true; badges(); return; }
  $('.fab')?.remove();
  $('#pageTitle').textContent = ROUTES[r];
  document.querySelectorAll('#drawer a,#tabbar a').forEach(a => a.classList.toggle('on', a.dataset.r === r));
  badges();
  const v = $('#view'); v.className = r === 'map' ? 'full' : '';
  if (r !== 'map' && UI.map) { UI.map.remove(); UI.map = null; }
  if (UI.mini) { UI.mini.remove(); UI.mini = null; }
  VIEWS[r](v);
  if (nav) scrollTo(0, 0);
}

function badges() {
  const n = {
    faults: openFaults().length,
    requests: DB.list('requests').filter(x => x.status === 'חדשה').length,
    tasks: DB.list('tasks').filter(t => !['הושלמה','בוטלה'].includes(t.status) && t.due && t.due < today()).length,
    closes: dueReminders().length,
    airspace: airOn().length,
    users: Auth.manager() ? Auth.list.filter(m => !m.approved).length : 0,
    materials: DB.list('materials').filter(m => { const r = remaining(m); return r != null && m.minStock !== '' && m.minStock != null && r < +m.minStock; }).length,
  };
  document.querySelectorAll('.bdg[data-b]').forEach(b => { const k = b.dataset.b;
    if (k === 'check') { b.textContent = ''; b.classList.toggle('dot', !!me() && !doneCheck(me())); return; }
    b.textContent = n[k] || ''; });
  document.querySelector('.inst-link').hidden = Inst.standalone();
  document.querySelector('.users-link').hidden = !Auth.manager();
  $('#whoami').textContent = Auth.member?.approved ? (I18N.lang === 'en' ? 'Signed in as ' : 'מחובר כ') + Auth.member.username : me() ? (I18N.lang === 'en' ? 'Signed in as ' : 'מחובר כ') + me() : 'פרדסים · רחפנים';
}
const fab = (label, fn) => { const b = document.createElement('button'); b.className = 'fab'; b.type = 'button'; b.innerHTML = ic('plus') + esc(label); b.onclick = fn; document.body.append(b); };

/* ================= generic list view ================= */
function listView(v, kind, cardFn, opts = {}) {
  const S = SCHEMAS[kind];
  let items = DB.list(kind);
  const fk = S.statusKey, stats = fk ? S.fields.find(f => f.k === fk).o : null;
  const cur = UI.filter[kind] ?? opts.defFilter ?? 'הכל';
  if (fk && cur !== 'הכל') items = items.filter(i => cur === 'פעילות' ? !opts.closed.includes(i[fk]) : i[fk] === cur);
  const q = (UI.q[kind] || '').trim();
  if (q) items = items.filter(i => Object.values(i).join(' ').includes(q));
  items.sort(opts.sort || ((a, b) => (b.updated_at > a.updated_at ? 1 : -1)));
  const tabs = fk ? [...(opts.closed ? ['פעילות'] : []), 'הכל', ...stats] : [];
  v.innerHTML = `<div class="head"><h2>${opts.title || S.title}</h2>${opts.extraHead || ''}<button class="btn pri hide-m" data-add>${ic('plus')}${S.one}</button></div>
    <input type="search" placeholder="חיפוש…" value="${esc(q)}" data-q style="margin-bottom:10px">
    ${tabs.length ? `<div class="filters">${tabs.map(t => `<button data-f="${esc(t)}" class="${t === cur ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>` : ''}
    ${items.length ? `<div class="grid">${items.map(i => `<div class="card click lc" data-id="${esc(i.id)}">${cardFn(i)}</div>`).join('')}</div>` : `<div class="empty">${ic(opts.icon || 'tasks')}<b>${q || cur !== 'הכל' && cur !== 'פעילות' ? 'לא נמצאו תוצאות' : opts.emptyText || 'אין עדיין ' + S.title}</b><button class="btn pri" data-add>${ic('plus')}${opts.addLabel || (I18N.lang === 'en' ? 'New ' + S.one : S.one + ' חדש/ה')}</button></div>`}
    ${opts.after || ''}`;
  v.onclick = e => {
    const t = e.target;
    if (t.closest('[data-add]')) return opts.onAdd ? opts.onAdd() : openForm(kind);
    if (t.dataset.f) { UI.filter[kind] = t.dataset.f; render(); return; }
    if (t.closest('[data-act]')) return opts.act?.(t.closest('[data-act]').dataset.act, t.closest('[data-id]')?.dataset.id, e);
    const c = t.closest('.card[data-id]'); if (c) openForm(kind, {...DB.get(kind, c.dataset.id)});
  };
  fab(opts.addLabel || S.one, () => opts.onAdd ? opts.onAdd() : openForm(kind));
  const qi = $('[data-q]', v);
  qi.oninput = () => { UI.q[kind] = qi.value; const pos = qi.selectionStart; render(); const n = $('[data-q]'); n.focus(); n.setSelectionRange(pos, pos); };
}
const chip = (s, cls) => s ? `<span class="chip ${cls ?? STATUS_CLS[s] ?? ''}">${esc(s)}</span>` : '';
const FIELD_CLS = {'ממתין':'s-wait','בוצע':'s-done','חלקי':'s-info','נדחה':'s-bad'};

/* ================= views ================= */
const VIEWS = {};

VIEWS.tasks = v => listView(v, 'tasks', t => `
  <div class="top">${chip(t.status)}${t.priority !== 'רגילה' ? chip(t.priority, t.priority === 'דחופה' ? 's-bad' : 's-warn') : ''}<span class="when ${t.due && t.due < today() && !['הושלמה','בוטלה'].includes(t.status) ? 'late' : ''}">${fmtRel(t.due)}</span></div>
  <h3>${esc(t.title)}</h3>
  <div class="muted">${esc(t.assignee || 'לא שויך')}${t.equipment ? ' · ' + esc(t.equipment) : ''}</div>
  ${!['הושלמה','בוטלה'].includes(t.status) ? `<div class="acts"><button class="btn sm" data-act="done">${ic('check')}בוצע</button></div>` : ''}`,
  { icon: 'tasks', addLabel: 'משימה', emptyText: 'אין משימות פתוחות', defFilter: 'פעילות', closed: ['הושלמה','בוטלה'],
    sort: (a, b) => ({'דחופה':0,'גבוהה':1,'רגילה':2}[a.priority] - {'דחופה':0,'גבוהה':1,'רגילה':2}[b.priority]) || (a.due || '9').localeCompare(b.due || '9'),
    act: (a, id) => { if (a === 'done') { const t = DB.get('tasks', id), prev = {...t}; DB.put('tasks', {...t, status: 'הושלמה'}); vib(); toast('המשימה סומנה כבוצעה', () => DB.put('tasks', prev)); } } });

VIEWS.requests = v => listView(v, 'requests', r => `
  <div class="top">${chip(r.status)}<span class="when">${fmtRel(r.date)}</span></div>
  <h3>${esc(r.grower)}</h3>
  <div class="muted">${esc(r.place || '')}${r.dunam ? ' · ' + fmtN(r.dunam) + ' דונם' : ''}${r.material ? ' · ' + esc(r.material) : ''}</div>
  ${r.phone ? `<div class="muted" dir="ltr" style="text-align:right">${esc(r.phone)}</div>` : ''}
  ${['חדשה','אושרה'].includes(r.status) ? `<div class="acts"><button class="btn sm pri" data-act="spray">${ic('drone')}שבץ ליום ריסוס</button><button class="btn sm" data-act="task">הפוך למשימה</button></div>` : ''}`,
  { icon: 'inbox', addLabel: 'בקשה', emptyText: 'אין בקשות פתוחות', defFilter: 'פעילות', closed: ['בוצעה','בוטלה'],
    act: (a, id) => {
      const r = DB.get('requests', id);
      if (a === 'task') { DB.put('tasks', {title: `ריסוס ${r.grower}${r.place ? ' – ' + r.place : ''}`, status: 'פתוחה', priority: 'רגילה', due: r.date || '', notes: [r.material && 'חומר: ' + r.material, r.dunam && 'דונם: ' + r.dunam, r.notes].filter(Boolean).join('\n')}); r.status = 'שובצה'; DB.put('requests', r); toast('נוצרה משימה'); }
      if (a === 'spray') { openSpray({date: r.date && r.date >= today() ? r.date : today(), grower: r.grower, dunam: r.dunam || '', areasNote: r.place || '', notes: [r.material && 'חומר מבוקש: ' + r.material, r.notes].filter(Boolean).join('\n'), fromReq: r.id}); }
      if (a === 'cal') openForm('events', {title: `ריסוס ${r.grower}`, date: r.date || today(), type: 'עבודת ריסוס', notes: r.place || ''}, () => { r.status = 'שובצה'; DB.put('requests', r); });
    } });

VIEWS.equipment = v => {
  const in7 = ymd(new Date(Date.now() + 7 * 864e5)), fc = fleetCfg();
  listView(v, 'equipment', e => { const fl = e.type === 'רחפן' ? flight(e) : null; return `
    <div class="top">${chip(e.status)}<span class="chip">${esc(e.type)}</span>${e.nextService && e.nextService <= in7 ? '<span class="chip s-warn">טיפול קרוב</span>' : ''}${fl && fl.left <= 0 ? '<span class="chip s-bad">עבר זמן טיפול</span>' : fl && fl.left <= SVC_WARN ? '<span class="chip s-warn">טיפול קרוב</span>' : ''}</div>
    <h3>${esc(e.name)}</h3>
    <div class="muted">${[e.model, e.serial && 'מס׳ ' + e.serial, pairOf(e.name) && 'זוג: ' + pairOf(e.name)].filter(Boolean).map(esc).join(' · ')}</div>
    ${fl ? `<div class="fl"><div class="sumbar"><span><b>${fmtN(fl.total, 0)}</b> שעות טיסה</span><span><b>${fl.bats}</b> סוללות</span><span><b>${fmtN(Math.max(0, fl.left), 0)}</b> ש׳ לטיפול</span></div>
      <div class="bar"><i style="width:${Math.min(100, Math.round(fl.since / fl.every * 100))}%" class="${fl.left <= 0 ? 'bad' : fl.left <= SVC_WARN ? 'warn' : ''}"></i></div>
      <div class="muted">${fmtN(fl.since, 1)} מתוך ${fmtN(fl.every, 0)} ש׳ מאז הטיפול${e.lastService ? ' (' + fmtD(e.lastService) + ')' : ''}</div></div>`
      : `<div class="muted">${e.hours !== '' && e.hours != null ? fmtN(e.hours) + ' שעות · ' : ''}</div>`}
    ${e.nextService ? `<div class="muted">טיפול הבא ${fmtD(e.nextService)}</div>` : ''}
    <div class="acts"><button class="btn sm" data-act="svc">רישום טיפול</button><button class="btn sm danger" data-act="fault">${ic('wrench')}דיווח תקלה</button></div>`; },
    { icon: 'box', addLabel: 'פריט ציוד', emptyText: 'עוד לא הוזן ציוד', act: (a, id) => {
        const e = DB.get('equipment', id);
        if (a === 'svc') { const prev = {...e}; DB.put('equipment', {...e, lastService: today(), svcTime: nowHM()}); toast('נרשם טיפול היום · מונה השעות התאפס', () => DB.put('equipment', prev)); }
        if (a === 'fault') openFault({type: e.type, item: e.name});
      } });
  v.querySelector('.head').insertAdjacentHTML('afterend', `<div class="card flcfg"><b>${ic('drone')} שעות טיסה</b><div class="muted">נספרות מהסוללות שנרשמות בסגירת יום</div>
    <div class="row"><label>דקות טיסה לסוללה<input type="number" min="1" step="any" inputmode="decimal" data-fc="min" value="${fc.min}"></label>
    <label>טיפול כל (שעות)<input type="number" min="1" inputmode="numeric" data-fc="every" value="${fc.every}"></label></div></div>`);
  v.querySelector('.flcfg').onchange = e => { const k = e.target.dataset.fc, n = +e.target.value; if (!k || !(n > 0)) return; DB.put('config', {...fleetCfg(), id: 'fleet', [k]: n}, true); toast('נשמר לכולם'); render(); };
};
// Flight hours: batteries logged at day close × minutes per battery. Service due every N hours since lastService.
const SVC_WARN = 10;
const fleetCfg = () => ({min: 15, every: 100, ...DB.get('config', 'fleet')});
const flight = e => {
  const fc = fleetCfg(), svc = e.lastService ? e.lastService + ' ' + (e.svcTime || '00:00') : '';
  let bats = 0, since = 0;
  for (const c of DB.list('closes')) { const n = +c.bats?.[e.name] || 0; if (!n) continue; bats += n; if (!svc || c.date + ' ' + (c.at || '23:59') > svc) since += n; }
  const h = n => n * fc.min / 60, every = +e.svcEvery || fc.every, base = +e.hours || 0;
  const s = h(since) + (svc ? 0 : base);
  return {bats, total: base + h(bats), since: s, every, left: every - s};
};

VIEWS.hours = v => {
  const workers = DB.list('workers').sort((a, b) => a.name.localeCompare(b.name));
  const all = DB.list('hours');
  const mode = UI.hMode || 'week';
  const from = mode === 'week' ? ymd(weekStart()) : today().slice(0, 8) + '01';
  const rows = all.filter(h => h.date >= from).sort((a, b) => (b.date + (b.start || '')).localeCompare(a.date + (a.start || '')));
  const open = all.filter(h => h.start && !h.end);
  const sum = workers.map(w => { const hs = rows.filter(h => h.worker === w.name); const hrs = hs.reduce((s, h) => s + hoursOf(h), 0); return {w, hrs, dun: hs.reduce((s, h) => s + (+h.dunam || 0), 0), pay: w.rate ? hrs * w.rate : null}; });
  v.innerHTML = `
    <div class="head"><h2>נוכחות</h2></div>
    ${workers.length ? `<div class="grid" style="margin-bottom:18px">${workers.map(w => { const o = open.find(h => h.worker === w.name); return `<div class="card row"><div class="sp"><b>${esc(w.name)}</b><div class="muted">${esc(w.role || '')}${o ? ' · במשמרת מ-' + esc(o.start) : ''}</div></div>
      ${o ? `<button class="btn acc" data-out="${esc(o.id)}">סיום משמרת</button>` : `<button class="btn pri" data-in="${esc(w.name)}">כניסה</button>`}</div>`; }).join('')}</div>` : `<div class="empty" style="margin-bottom:18px">הוסיפו עובדים כדי לדווח שעות</div>`}
    <div class="head"><h2>סיכום</h2>
      <div class="filters" style="margin:0"><button data-m="week" class="${mode === 'week' ? 'on' : ''}">השבוע</button><button data-m="month" class="${mode === 'month' ? 'on' : ''}">החודש</button></div>
      <button class="btn" data-csv>ייצוא לאקסל</button><button class="btn pri" data-addh>+ דיווח ידני</button></div>
    <div class="scroll"><table><thead><tr><th>עובד</th><th>שעות</th><th>דונם</th><th>לתשלום</th></tr></thead><tbody>
      ${sum.map(s => `<tr><td>${esc(s.w.name)}</td><td>${fmtN(s.hrs)}</td><td>${fmtN(s.dun)}</td><td>${s.pay != null ? '₪' + fmtN(s.pay, 0) : '—'}</td></tr>`).join('')}
      <tr><td><b>סה״כ</b></td><td><b>${fmtN(sum.reduce((a, s) => a + s.hrs, 0))}</b></td><td><b>${fmtN(sum.reduce((a, s) => a + s.dun, 0))}</b></td><td></td></tr>
    </tbody></table></div>
    <h3 style="margin-top:18px">דיווחים</h3>
    <div class="scroll"><table><thead><tr><th>תאריך</th><th>עובד</th><th>שעות</th><th>סה״כ</th><th>דונם</th></tr></thead><tbody>
      ${rows.map(h => `<tr data-h="${esc(h.id)}" style="cursor:pointer"><td>${fmtD(h.date)}</td><td>${esc(h.worker)}</td><td dir="ltr" style="text-align:right">${esc(h.start || '')}–${esc(h.end || '…')}</td><td>${fmtN(hoursOf(h))}</td><td>${h.dunam ? fmtN(h.dunam) : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">אין דיווחים בתקופה</td></tr>'}
    </tbody></table></div>
    <div class="head" style="margin-top:24px"><h2>עובדים</h2><button class="btn" data-addw>+ עובד</button></div>
    <div class="grid">${workers.map(w => `<div class="card click" data-w="${esc(w.id)}"><b>${esc(w.name)}</b><div class="muted">${esc(w.role || '')} ${w.phone ? '· <span dir="ltr">' + esc(w.phone) + '</span>' : ''}</div></div>`).join('')}</div>`;
  v.onclick = e => {
    const t = e.target, d = t.dataset;
    if (d.in) DB.put('hours', {worker: d.in, date: today(), start: nowHM(), end: ''}), toast('כניסה נרשמה ' + nowHM());
    else if (d.out) { const h = DB.get('hours', d.out); h.end = nowHM(); DB.put('hours', h); openForm('hours', {...h}); }
    else if (d.m) { UI.hMode = d.m; render(); }
    else if (t.closest('[data-addh]')) openForm('hours');
    else if (t.closest('[data-addw]')) openForm('workers');
    else if (t.closest('[data-csv]')) {
      const lines = [['תאריך','עובד','התחלה','סיום','הפסקה','שעות','דונם','הערות'].map(I18N.t), ...rows.map(h => [h.date, h.worker, h.start, h.end, h.brk, fmtN(hoursOf(h), 2), h.dunam, h.notes])];
      download(`${I18N.t('שעות')}-${from}.csv`, '﻿' + lines.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
    }
    else if (t.closest('[data-h]')) openForm('hours', {...DB.get('hours', t.closest('[data-h]').dataset.h)});
    else if (t.closest('[data-w]')) openForm('workers', {...DB.get('workers', t.closest('[data-w]').dataset.w)});
  };
};

VIEWS.calendar = v => {
  const base = UI.calMonth || (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); })();
  UI.calMonth = base;
  const start = weekStart(base);
  const days = Array.from({length: 42}, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
  const sp = DB.list('sprays').filter(x => x.status !== 'בוטל'), ev = DB.list('events'), tk = DB.list('tasks').filter(t => t.due && t.status !== 'בוטלה');
  const sel = UI.calDay || today();
  const dayItems = s => [...sp.filter(x => x.date === s).map(x => ({k: 'sprays', r: x, s: (x.time ? x.time + ' ' : '') + sprayTitle(x), sp: 1})), ...ev.filter(e => e.date === s).sort((a, b) => (a.time || '').localeCompare(b.time || '')).map(e => ({k: 'events', r: e, s: (e.time ? e.time + ' ' : '') + e.title})),
                         ...tk.filter(t => t.due === s).map(t => ({k: 'tasks', r: t, s: t.title, t: 1})),
                         ...DB.list('reminders').filter(r => r.date === s && r.status !== 'בוצעה').map(r => ({k: 'reminders', r, s: r.text, t: 1, rm: 1}))];
  v.innerHTML = `
    <div class="head">${I18N.lang === 'en' ? '<button class="btn" data-nav="-1" aria-label="חודש קודם">‹</button>' : '<button class="btn" data-nav="1" aria-label="חודש הבא">›</button>'}
      <h2 style="text-align:center">${base.toLocaleDateString(I18N.loc, {month: 'long', year: 'numeric'})}</h2>
      ${I18N.lang === 'en' ? '<button class="btn" data-nav="1" aria-label="חודש הבא">›</button>' : '<button class="btn" data-nav="-1" aria-label="חודש קודם">‹</button>'}
      <button class="btn" data-nav="0">היום</button><button class="btn hide-m" data-add>${ic('plus')}אירוע</button><button class="btn pri hide-m" data-spray>${ic('plus')}יום ריסוס</button></div>
    <div class="cal">${(I18N.lang === 'en' ? ['S','M','T','W','T','F','S'] : ['א','ב','ג','ד','ה','ו','ש']).map(d => `<div class="dow">${d}</div>`).join('')}
      ${days.map(d => { const s = ymd(d), it = dayItems(s); return `<div class="d ${d.getMonth() !== base.getMonth() ? 'out' : ''} ${s === today() ? 'today' : ''} ${s === sel ? 'sel' : ''}" data-day="${s}"><div class="n">${d.getDate()}</div>${it.slice(0, 3).map(x => `<div class="ev ${x.t ? 't' : x.sp ? 's' : ''}">${esc(x.s)}</div>`).join('')}${it.length > 3 ? `<div class="muted" style="font-size:11px">+${it.length - 3}</div>` : ''}</div>`; }).join('')}
    </div>
    <div class="card" style="margin-top:14px"><div class="row"><h3 class="sp" style="margin:0">${esc(fmtRel(sel))} · ${parseD(sel).toLocaleDateString(I18N.loc, {day: 'numeric', month: 'long'})}</h3><button class="btn sm" data-addday>${ic('plus')}אירוע</button><button class="btn sm pri" data-spray>${ic('plus')}יום ריסוס</button></div>
      <ul class="plain">${dayItems(sel).map(x => `<li data-k="${x.k}" data-id="${esc(x.r.id)}" style="cursor:pointer">${x.rm ? chip('תזכורת', 's-warn') : x.t ? chip('משימה', 's-wait') : x.sp ? chip(x.r.status, {'מתוכנן':'s-info','בוצע':'s-done'}[x.r.status]) : `<span class="chip s-ok">${esc(x.r.type || 'אירוע')}</span>`}<span class="sp">${esc(x.s)}</span></li>`).join('') || '<li class="muted">אין אירועים ביום הזה</li>'}</ul></div>`;
  fab('יום ריסוס', () => openSpray({date: sel}));
  v.onclick = e => {
    const t = e.target.closest('[data-nav],[data-add],[data-spray],[data-addday],[data-day],[data-k]'); if (!t) return;
    const d = t.dataset;
    if (d.nav) { UI.calMonth = +d.nav ? new Date(base.getFullYear(), base.getMonth() + +d.nav, 1) : null; if (!+d.nav) UI.calDay = today(); render(); }
    else if ('add' in d) openForm('events', {date: sel});
    else if ('addday' in d) openForm('events', {date: sel});
    else if ('spray' in d) openSpray({date: sel});
    else if (d.day) { UI.calDay = d.day; render(); }
    else if (d.k === 'sprays') openSpray(DB.get('sprays', d.id));
    else if (d.k) openForm(d.k, {...DB.get(d.k, d.id)});
  };
};

VIEWS.settings = v => {
  const c = Sync.cfg();
  const sql = `create table if not exists items (
  id text primary key,
  kind text not null,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table items enable row level security;
create policy "team" on items for all using (true) with check (true);
alter publication supabase_realtime add table items;`;
  v.innerHTML = `
    <h2>סנכרון בין כל העובדים</h2>
    <div class="card" style="display:grid;gap:10px">
      <p style="margin:0">כרגע הנתונים נשמרים ${Sync.sb ? '<b>בשרת המשותף</b> ומתעדכנים אצל כולם בזמן אמת.' : '<b>רק במכשיר הזה</b>. כדי שכולם יעבדו יחד, מחברים פעם אחת שרת Supabase (חינמי).'}</p>
      <label>כתובת הפרויקט (Project URL)<input id="sbUrl" dir="ltr" value="${esc(c.url)}" placeholder="https://xxxx.supabase.co"></label>
      <label>מפתח ציבורי (anon / publishable key)<input id="sbKey" dir="ltr" value="${esc(c.key)}"></label>
      <div class="row"><button class="btn pri" id="sbSave">שמירה וחיבור</button><button class="btn" id="sbOff">ניתוק</button></div>
      <details><summary>איך מקימים שרת (5 דקות)</summary>
        <ol><li>נרשמים ב-supabase.com ויוצרים פרויקט חדש.</li><li>ב-SQL Editor מדביקים ומריצים:</li></ol>
        <pre>${esc(sql)}</pre>
        <ol start="3"><li>ב-Project Settings → API מעתיקים את ה-URL ואת ה-anon key לכאן.</li></ol></details>
    </div>
    <h2 style="margin-top:22px">גיבוי</h2>
    <div class="card row"><button class="btn" id="bkOut">הורדת גיבוי</button><label class="btn" style="cursor:pointer">טעינת גיבוי<input type="file" id="bkIn" accept=".json" hidden></label>
      <span class="muted">${Object.values(DB.data).reduce((s, k) => s + Object.keys(k).length, 0)} רשומות</span></div>
    <h2 style="margin-top:22px">התקנה בטלפון</h2>
    <div class="card"><p style="margin:0">אייפון: Safari ← שיתוף ← "הוסף למסך הבית". אנדרואיד: Chrome ← ⋮ ← "התקן אפליקציה". האפליקציה תיפתח במסך מלא ותעבוד גם בלי קליטה.</p></div>`;
  $('#sbSave').onclick = () => { Sync.sb = null; localStorage.setItem('agri.cfg', JSON.stringify({url: $('#sbUrl').value.trim(), key: $('#sbKey').value.trim()})); Sync.start().then(() => { toast(Sync.sb ? 'מחובר' : 'לא הצליח להתחבר'); render(); }); };
  $('#sbOff').onclick = () => { localStorage.removeItem('agri.cfg'); location.reload(); };
  $('#bkOut').onclick = () => download(`${I18N.t('גיבוי')}-${today()}.json`, JSON.stringify(DB.data), 'application/json');
  $('#bkIn').onchange = async e => {
    try { const d = JSON.parse(await e.target.files[0].text()); for (const k in d) for (const id in d[k]) if (DB.merge(k, d[k][id])) Sync.push(k, d[k][id]); DB.save(); toast('הגיבוי נטען'); render(); }
    catch { toast('קובץ לא תקין'); }
  };
};

/* ================= map ================= */
const STATUS_COLOR = {'ממתין':'#f08a12','בוצע':'#16a34a','חלקי':'#2563eb','נדחה':'#d63a2f'};
const PALETTE = ['#e11d48','#2563eb','#16a34a','#f59e0b','#7c3aed','#0891b2','#db2777','#65a30d','#ea580c','#4f46e5','#0d9488','#a16207'];
const NONE = 'ללא קבוצה';

function ringArea(c) { // m², geodesic approx (lng,lat)
  const R = 6378137, d = Math.PI / 180; let a = 0;
  for (let i = 0; i < c.length; i++) { const p1 = c[i], p2 = c[(i + 1) % c.length]; a += (p2[0] - p1[0]) * d * (2 + Math.sin(p1[1] * d) + Math.sin(p2[1] * d)); }
  return Math.abs(a * R * R / 2);
}
const polyArea = rs => ringArea(rs[0]) - rs.slice(1).reduce((s, r) => s + ringArea(r), 0);
function geomArea(g) {
  if (!g) return 0;
  if (g.type === 'Polygon') return polyArea(g.coordinates);
  if (g.type === 'MultiPolygon') return g.coordinates.reduce((s, p) => s + polyArea(p), 0);
  if (g.type === 'GeometryCollection') return g.geometries.reduce((s, x) => s + geomArea(x), 0);
  return 0;
}

async function readKml(file) {
  let text;
  if (/\.kmz$/i.test(file.name)) {
    const zip = await JSZip.loadAsync(file);
    const k = Object.keys(zip.files).find(n => /\.kml$/i.test(n));
    if (!k) throw new Error('אין KML בתוך ה-KMZ');
    text = await zip.files[k].async('string');
  } else text = await file.text();
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('קובץ KML לא תקין');
  // keep folder path of each placemark as a property
  for (const pm of doc.getElementsByTagName('Placemark')) {
    const path = []; let p = pm.parentElement;
    while (p) { if (p.tagName === 'Folder') { const n = [...p.children].find(c => c.tagName === 'name'); if (n) path.unshift(n.textContent.trim()); } p = p.parentElement; }
    if (!path.length) continue;
    let ed = [...pm.children].find(c => c.tagName === 'ExtendedData');
    if (!ed) { ed = doc.createElementNS(pm.namespaceURI, 'ExtendedData'); pm.append(ed); }
    const add = (k, v) => { const dEl = doc.createElementNS(pm.namespaceURI, 'Data'); dEl.setAttribute('name', k); const vEl = doc.createElementNS(pm.namespaceURI, 'value'); vEl.textContent = v; dEl.append(vEl); ed.append(dEl); };
    add('תיקייה', path[path.length - 1]); if (path.length > 1) add('נתיב תיקייה', path.join(' / '));
  }
  const gj = toGeoJSON.kml(doc);
  const docName = [...(doc.getElementsByTagName('Document')[0]?.children || [])].find(c => c.tagName === 'name')?.textContent.trim();
  return {gj, docName};
}

function toKml(name, fields) {
  const coords = r => r.map(p => `${p[0]},${p[1]},0`).join(' ');
  const poly = c => `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords(c[0])}</coordinates></LinearRing></outerBoundaryIs>${c.slice(1).map(h => `<innerBoundaryIs><LinearRing><coordinates>${coords(h)}</coordinates></LinearRing></innerBoundaryIs>`).join('')}</Polygon>`;
  const geom = g => g.type === 'Polygon' ? poly(g.coordinates) : g.type === 'MultiPolygon' ? `<MultiGeometry>${g.coordinates.map(poly).join('')}</MultiGeometry>`
    : g.type === 'Point' ? `<Point><coordinates>${g.coordinates[0]},${g.coordinates[1]},0</coordinates></Point>`
    : g.type === 'LineString' ? `<LineString><coordinates>${coords(g.coordinates)}</coordinates></LineString>`
    : g.type === 'GeometryCollection' ? `<MultiGeometry>${g.geometries.map(geom).join('')}</MultiGeometry>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(name)}</name>
${fields.map(f => `<Placemark><name>${esc(f.name)}</name><description>${esc(`${fmtN(f.area)} ${I18N.lang === 'en' ? 'dunam' : 'דונם'} · ${I18N.t(f.status)}${f.notes ? ' · ' + f.notes : ''}`)}</description><ExtendedData><Data name="dunam"><value>${fmtN(f.area, 2)}</value></Data><Data name="status"><value>${esc(I18N.t(f.status))}</value></Data></ExtendedData>${geom(f.geo)}</Placemark>`).join('\n')}
</Document></kml>`;
}

/* ===== shapes in a KML: plots, yellow circles near houses (not plots), big outline areas (not plots) ===== */
const ROLE_TXT = {'חלקה': 'plot', 'אזור צהוב': 'zone', 'קו מתאר': 'outline', 'נקודת מידע': 'mark'};
const ZONE = {color: '#facc15', weight: 2, fillColor: '#facc15', fillOpacity: .38};
const Shapes = {
  cache: {},
  rings(g) { return !g ? [] : g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map(p => p[0]) : g.type === 'GeometryCollection' ? g.geometries.flatMap(x => this.rings(x)) : []; },
  xy(ring, lat0) { const k = 111320, c = Math.cos(lat0 * Math.PI / 180); return ring.map(p => [p[0] * k * c, p[1] * k]); },
  // a drawn circle: many points, all about the same distance from the centre, round outline
  circle(ring) {
    const P = this.xy(ring, ring[0][1]); if (P.length > 1 && P[0][0] === P.at(-1)[0] && P[0][1] === P.at(-1)[1]) P.pop();
    if (P.length < 12) return false;
    const cx = P.reduce((a, p) => a + p[0], 0) / P.length, cy = P.reduce((a, p) => a + p[1], 0) / P.length;
    const d = P.map(p => Math.hypot(p[0] - cx, p[1] - cy)), m = d.reduce((a, x) => a + x, 0) / d.length;
    if (!m) return false;
    const sd = Math.sqrt(d.reduce((a, x) => a + (x - m) ** 2, 0) / d.length);
    let per = 0, ar = 0; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; per += Math.hypot(b[0] - a[0], b[1] - a[1]); ar += a[0] * b[1] - b[0] * a[1]; }
    const iso = 4 * Math.PI * Math.abs(ar / 2) / per ** 2;
    return P.length >= 8 && sd / m < .12 && iso > .88 ? 2 : iso > .8 && sd / m < .2 ? 1 : 0; // 2: circle, 1: roundish
  },
  inside(pt, P) { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; },
  segDist(p, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy; let t = l ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); },
  // auto role for every shape of a layer (cached; geometry never changes after upload)
  layer(id) {
    const fs = DB.list('fields').filter(f => f.layer === id), key = fs.length;
    const c = this.cache[id]; if (c && c.key === key) return c;
    const lat0 = fs.flatMap(f => this.rings(f.geo))[0]?.[0]?.[1] || 32;
    const info = {}, polys = [];
    for (const f of fs) {
      const rs = this.rings(f.geo).map(r => this.xy(r, lat0));
      const round = rs.length ? Math.min(...this.rings(f.geo).map(r => this.circle(r))) : 0;
      const auto = f.geo?.type === 'Point' || f.geo?.type === 'MultiPoint' ? 'mark' : f.geo?.type === 'LineString' || f.geo?.type === 'MultiLineString' ? 'outline' : round === 2 ? 'zone' : 'plot';
      info[f.id] = {auto, round, rs, box: rs.length ? rs.flat().reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [1e12, 1e12, -1e12, -1e12]) : null, area: f.area};
      if (auto === 'plot' && rs.length) polys.push(f.id);
    }
    // a shape that holds two or more other shapes is an area outline, not a plot
    for (const id of polys) {
      const o = info[id]; let n = 0;
      for (const j of polys) { if (j === id || info[j].area >= o.area) continue; const b = info[j].box, ctr = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
        if (o.rs.some(r => this.inside(ctr, r)) && ++n >= 2) { o.auto = 'outline'; break; } }
    }
    // a filled roundish shape among plots drawn without fill (Google Earth circle around houses): also a yellow circle
    const filled = f => +(f.props?.['fill-opacity'] ?? 1) > .05, plotsF = fs.filter(f => info[f.id].auto === 'plot');
    if (plotsF.filter(filled).length < plotsF.length / 2) for (const f of plotsF) if (filled(f) && info[f.id].round) info[f.id].auto = 'zone';
    // same line colour as the found outlines (and not the usual plot colour): also an outline, e.g. a small area with one plot
    const col = f => f.props?.stroke || '', cnt = {};
    for (const f of fs) if (info[f.id].auto === 'plot' && col(f)) cnt[col(f)] = (cnt[col(f)] || 0) + 1;
    const plotCol = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
    const oc = new Set(fs.filter(f => info[f.id].auto === 'outline' && col(f) && col(f) !== plotCol).map(col));
    for (const f of fs) if (info[f.id].auto === 'plot' && oc.has(col(f))) info[f.id].auto = 'outline';
    return this.cache[id] = {key, info, lat0};
  },
  role(f) { return ROLE_TXT[f.role] || this.layer(f.layer).info[f.id]?.auto || 'plot'; },
  // plots closer than the join distance (default 8 m, set on the map panel) form one block
  gap: () => +(DB.get('config', 'map')?.join ?? 8),
  touch(A, B, tol = Shapes.gap()) {
    const a = A.box, b = B.box;
    if (a[0] > b[2] + tol || b[0] > a[2] + tol || a[1] > b[3] + tol || b[1] > a[3] + tol) return false;
    const near = (X, Y) => X.rs.some(r => r.some(p => Y.rs.some(q => { if (this.inside(p, q)) return true; for (let i = 0; i < q.length - 1; i++) if (this.segDist(p, q[i], q[i + 1]) < tol) return true; return false; })));
    return near(A, B) || near(B, A);
  },
  blocks(plots) {
    if (!plots.length) return new Map();
    const L0 = this.layer(plots[0].layer), key = this.gap() + ':' + plots.map(f => f.id + (f.solo ? '!' : '')).join();
    if (L0.bkey === key) return L0.blocks;
    const par = {}, find = x => par[x] === x ? x : (par[x] = find(par[x]));
    for (const f of plots) par[f.id] = f.id;
    const ps = this.gap() ? plots.filter(f => !f.solo && L0.info[f.id]?.rs.length) : [];
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++)
      if (find(ps[i].id) !== find(ps[j].id) && this.touch(L0.info[ps[i].id], L0.info[ps[j].id])) par[find(ps[i].id)] = find(ps[j].id);
    const by = {}; for (const f of plots) (by[find(f.id)] ||= []).push(f.id);
    const out = new Map(); for (const ids of Object.values(by)) for (const id of ids) out.set(id, ids);
    L0.bkey = key; return L0.blocks = out;
  }
};
const isPlot = f => Shapes.role(f) === 'plot';
const areaName = a => a.name.split(/:| \| /)[0].trim().slice(0, 30);
// today's plots: from today's spray days of this user (or all of today's, if none is theirs)
function todayFields(who = me(), d = today()) {
  const sp = DB.list('sprays').filter(s => s.date === d && s.status !== 'בוטל'), mine = sp.filter(s => !s.workers?.length || s.workers.includes(who));
  return [...new Map((mine.length ? mine : sp).flatMap(sprayFields).map(f => [f.id, f])).values()];
}
// draw chosen areas on satellite tiles into a PNG (north up), with the plots, yellow circles and a title
async function shotImage({areas, plots, zones, lines, marks, day}) {
  const geos = (areas.length ? areas : plots).map(f => f.geo).filter(Boolean);
  const b = L.geoJSON({type: 'GeometryCollection', geometries: geos}).getBounds(); if (!b.isValid()) throw new Error('אין שטח');
  const P = (lat, lng, z) => { const sc = 256 * 2 ** z, r = lat * Math.PI / 180; return [(lng + 180) / 360 * sc, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * sc]; };
  let z = 19; for (; z > 8; z--) { const a = P(b.getNorth(), b.getWest(), z), c = P(b.getSouth(), b.getEast(), z); if (Math.max(c[0] - a[0], c[1] - a[1]) <= 1500) break; }
  const a = P(b.getNorth(), b.getWest(), z), c = P(b.getSouth(), b.getEast(), z), pad = Math.max(40, (c[0] - a[0]) * .06, (c[1] - a[1]) * .06);
  const x0 = a[0] - pad, y0 = a[1] - pad, W = Math.round(Math.max(c[0] - a[0] + 2 * pad, 720)), H = Math.round(c[1] - a[1] + 2 * pad), HD = 76;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H + HD; const g = cv.getContext('2d');
  g.fillStyle = '#c9d3c4'; g.fillRect(0, HD, W, H);
  const xs = Math.floor(x0 / 256), ys = Math.floor(y0 / 256), xe = Math.floor((x0 + W) / 256), ye = Math.floor((y0 + H) / 256);
  const tile = (tx, ty) => new Promise(ok => { const im = new Image(); im.crossOrigin = 'anonymous'; const t = setTimeout(() => ok(null), 9000);
    im.onload = () => { clearTimeout(t); ok(im); }; im.onerror = () => { clearTimeout(t); ok(null); };
    im.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${ty}/${tx}`; });
  const jobs = []; for (let tx = xs; tx <= xe; tx++) for (let ty = ys; ty <= ye; ty++) jobs.push(tile(tx, ty).then(im => im && g.drawImage(im, tx * 256 - x0, ty * 256 - y0 + HD)));
  await Promise.all(jobs);
  const pt = ([lng, lat]) => { const p = P(lat, lng, z); return [p[0] - x0, p[1] - y0 + HD]; };
  const rings = geo => !geo ? [] : geo.type === 'Polygon' ? geo.coordinates : geo.type === 'MultiPolygon' ? geo.coordinates.flat() : geo.type === 'GeometryCollection' ? geo.geometries.flatMap(rings) : geo.type === 'LineString' ? [geo.coordinates] : [];
  const path = (geo, close = true) => { g.beginPath(); for (const r of rings(geo)) r.forEach((q, i) => { const [x, y] = pt(q); i ? g.lineTo(x, y) : g.moveTo(x, y); }), close && g.closePath(); };
  g.save(); g.beginPath(); g.rect(0, HD, W, H); g.clip(); g.lineJoin = 'round';
  for (const f of lines) { path(f.geo); g.strokeStyle = /^#[0-9a-f]{6}$/i.test(f.props?.stroke || '') ? f.props.stroke : '#fff'; g.lineWidth = 2; g.stroke(); }
  for (const f of plots) { if (!f.geo) continue; const col = STATUS_COLOR[f.status] || '#f08a12'; path(f.geo); g.globalAlpha = f.status === 'בוצע' ? .5 : .3; g.fillStyle = col; g.fill(); g.globalAlpha = 1; g.strokeStyle = col; g.lineWidth = 2.5; g.stroke(); }
  for (const f of zones) { path(f.geo); g.globalAlpha = .4; g.fillStyle = ZONE.color; g.fill(); g.globalAlpha = 1; g.strokeStyle = ZONE.color; g.lineWidth = 2; g.stroke(); }
  for (const f of areas) { path(f.geo); g.strokeStyle = '#000'; g.lineWidth = 7; g.globalAlpha = .35; g.stroke(); g.globalAlpha = 1; g.strokeStyle = '#facc15'; g.lineWidth = 4; g.stroke(); }
  for (const f of marks) if (f.geo?.type === 'Point') { const [x, y] = pt(f.geo.coordinates); g.beginPath(); g.arc(x, y, 7, 0, 7); g.fillStyle = '#2563eb'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke(); }
  g.font = 'bold 22px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const f of areas) { const bb = L.geoJSON(f.geo).getBounds(), [x, y] = pt([bb.getCenter().lng, bb.getNorth()]), t = areaName(f), w = g.measureText(t).width + 18, yy = Math.max(y + 22, HD + 20);
    g.fillStyle = 'rgba(15,23,42,.85)'; g.fillRect(x - w / 2, yy - 16, w, 32); g.fillStyle = '#fff'; g.fillText(t, x, yy); }
  g.restore();
  const inA = plots.filter(f => f.geo && b.pad(.05).intersects(L.geoJSON(f.geo).getBounds())), dn = inA.filter(f => f.status === 'בוצע');
  g.fillStyle = '#14532d'; g.fillRect(0, 0, W, HD); g.fillStyle = '#fff'; g.direction = I18N.lang === 'en' ? 'ltr' : 'rtl'; g.textAlign = 'start'; g.textBaseline = 'alphabetic';
  const X = g.direction === 'rtl' ? W - 18 : 18, T = I18N.t;
  g.font = 'bold 26px system-ui, sans-serif'; g.fillText((areas.length ? T('אזור') + ' ' + areas.map(areaName).join(', ') : T(day ? 'מפת היום' : 'מפה')) + ' · ' + new Date().toLocaleDateString(I18N.loc, {weekday: 'short', day: 'numeric', month: 'numeric'}), X, 34);
  g.font = '18px system-ui, sans-serif'; g.fillText(`${inA.length} ${T('חלקות')} · ${fmtN(inA.reduce((s, f) => s + f.area, 0), 0)} ${T('דונם')} · ${T('בוצע')} ${dn.length}/${inA.length}`, X, 62);
  return new Promise((ok, no) => cv.toBlob(bl => bl ? ok(bl) : no(new Error('canvas')), 'image/png'));
}

const MapV = {
  layers: {}, hidden: new Set(),
  activeLayer() {
    const ls = DB.list('layers').sort((a, b) => b.created_at.localeCompare(a.created_at));
    let id; try { id = localStorage.getItem('agri.layer'); } catch {}
    return ls.find(l => l.id === id) || ls[0];
  },
  groupKey() { try { return localStorage.getItem('agri.gk') || 'auto'; } catch { return 'auto'; } },
  groupOf(f, gk) {
    if (gk === 'manual') return f.group || NONE;
    if (gk === 'grower') return f.grower || NONE;
    if (gk === 'day') return f.day ? fmtD(f.day) : NONE;
    if (gk === 'status') return f.status;
    if (gk === 'auto') return f.group || f.props?.['תיקייה'] || NONE;
    return f.props?.[gk] != null && f.props[gk] !== '' ? String(f.props[gk]) : NONE;
  },
  colorBy() { try { return localStorage.getItem('agri.cb') || 'status'; } catch { return 'status'; } },

  build(v) {
    v.innerHTML = `<div class="mapwrap"><div id="map"></div><aside class="side" id="side"></aside></div>`;
    const m = UI.map = L.map('map', {zoomControl: true, attributionControl: true, rotate: true, touchRotate: true, bearing: +(localStorage.getItem('agri.bearing') || 0), rotateControl: false}).setView([32.18, 34.92], 12);
    m.on('rotate', () => { const b = Math.round(m.getBearing()); localStorage.setItem('agri.bearing', b); const n = $('#northBtn'); if (n) n.firstChild.style.transform = `rotate(${-b}deg)`; });
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {maxZoom: 19, attribution: 'Esri'});
    const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '© OpenStreetMap'});
    sat.addTo(m); L.control.layers({'לוויין': sat, 'מפה': osm}, null, {position: 'topleft'}).addTo(m);
    const lg = L.control({position: 'topleft'});
    lg.onAdd = () => { const d = L.DomUtil.create('div', 'legend'); d.id = 'legend'; return d; };
    lg.addTo(m);
    m.on('popupopen', () => m.getContainer().classList.add('popopen')).on('popupclose', () => m.getContainer().classList.remove('popopen'));
    const tools = L.control({position: 'topright'});
    tools.onAdd = () => {
      const d = L.DomUtil.create('div', 'mtools');
      d.innerHTML = `<button id="locBtn" title="המיקום שלי">◎<small>מיקום</small></button>
        <button id="northBtn" title="צפון"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M12 2l6 18-6-4-6 4z" fill="#d63a2f"/><path d="M12 2v14l-6 4z" fill="#8b1d16"/></svg><small>צפון</small></button>
        <button data-rot="-15" title="סיבוב שמאלה">⟲<small>סובב</small></button>
        <button data-rot="15" title="סיבוב ימינה">⟳<small>סובב</small></button>
        <button id="quickBtn" title="סימון מהיר">✓<small>סימון</small></button>
        <button id="lblBtn" title="כיתוב של נקודות המידע">Aa<small>כיתוב</small></button>
        <button id="shotBtn" title="צילום אזורים ושיתוף">📷<small>צילום</small></button>`;
      L.DomEvent.disableClickPropagation(d);
      d.onclick = ev => {
        const b = ev.target.closest('button'); if (!b) return;
        if (b.dataset.rot) m.setBearing(m.getBearing() + +b.dataset.rot);
        if (b.id === 'northBtn') m.setBearing(0);
        if (b.id === 'locBtn') { if (MapV.follow) { m.stopLocate(); MapV.follow = false; MapV.me?.remove(); MapV.acc?.remove(); MapV.me = MapV.acc = null; b.classList.remove('on'); } else { MapV.follow = true; MapV.first = true; b.classList.add('on'); m.locate({watch: true, enableHighAccuracy: true}); } }
        if (b.id === 'shotBtn') MapV.shot ? MapV.shotEnd() : MapV.shotStart();
        if (b.id === 'lblBtn') { const on = localStorage.getItem('agri.lbl') === '0'; localStorage.setItem('agri.lbl', on ? '1' : '0'); b.classList.toggle('on', on); MapV.placeLabels(); }
        if (b.id === 'quickBtn') { MapV.quick = !MapV.quick; b.classList.toggle('on', MapV.quick); toast(MapV.quick ? 'סימון מהיר: לחיצה על שטח מסמנת אותו כבוצע' : 'סימון מהיר כבוי'); }
      };
      setTimeout(() => { $('#quickBtn')?.classList.toggle('on', !!MapV.quick); $('#lblBtn')?.classList.toggle('on', localStorage.getItem('agri.lbl') !== '0'); $('#northBtn').firstChild.style.transform = `rotate(${-m.getBearing()}deg)`; });
      return d;
    };
    tools.addTo(m);
    MapV.follow = false;
    m.on('locationfound', e => {
      if (!MapV.me) { MapV.acc = L.circle(e.latlng, {radius: e.accuracy, color: '#2563eb', weight: 1, fillOpacity: .1, interactive: false}).addTo(m); MapV.me = L.circleMarker(e.latlng, {radius: 9, color: '#fff', fillColor: '#2563eb', fillOpacity: 1, weight: 3, interactive: false}).addTo(m); }
      else { MapV.me.setLatLng(e.latlng); MapV.acc.setLatLng(e.latlng).setRadius(e.accuracy); }
      if (MapV.first) { m.setView(e.latlng, Math.max(m.getZoom(), 16)); MapV.first = false; }
    });
    m.on('locationerror', () => { toast('אין הרשאת מיקום'); MapV.follow = false; $('#locBtn')?.classList.remove('on'); });
    this.airFg = L.featureGroup().addTo(m);
    this.fg = L.featureGroup().addTo(m);
    this.lbl = L.featureGroup().addTo(m);
    let lt; const relabel = () => { clearTimeout(lt); lt = setTimeout(() => this.placeLabels(), 120); };
    m.on('zoomend moveend rotate resize', relabel);
    m.on('click', e => { if (this.shot) this.shotPick(e.latlng); });
    this.fitted = null; this.shot = null;
    this.refresh();
    if (UI.shotNow) { UI.shotNow = false; this.shotStart(); }
  },

  refresh() {
    const m = UI.map; if (!m) return;
    const Lr = this.activeLayer(), gk = this.groupKey(), cb = this.colorBy();
    const allFs = Lr ? DB.list('fields').filter(f => f.layer === Lr.id) : [];
    const day = !!UI.mapDay; let fs, others, dayB = null;
    if (day) { // today's map: only today's plots, and the circles, pins and areas around them
      fs = todayFields();
      dayB = fs.length ? L.geoJSON({type: 'GeometryCollection', geometries: fs.map(f => f.geo).filter(Boolean)}).getBounds() : null;
      const near = dayB?.pad(.3); others = near ? allFs.filter(f => !isPlot(f) && f.geo && near.intersects(L.geoJSON(f.geo).getBounds())) : [];
    } else { fs = allFs.filter(isPlot); others = allFs.filter(f => !isPlot(f)); }
    this.cur = {fs, others, day};
    $('#pageTitle').textContent = day ? 'מפת היום' : ROUTES.map;
    this.areas = others.filter(f => Shapes.role(f) === 'outline' && Shapes.rings(f.geo).length);
    this.blk = Shapes.blocks(fs);
    const groups = {};
    for (const f of fs) (groups[this.groupOf(f, gk)] ||= []).push(f);
    const gNames = Object.keys(groups).sort((a, b) => a === NONE ? 1 : b === NONE ? -1 : a.localeCompare(b, 'he', {numeric: true}));
    const gColor = Object.fromEntries(gNames.map((g, i) => [g, PALETTE[i % PALETTE.length]]));
    // keys found in KML props
    const propKeys = [...new Set(fs.flatMap(f => Object.keys(f.props || {})))].filter(k => !/^(styleUrl|styleHash|styleMapHash|stroke|fill|visibility|description)/.test(k));

    this.fg.clearLayers(); this.plotLyrs = []; this.marks = [];
    for (const f of others.filter(f => Shapes.role(f) === 'outline')) { // big area: line only, taps go through to the plots
      const col = /^#[0-9a-f]{6}$/i.test(f.props?.stroke || '') ? f.props.stroke : '#ffffff', on = this.shot?.has(f.id);
      this.fg.addLayer(L.geoJSON(f.geo, {interactive: false, style: !this.shot ? {color: col, weight: 2.5, opacity: .95, fill: false}
        : on ? {color: '#facc15', weight: 6, opacity: 1, fillColor: '#facc15', fillOpacity: .22} : {color: col, weight: 4, opacity: 1, dashArray: '10 7', fillColor: col, fillOpacity: .1}}));
    }
    for (const f of fs) {
      const g = this.groupOf(f, gk); if (this.hidden.has(g)) continue;
      const col = cb === 'status' ? STATUS_COLOR[f.status] : gColor[g];
      const lyr = L.geoJSON(f.geo, {style: {color: col, weight: 2, fillColor: col, fillOpacity: f.status === 'בוצע' ? .55 : .3},
        pointToLayer: (_, ll) => L.circleMarker(ll, {radius: 7, color: col, fillOpacity: .8})});
      const bn = (this.blk.get(f.id) || []).length;
      lyr.bindTooltip(`${esc(f.name)} · ${fmtN(f.area)} ד׳${bn > 1 ? ` · גוש של ${bn} חלקות` : ''}`, {sticky: true, direction: 'top'});
      lyr.on('click', e => this.tap(f, e.latlng)); this.plotLyrs.push(lyr);
      lyr.on('contextmenu', e => { L.DomEvent.preventDefault(e.originalEvent || e); this.popup(f, e.latlng, true); });
      this.fg.addLayer(lyr);
      if (f.status === 'בוצע') {
        const c = L.geoJSON(f.geo).getBounds().getCenter();
        const mk = L.marker(c, {icon: L.divIcon({className: 'chk-ico', html: '✓', iconSize: [34, 34]}), keyboard: false});
        mk.on('click', e => this.tap(f, e.latlng)); this.fg.addLayer(mk);
      }
    }
    for (const f of others.filter(f => Shapes.role(f) === 'zone')) this.fg.addLayer(L.geoJSON(f.geo, {interactive: false, style: ZONE}));
    for (const f of others.filter(f => Shapes.role(f) === 'mark')) { // pins from the file (gates, area notes) with their text beside them
      const c = f.geo.type === 'Point' ? f.geo.coordinates : f.geo.coordinates[0];
      this.marks.push({ll: L.latLng(c[1], c[0]), html: esc(f.name).replace(/ \| /g, '<br>'), short: esc(f.name.split(/:|-\s| \| /)[0].trim().slice(0, 28))});
      this.fg.addLayer(L.geoJSON(f.geo, {pointToLayer: (_, ll) => L.circleMarker(ll, {radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1})}).bindPopup(`<div class="pop" data-raw style="white-space:pre-wrap">${esc(f.name).replace(/ \| /g, '\n')}</div>`, {maxWidth: 280})); }
    this.placeLabels();
    this.airFg.clearLayers();
    for (const a of DB.list('airspace').filter(a => a.geo && ((a.to || a.from) >= today() && a.from <= nextDay(today()) || a.id === UI.mapAir)))
      this.airFg.addLayer(L.geoJSON(a.geo, {style: AIR_STYLE}).bindTooltip(`⚠ ${esc(a.title)} · ${fmtD(a.from)} · ${esc(airTxt(a))}`, {sticky: true}));
    const fk = day ? 'day' : Lr?.id;
    if (fk && this.fitted !== fk && (day ? dayB : this.fg.getLayers().length)) { m.fitBounds(day ? dayB : this.fg.getBounds(), {padding: [24, 24], maxZoom: 17}); this.fitted = fk; }
    if (UI.mapFocus?.length) { const b = L.geoJSON({type: 'GeometryCollection', geometries: UI.mapFocus}).getBounds(); UI.mapFocus = null; if (b.isValid()) { m.fitBounds(b, {padding: [30, 30], maxZoom: 17}); this.fitted = fk; } }
    this.shotBar();

    $('#legend').innerHTML = (cb === 'status' ? Object.entries(STATUS_COLOR).map(([k, c]) => `<span><i class="sw" style="background:${c}"></i>${k}</span>`).join('') : 'צבע לפי קבוצה') + (this.airFg.getLayers().length ? '<span><i class="sw air"></i>סגירה אווירית</span>' : '');

    const layers = DB.list('layers').sort((a, b) => b.created_at.localeCompare(a.created_at));
    const tot = fs.reduce((s, f) => s + f.area, 0), done = fs.filter(f => f.status === 'בוצע').reduce((s, f) => s + f.area, 0);
    const side = $('#side');
    side.dataset.snap = UI.snap || (Lr || day ? 'peek' : 'half');
    const pctW = tot ? Math.round(done / tot * 100) : 0;
    if (day) {
      side.innerHTML = `<button class="handle" data-tg aria-label="הגדלה או הקטנה של הלוח"><i></i></button><div class="in">
        <div class="row" style="margin-bottom:8px"><div class="sp"><b>מפת היום · ${esc(fmtD(today()))}</b><div class="muted">${fs.length ? `${fmtN(done, 0)} / ${fmtN(tot, 0)} דונם · ${fs.filter(f => f.status === 'בוצע').length}/${fs.length} חלקות` : 'אין שטחים משובצים להיום'}</div></div>
          <button class="btn sm" data-week>${ic('map')}מפה שבועית</button></div>
        ${fs.length ? `<div class="bar" style="margin-bottom:14px"><i style="width:${pctW}%"></i></div>
          <div class="row"><button class="btn sm" data-shot>📷 צילום ושיתוף</button></div>
          <div class="muted" style="margin-top:10px">${fs.map(f => esc(f.name) + (f.status !== 'ממתין' ? ` (${esc(f.status)})` : '')).join(' · ')}</div>`
          : '<div class="muted">משבצים שטחים ליום בטופס יום הריסוס</div>'}</div>`;
    } else
    side.innerHTML = `<button class="handle" data-tg aria-label="הגדלה או הקטנה של הלוח"><i></i></button><div class="in">
      <div class="row" style="margin-bottom:8px"><div class="sp"><b>${Lr ? esc(Lr.name) : 'אין מפה שבועית'}</b>${Lr ? `<div class="muted">${fmtN(done, 0)} / ${fmtN(tot, 0)} דונם · ${pctW}% · ${fs.filter(f => f.status === 'בוצע').length}/${fs.length} חלקות</div>` : ''}</div></div>
      ${Lr ? `<div class="bar" style="margin-bottom:14px"><i style="width:${pctW}%"></i></div>` : ''}
      <div class="row" style="margin-bottom:10px">
        <label class="btn ${Lr ? '' : 'pri'} sm" style="cursor:pointer">${ic('plus')}העלאת KML<input type="file" id="kmlIn" accept=".kml,.kmz" multiple hidden></label>
        ${layers.length ? `<select id="layerSel" style="flex:1;width:auto">${layers.map(l => `<option value="${esc(l.id)}" ${Lr && l.id === Lr.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>` : ''}
      </div>
      ${Lr ? `
      <div class="two" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">
        <label class="muted">קיבוץ לפי<select id="gkSel">
          ${[['auto','תיקייה בקובץ'],['manual','קבוצה ידנית'],['grower','מגדל'],['day','יום עבודה'],['status','סטטוס'], ...propKeys.filter(k => k !== 'תיקייה').map(k => [k, 'שדה: ' + k])].map(([k, l]) => `<option value="${esc(k)}" ${k === gk ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select></label>
        <label class="muted">חיבור חלקות לגוש<select id="joinSel">${[0, 3, 5, 8, 12, 16, 25].map(v => `<option value="${v}" ${v === Shapes.gap() ? 'selected' : ''}>${v ? 'עד ' + v + ' מטר' : 'בלי גושים'}</option>`).join('')}</select></label>
        <label class="muted">צבע לפי<select id="cbSel"><option value="status" ${cb === 'status' ? 'selected' : ''}>סטטוס</option><option value="group" ${cb === 'group' ? 'selected' : ''}>קבוצה</option></select></label>
      </div>
      <div class="row" style="margin-bottom:8px"><button class="btn sm" data-all="1">הצג הכל</button><button class="btn sm" data-all="0">הסתר הכל</button><span class="sp"></span><button class="btn sm" data-exp="__all">ייצוא הכל</button></div>
      ${gNames.map(g => { const gf = groups[g], a = gf.reduce((s, f) => s + f.area, 0), dn = gf.filter(f => f.status === 'בוצע').reduce((s, f) => s + f.area, 0); return `
        <div class="grp"><div class="row">
          <input type="checkbox" data-g="${esc(g)}" ${this.hidden.has(g) ? '' : 'checked'} aria-label="הצגה">
          ${cb === 'group' ? `<i class="sw" style="background:${gColor[g]}"></i>` : ''}
          <b class="sp">${esc(g)}</b><button class="btn sm" data-zoom="${esc(g)}">התמקד</button>
        </div>
        <div class="muted">${gf.length} חלקות · <b>${fmtN(a)}</b> דונם · בוצע ${fmtN(dn)}</div>
        <div class="row" style="margin-top:6px"><button class="btn sm" data-exp="${esc(g)}">הורדת KML</button><button class="btn sm" data-csv="${esc(g)}">טבלה</button><button class="btn sm" data-bulk="${esc(g)}">סמן כבוצע</button></div></div>`; }).join('')}
      ${others.length ? `<details class="grp"><summary class="muted">לא נספרים כחלקות: ${others.filter(f => Shapes.role(f) === 'zone').length} עיגולים צהובים · ${others.filter(f => Shapes.role(f) === 'outline').length} קווי מתאר · ${others.filter(f => Shapes.role(f) === 'mark').length} נקודות מידע</summary>
        ${others.map(f => `<div class="row" style="margin-top:6px"><i class="sw" style="background:${{zone: ZONE.color, mark: '#2563eb'}[Shapes.role(f)] || 'transparent'};border:2px solid ${{zone: ZONE.color, mark: '#fff'}[Shapes.role(f)] || '#999'}"></i><span class="sp" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.name)}</span>${Shapes.role(f) === 'mark' ? '' : `<button class="btn sm" data-plot="${esc(f.id)}">זו חלקה</button>`}</div>`).join('')}</details>` : ''}
      <div class="row" style="margin-top:12px"><span class="sp"></span><button class="btn sm danger" data-dellayer>מחיקת מפה זו</button></div>
      ` : `<div class="empty">${ic('map')}<b>העלו את קובץ ה-KML של השבוע</b><span>כל חלקה תהפוך לשטח עם חישוב דונם, סטטוס וקבוצה</span></div>`}</div>`;

    side.onchange = async e => {
      const t = e.target;
      if (t.id === 'kmlIn') return this.upload([...t.files]);
      if (t.id === 'layerSel') { localStorage.setItem('agri.layer', t.value); this.hidden.clear(); this.refresh(); }
      if (t.id === 'gkSel') { localStorage.setItem('agri.gk', t.value); this.hidden.clear(); this.refresh(); }
      if (t.id === 'joinSel') { DB.put('config', {...(DB.get('config', 'map') || {id: 'map'}), join: +t.value}, true); toast('נשמר לכל הצוות'); this.refresh(); }
      if (t.id === 'cbSel') { localStorage.setItem('agri.cb', t.value); this.refresh(); }
      if (t.dataset.g != null) { t.checked ? this.hidden.delete(t.dataset.g) : this.hidden.add(t.dataset.g); this.refresh(); }
    };
    side.onclick = e => {
      const t = e.target.closest('button'); if (!t) return; const d = t.dataset;
      if ('week' in d) { UI.mapDay = false; this.shot = null; this.fitted = null; this.refresh(); return; }
      if ('shot' in d) return this.shotStart();
      if ('tg' in d) { UI.snap = side.dataset.snap = {peek: 'half', half: 'full', full: 'peek'}[side.dataset.snap] || 'half'; }
      if (d.all) { gNames.forEach(g => +d.all ? this.hidden.delete(g) : this.hidden.add(g)); this.refresh(); }
      if (d.zoom) { this.hidden.delete(d.zoom); this.refresh(); const b = L.geoJSON({type: 'FeatureCollection', features: groups[d.zoom].map(f => ({type: 'Feature', geometry: f.geo}))}).getBounds(); if (b.isValid()) m.fitBounds(b, {padding: [30, 30]}); }
      if (d.exp) { const list = d.exp === '__all' ? fs : groups[d.exp]; const nm = d.exp === '__all' ? Lr.name : `${Lr.name} - ${d.exp}`; download(nm.replace(/[\\/:*?"<>|]/g, '_') + '.kml', toKml(nm, list), 'application/vnd.google-earth.kml+xml'); }
      if (d.csv) { const list = groups[d.csv]; const rows = [['חלקה','דונם','סטטוס','קבוצה','מגדל','יום','הערות'].map(I18N.t), ...list.map(f => [f.name, fmtN(f.area, 2), I18N.t(f.status), d.csv, f.grower, f.day, f.notes]), [I18N.t('סה״כ'), fmtN(list.reduce((s, f) => s + f.area, 0), 2)]];
        download(`${Lr.name} - ${d.csv}.csv`.replace(/[\\/:*?"<>|]/g, '_'), '﻿' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv'); }
      if (d.bulk) confirmBox(`לסמן את כל "${d.bulk}" כבוצע?`, () => { const prev = groups[d.bulk].map(f => ({...f})); DB.putMany('fields', groups[d.bulk].map(f => ({...f, status: 'בוצע', doneAt: f.doneAt || today()}))); vib(); toast(`"${d.bulk}" סומן כבוצע`, () => DB.putMany('fields', prev)); });
      if (d.plot) { const f = DB.get('fields', d.plot); DB.put('fields', {...f, role: 'חלקה'}); toast(`"${f.name}" נספר עכשיו כחלקה`, () => DB.put('fields', f)); }
      if ('dellayer' in d) confirmBox(`למחוק את "${Lr.name}" וכל החלקות שבה?`, () => { const fs = allFs; fs.forEach(f => { f.deleted = true; }); DB.putMany('fields', fs); DB.del('layers', Lr.id); localStorage.removeItem('agri.layer'); });
    };
    setTimeout(() => m.invalidateSize(), 0);
  },

  // photo of chosen areas for WhatsApp: mark the areas on the map, pick one or more, then share an image
  shotStart() {
    if (!this.cur?.fs.length && !this.areas?.length) return toast('אין שטחים במפה לצילום');
    if (!this.areas.length) return this.shotGo(); // no areas in the file: photo of what is on this map
    this.shot = new Set(this.areas.length === 1 ? [this.areas[0].id] : []); $('#shotBtn')?.classList.add('on'); this.refresh();
    if (this.areas.length > 1) toast('לחצו על האזורים לצילום');
  },
  shotEnd() { this.shot = null; $('#shotBtn')?.classList.remove('on'); this.refresh(); },
  shotPick(ll) {
    const pt = [ll.lng, ll.lat], hit = this.areas.filter(a => Shapes.rings(a.geo).some(r => Shapes.inside(pt, r))).sort((a, b) => a.area - b.area)[0];
    if (!hit) return toast('לחצו בתוך אחד האזורים');
    this.shot.has(hit.id) ? this.shot.delete(hit.id) : this.shot.add(hit.id); vib(); this.refresh();
  },
  shotBar() {
    $('#shotBar')?.remove(); if (!this.shot) return;
    const n = this.shot.size, wrap = UI.map.getContainer();
    wrap.insertAdjacentHTML('beforeend', `<div id="shotBar" class="shotbar"><div class="sp"><b>צילום אזורים</b><div class="muted">${n ? 'נבחרו ' + this.areas.filter(a => this.shot.has(a.id)).map(a => esc(areaName(a))).join(', ') : 'לחצו על אזור במפה. אפשר כמה'}</div></div>
      ${this.areas.length > 1 ? '<button class="btn sm" data-sall>הכל</button>' : ''}<button class="btn sm pri" data-sgo ${n ? '' : 'disabled'}>📷 שיתוף</button><button class="btn sm" data-sx aria-label="ביטול">✕</button></div>`);
    const bar = $('#shotBar'); L.DomEvent.disableClickPropagation(bar);
    bar.onclick = e => { const t = e.target.closest('button'); if (!t) return;
      if ('sx' in t.dataset) this.shotEnd(); else if ('sall' in t.dataset) { this.shot = new Set(this.areas.map(a => a.id)); this.refresh(); } else if ('sgo' in t.dataset) this.shotGo(); };
  },
  async shotGo() {
    const sel = this.areas.filter(a => this.shot?.has(a.id)), {fs, others, day} = this.cur;
    toast('מכין תמונה…');
    try {
      const blob = await shotImage({areas: sel, plots: fs, zones: others.filter(f => Shapes.role(f) === 'zone'), lines: others.filter(f => Shapes.role(f) === 'outline'), marks: others.filter(f => Shapes.role(f) === 'mark'), day});
      const names = sel.map(areaName), title = (names.length ? 'אזור ' + names.join(', ') : day ? 'מפת היום' : 'מפה') + ' · ' + fmtD(today());
      const file = new File([blob], title.replace(/[\\/:*?"<>|]/g, '_') + '.png', {type: 'image/png'});
      if (navigator.canShare?.({files: [file]})) await navigator.share({files: [file], title, text: title}).catch(() => {});
      else download(file.name, blob, 'image/png');
      if (this.shot) this.shotEnd();
    } catch (e) { console.error(e); toast('הצילום נכשל: ' + e.message); }
  },
  // text of each info pin, placed next to it where it covers the fewest plots, with a line back to the pin
  measure(html, cls) {
    const c = this.msz ||= {}, key = cls + '|' + html; if (c[key]) return c[key];
    const d = document.createElement('div'); d.className = 'mlabel ' + cls; d.style.cssText = 'position:absolute;visibility:hidden;width:max-content'; d.innerHTML = html;
    document.body.append(d); const r = {w: Math.ceil(d.offsetWidth) + 1, h: Math.ceil(d.offsetHeight) + 1}; d.remove(); return c[key] = r;
  },
  placeLabels() {
    const m = UI.map; if (!m || !this.lbl) return; this.lbl.clearLayers();
    // size follows the zoom: far out only the pins, then a short name, close in the full text
    const z = m.getZoom(); if (localStorage.getItem('agri.lbl') === '0' || !this.marks?.length || z < 13) return;
    const cls = z >= 16 ? '' : z >= 15 ? 'sm' : 'xs', txt = k => cls === 'xs' ? k.short : k.html;
    const sz = m.getSize(), M = 400;
    const pbox = l => { const b = l.getBounds(), ps = [b.getNorthWest(), b.getNorthEast(), b.getSouthEast(), b.getSouthWest()].map(x => m.latLngToContainerPoint(x));
      return [Math.min(...ps.map(p => p.x)), Math.min(...ps.map(p => p.y)), Math.max(...ps.map(p => p.x)), Math.max(...ps.map(p => p.y))]; };
    const obst = this.plotLyrs.map(pbox).filter(b => b[2] > -M && b[0] < sz.x + M && b[3] > -M && b[1] < sz.y + M);
    const mr = m.getContainer().getBoundingClientRect(); // map buttons and legend: keep labels clear of them
    const ui = [...m.getContainer().querySelectorAll('.leaflet-control')].map(e => e.getBoundingClientRect()).filter(r => r.width).map(r => [r.left - mr.left, r.top - mr.top, r.right - mr.left, r.bottom - mr.top]);
    const ov = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const placed = this.marks.map(k => { const p = m.latLngToContainerPoint(k.ll); return [p.x - 10, p.y - 10, p.x + 10, p.y + 10]; });
    for (const k of this.marks) {
      const p = m.latLngToContainerPoint(k.ll); if (p.x < -M || p.y < -M || p.x > sz.x + M || p.y > sz.y + M) continue;
      const {w, h} = this.measure(txt(k), cls); let best;
      for (const r of cls === 'xs' ? [8, 20, 40, 70] : [14, 40, 80, 130, 200, 290]) for (let a = 0; a < 16; a++) {
        const t = a * Math.PI / 8, cx = p.x + Math.cos(t) * (r + w / 2), cy = p.y + Math.sin(t) * (r + h / 2), box = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
        const out = w * h - ov(box, [4, 4, sz.x - 4, sz.y - 4]);
        const sc = obst.reduce((s, b) => s + ov(box, b), 0) + placed.reduce((s, b) => s + 4 * ov(box, b), 0) + ui.reduce((s, b) => s + 3 * ov(box, b), 0) + out * 6 + r * 3;
        if (!best || sc < best.sc) best = {sc, box, cx, cy};
      }
      placed.push(best.box);
      const ll = m.containerPointToLatLng([best.cx, best.cy]);
      this.lbl.addLayer(L.polyline([k.ll, ll], {color: '#fff', weight: 1.5, opacity: .9, interactive: false}));
      this.lbl.addLayer(L.marker(ll, {icon: L.divIcon({className: 'mlabel ' + cls, html: `<div data-raw dir="auto">${txt(k)}</div>`, iconSize: [w, h]}), interactive: false, keyboard: false}));
    }
  },
  // plots that touch each other are one block: a tap acts on the whole block, a long press on one plot
  block(f) { return (this.blk?.get(f.id) || [f.id]).map(id => DB.get('fields', id)).filter(Boolean); },
  tap(f, ll) {
    if (this.shot) return this.shotPick(ll);
    if (!this.quick) return this.popup(f, ll);
    const b = this.block(f), todo = b.filter(x => x.status !== 'בוצע'), nm = b.length > 1 ? `גוש של ${b.length} חלקות` : `"${f.name}"`;
    if (todo.length) { const prev = todo.map(x => ({...x})); DB.putMany('fields', todo.map(x => ({...x, status: 'בוצע', doneAt: today()}))); vib(); toast('✓ ' + (b.length > 1 ? nm : f.name) + ' סומן כבוצע', () => DB.putMany('fields', prev)); }
    else confirmBox(`${nm} כבר רוסס${f.doneAt ? ' ב-' + fmtD(f.doneAt) : ''}. לבטל את הסימון?`, () => DB.putMany('fields', b.map(x => ({...x, status: 'ממתין', doneAt: ''}))));
  },
  popup(f, ll, single) {
    const div = document.createElement('div'); div.className = 'pop';
    const all = this.block(f), b = single ? [f] : all, many = b.length > 1;
    const area = b.reduce((a, x) => a + x.area, 0), st = [...new Set(b.map(x => x.status))], s1 = st.length === 1 ? st[0] : 'מעורב';
    const hl = L.featureGroup(b.map(x => L.geoJSON(x.geo, {interactive: false, style: {color: '#fff', weight: 4, fill: false}}))).addTo(UI.map);
    div.innerHTML = `${s1 === 'בוצע' ? `<div class="donebar">✓ רוסס${f.doneAt ? ' ב-' + fmtD(f.doneAt) : ''}. אין צורך לחזור</div>` : ''}
      <b style="font-size:17px">${many ? `גוש של ${b.length} חלקות` : esc(f.name)}</b><div>${fmtN(area, 2)} דונם · ${s1 === 'מעורב' ? chip('מעורב', '') : chip(s1, FIELD_CLS[s1])}</div>
      ${many ? `<div class="muted">${b.map(x => esc(x.name) + (x.status !== 'ממתין' ? ` (${esc(x.status)})` : '')).join(' · ')}</div>` : `<div class="muted">קבוצה: ${esc(this.groupOf(f, this.groupKey()))}${f.grower ? ' · מגדל: ' + esc(f.grower) : ''}${f.day ? ' · יום: ' + fmtD(f.day) : ''}</div>${f.notes ? `<div class="muted">${esc(f.notes)}</div>` : ''}`}
      <div class="row">${['בוצע','חלקי','נדחה','ממתין'].map(s => `<button class="btn sm" data-s="${s}" style="border-color:${STATUS_COLOR[s]}">${s}</button>`).join('')}</div>
      <div class="row">${many ? '<button class="btn sm" data-one>רק החלקה הזו</button>' : '<button class="btn sm" data-edit>עריכה</button>'}<button class="btn sm" data-nav>ניווט (Waze)</button>
        ${!many && (all.length > 1 || f.solo) ? `<button class="btn sm" data-solo>${f.solo ? 'החזרה לגוש' : 'הוצאה מהגוש'}</button>` : ''}</div>`;
    div.onclick = e => {
      const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.s) {
        const v = t.dataset.s, prev = b.map(x => ({...x}));
        const apply = () => { UI.map.closePopup(); DB.putMany('fields', b.map(x => ({...x, status: v, doneAt: v === 'בוצע' ? (x.doneAt || today()) : ''}))); vib(); toast((many ? `גוש של ${b.length} חלקות` : f.name) + ': ' + v, () => DB.putMany('fields', prev)); };
        if (b.some(x => x.status === 'בוצע') && v !== 'בוצע') { UI.map.closePopup(); confirmBox(`${many ? 'חלק מהגוש' : `"${f.name}"`} סומן כבר כמרוסס. לשנות ל"${v}"?`, apply); } else apply();
      }
      if ('one' in t.dataset) { UI.map.closePopup(); this.popup(f, ll, true); }
      if ('solo' in t.dataset) { UI.map.closePopup(); DB.put('fields', {...f, solo: !f.solo}); toast(f.solo ? 'החלקה חזרה לגוש' : 'החלקה הוצאה מהגוש'); }
      if ('edit' in t.dataset) { UI.map.closePopup(); openForm('fields', {...f}); }
      if ('nav' in t.dataset) { const c = L.geoJSON(f.geo).getBounds().getCenter(); window.open(`https://waze.com/ul?ll=${c.lat},${c.lng}&navigate=yes`, '_blank'); }
    };
    L.popup({maxWidth: 300}).setLatLng(ll).setContent(div).openOn(UI.map).once('remove', () => hl.remove());
  },

  async upload(files) {
    for (const file of files) {
      try {
        const {gj, docName} = await readKml(file);
        const feats = gj.features.filter(f => f.geometry);
        if (!feats.length) { toast('לא נמצאו שטחים בקובץ'); continue; }
        const ws = weekStart();
        const layer = DB.put('layers', {name: (docName || file.name.replace(/\.(kml|kmz)$/i, '')) + ` · מ-${fmtD(ymd(ws))}`, file: file.name, week: ymd(ws)}, true);
        DB.putMany('fields', feats.map((f, i) => {
          const props = {...f.properties}; delete props.styleUrl; delete props.styleHash; delete props.styleMapHash;
          for (const k in props) if (typeof props[k] === 'object') delete props[k];
          return {layer: layer.id, name: props.name || `חלקה ${i + 1}`, props, geo: f.geometry, area: geomArea(f.geometry) / 1000, status: 'ממתין', group: '', grower: '', day: '', notes: ''};
        }));
        localStorage.setItem('agri.layer', layer.id); this.hidden.clear(); this.fitted = null;
        const mine = DB.list('fields').filter(f => f.layer === layer.id), nz = mine.filter(f => Shapes.role(f) === 'zone').length, no = mine.filter(f => Shapes.role(f) === 'outline').length;
        toast(`נטענו ${mine.filter(isPlot).length} חלקות${nz ? ` · ${nz} עיגולים צהובים` : ''}${no ? ` · ${no} קווי מתאר` : ''}`);
        this.refresh();
      } catch (e) { console.error(e); toast('שגיאה בקריאת ' + file.name + ': ' + e.message); }
    }
  }
};
VIEWS.map = v => MapV.build(v);

DB.load();

/* ================= spray days (יום ריסוס) ================= */
SCHEMAS.materials = { one: 'חומר', title: 'חומרים ומלאי',
  fields: [
    {k:'name', l:'שם החומר', t:'text', req:1},
    {k:'unit', l:'יחידה', t:'select', o:['ליטר','סמ״ק','ק״ג','גרם','יחידות'], d:'ליטר'},
    {k:'stock', l:'כמות במלאי (בספירה האחרונה)', t:'number'},
    {k:'stockDate', l:'תאריך הספירה', t:'date', d: today},
    {k:'dose', l:'מינון מומלץ ליחידה לדונם', t:'number'},
    {k:'minStock', l:'התראה כשהמלאי יורד מתחת ל-', t:'number'},
    {k:'notes', l:'הערות', t:'textarea'}
  ] };
const SPRAY_STATUS = ['מתוכנן','בוצע','בוטל'];
const EQ_PICK = [['drones','רחפנים','רחפן'],['remotes','שלטים','שלט/בקר'],['tablets','טאבלטים','טאבלט'],['vehicles','רכב','רכב']];
const used = (mat, fromDate) => DB.list('sprays').filter(s => s.status !== 'בוטל' && (!fromDate || s.date >= fromDate))
  .reduce((a, s) => a + (s.mats || []).filter(x => x.m === mat).reduce((b, x) => b + (+x.q || 0), 0), 0)
  - DB.list('closes').filter(c => !fromDate || c.date >= fromDate).reduce((a, c) => a + (c.left || []).filter(x => x.m === mat).reduce((b, x) => b + (+x.q || 0), 0), 0);
const remaining = m => m.stock === '' || m.stock == null ? null : +m.stock - used(m.name, m.stockDate);
const sprayFields = s => (s.fieldIds || []).map(id => DB.get('fields', id)).filter(f => f && !f.deleted);
const sprayDunam = s => s.dunam !== '' && s.dunam != null ? +s.dunam : sprayFields(s).reduce((a, f) => a + f.area, 0);
const sprayTitle = s => 'ריסוס' + (s.grower ? ' ' + s.grower : '') + (sprayDunam(s) ? ` · ${fmtN(sprayDunam(s), 0)} ד׳` : '');

const WIND_DIR = d => d == null ? '' : ['צפון','צפון-מזרח','מזרח','דרום-מזרח','דרום','דרום-מערב','מערב','צפון-מערב'][Math.round(d / 45) % 8];
async function fetchWeather(lat, lng) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m,weather_code&timezone=auto`;
  const c = (await (await fetch(u)).json()).current;
  const code = c.weather_code, cond = code === 0 ? 'בהיר' : code <= 3 ? 'מעונן חלקית' : code <= 48 ? 'ערפל' : code <= 67 ? 'גשם' : code <= 82 ? 'ממטרים' : 'סוער';
  return {temp: c.temperature_2m, hum: c.relative_humidity_2m, wind: c.wind_speed_10m, gust: c.wind_gusts_10m, dir: WIND_DIR(c.wind_direction_10m), cond, at: nowHM()};
}

function openSpray(rec = {}) {
  const isNew = !rec.id;
  const s = {status: 'מתוכנן', date: today(), fieldIds: [], workers: [], drones: [], remotes: [], tablets: [], vehicles: [], mats: [], wx: {}, ...rec};
  s.mats = s.mats.map(x => ({...x})); s.wx = {...s.wx};
  const box = $('#modalBox');
  const lay = MapV.activeLayer();
  let fq = '';
  const pick = (key, opts) => `<div class="row picks" data-pick="${key}">${opts.map(o => { const off = key !== 'workers' && !available(o) && !s[key].includes(o); return `<button type="button" class="tog ${s[key].includes(o) ? 'on' : ''}" data-v="${esc(o)}" ${off ? 'disabled title="בתיקון"' : ''}>${esc(o)}${off ? ' · בתיקון' : ''}</button>`; }).join('')}
      <button type="button" class="tog add" data-new="${key}">+ חדש</button></div>`;
  const eqNames = type => DB.list('equipment').filter(e => e.type === type).map(e => e.name).sort((a, b) => a.localeCompare(b, 'he', {numeric: true}));
  const fieldsBox = () => {
    if (!lay) return '<div class="muted">אין מפה שבועית. אפשר לכתוב שטחים בהערות ולמלא דונם ידנית.</div>';
    const gk = MapV.groupKey(), groups = {};
    const all = DB.list('fields').filter(f => (f.layer === lay.id && isPlot(f)) || s.fieldIds.includes(f.id));
    for (const f of all) if (!fq || (f.name + MapV.groupOf(f, gk)).includes(fq)) (groups[MapV.groupOf(f, gk)] ||= []).push(f);
    return `<input type="search" placeholder="חיפוש חלקה / קבוצה" data-fq value="${esc(fq)}" style="margin-bottom:6px">
      <div class="fbox">${Object.keys(groups).sort((a, b) => a.localeCompare(b, 'he', {numeric: true})).map(g => { const gf = groups[g], allOn = gf.every(f => s.fieldIds.includes(f.id)); return `
        <div class="fg"><label class="chk"><input type="checkbox" data-grp="${esc(g)}" ${allOn ? 'checked' : ''}><b>${esc(g)}</b><span class="muted">${fmtN(gf.reduce((a, f) => a + f.area, 0), 0)} ד׳</span></label>
        ${gf.map(f => `<label class="chk sub"><input type="checkbox" data-fid="${esc(f.id)}" ${s.fieldIds.includes(f.id) ? 'checked' : ''}>${esc(f.name)}<span class="muted">${fmtN(f.area)} ד׳ ${f.status !== 'ממתין' ? '· ' + esc(f.status) : ''}</span></label>`).join('')}</div>`; }).join('') || '<div class="muted">לא נמצא</div>'}</div>`;
  };
  const autoDun = () => sprayFields({...s, dunam: ''}).reduce((a, f) => a + f.area, 0);
  const matRows = () => {
    const mats = DB.list('materials').sort((a, b) => a.name.localeCompare(b.name, 'he'));
    const dun = s.dunam !== '' && s.dunam != null ? +s.dunam : autoDun();
    return s.mats.map((x, i) => { const m = mats.find(m => m.name === x.m); const rem = m && remaining(m);
      return `<div class="mrow"><select data-mi="${i}" data-mk="m"><option value="">— חומר —</option>${mats.map(m => `<option ${m.name === x.m ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
        <input type="number" step="any" inputmode="decimal" placeholder="כמות ליום" data-mi="${i}" data-mk="q" value="${esc(x.q ?? '')}">
        <span class="muted">${esc(m?.unit || '')}${dun && x.q ? ` · ${fmtN(x.q / dun, 2)}/ד׳` : ''}${rem != null ? ` · במלאי ${fmtN(rem)}` : ''}</span>
        <button type="button" class="btn sm danger" data-mdel="${i}" aria-label="הסרה">✕</button></div>`; }).join('') +
      `<div class="row"><button type="button" class="btn sm" data-madd>+ שורת חומר</button><button type="button" class="btn sm" data-mnew>+ חומר חדש לרשימה</button></div>`;
  };
  const w = s.wx;
  const draw = () => {
    const dn = s.dunam !== '' && s.dunam != null ? +s.dunam : autoDun();
    const st = [['fs-f', 'שטחים', s.fieldIds.length || s.areasNote || dn], ['fs-c', 'צוות', s.workers.length], ['fs-e', 'רחפנים', s.drones.length], ['fs-m', 'חומרים', s.mats.some(x => x.m && x.q)], ['fs-w', 'מזג אוויר', w.wind !== '' && w.wind != null]];
    box.innerHTML = `<h2>${isNew ? 'יום ריסוס חדש' : 'יום ריסוס · ' + esc(fmtRel(s.date))}</h2>
      <div class="steps">${st.map(([id, l, ok]) => `<button type="button" class="${ok ? 'ok' : ''}" data-go="${id}">${ok ? ic('check') : ''}${l}</button>`).join('')}</div>
      <div class="two"><label>תאריך *<input type="date" name="date" value="${esc(s.date)}"></label><label>שעת התחלה<input type="time" name="time" value="${esc(s.time || '')}"></label></div>
      <div class="lbl">סטטוס<div class="seg">${SPRAY_STATUS.map(o => `<label><input type="radio" name="status" value="${o}" ${o === s.status ? 'checked' : ''}><span>${o}</span></label>`).join('')}</div></div>
      <label>מגדל / לקוח<input name="grower" value="${esc(s.grower || '')}"></label>
      <fieldset id="fs-f"><legend>שטחים</legend>${(() => { const dn = sprayFields(s).filter(f => f.status === 'בוצע' && (isNew || f.doneAt !== s.date)); return dn.length ? `<div class="donebar warn">שימו לב: ${dn.length} מהחלקות שנבחרו כבר רוססו (${dn.map(f => esc(f.name) + ' ' + fmtD(f.doneAt)).join(', ')})</div>` : ''; })()}${fieldsBox()}
        <label style="margin-top:8px">סה״כ דונם <span class="muted">(מחושב: ${fmtN(autoDun())}; אפשר לשנות)</span><input type="number" step="any" inputmode="decimal" name="dunam" value="${esc(s.dunam ?? '')}" placeholder="${fmtN(autoDun(), 1)}"></label>
        <label>שטחים נוספים / הערה<input name="areasNote" value="${esc(s.areasNote || '')}"></label></fieldset>
      <fieldset id="fs-c"><legend>צוות</legend><div class="lbl">מרססים</div>${pick('workers', workerOpts().sort((a, b) => a.localeCompare(b, 'he')))}</fieldset>
      <fieldset id="fs-e"><legend>ציוד</legend>${EQ_PICK.map(([k, l, type]) => `<div class="lbl">${l}</div>${pick(k, eqNames(type))}`).join('')}</fieldset>
      <fieldset id="fs-m"><legend>חומרים (כמות מוקצית ליום)</legend>${matRows()}
        <label style="margin-top:8px">נפח תרסיס (ליטר לדונם)<input type="number" step="any" inputmode="decimal" name="vol" value="${esc(s.vol ?? '')}"></label></fieldset>
      <fieldset id="fs-w"><legend>מזג אוויר</legend>
        <div class="row" style="margin-bottom:8px"><button type="button" class="btn sm acc" data-wx>משיכת מזג אוויר עכשיו</button><span class="muted">${w.at ? 'נמשך ב-' + esc(w.at) : ''}</span></div>
        <div class="two"><label>רוח (קמ״ש)<input type="number" step="any" name="wx.wind" value="${esc(w.wind ?? '')}"></label><label>משבים (קמ״ש)<input type="number" step="any" name="wx.gust" value="${esc(w.gust ?? '')}"></label></div>
        <div class="two"><label>כיוון רוח<input name="wx.dir" value="${esc(w.dir ?? '')}"></label><label>טמפ׳ (°C)<input type="number" step="any" name="wx.temp" value="${esc(w.temp ?? '')}"></label></div>
        <div class="two"><label>לחות (%)<input type="number" step="any" name="wx.hum" value="${esc(w.hum ?? '')}"></label><label>מצב<input name="wx.cond" value="${esc(w.cond ?? '')}" list="condList"></label></div>
        <datalist id="condList"><option value="בהיר"><option value="מעונן חלקית"><option value="מעונן"><option value="ערפל"><option value="גשם"></datalist>
        ${+w.wind > 15 || +w.gust > 25 ? '<div class="chip s-bad">רוח חזקה: שקלו לדחות</div>' : ''}</fieldset>
      <label>הערות<textarea name="notes">${esc(s.notes || '')}</textarea></label>
      <label class="chk"><input type="checkbox" name="markDone" ${s.status === 'בוצע' ? 'checked' : ''}>לסמן את החלקות שנבחרו כ"בוצע" במפה</label>
      ${isNew ? '' : '<div class="row"><button class="btn" type="button" data-dup>שכפול ליום אחר</button><span class="sp"></span><button class="btn danger" type="button" data-x="del">מחיקת יום הריסוס</button></div>'}
      <div class="row"><button class="btn pri" type="submit">שמירה</button><div class="sumbar sp"><span><b>${fmtN(dn, 0)}</b> ד׳</span><span><b>${s.workers.length}</b> מרססים</span><span><b>${s.drones.length}</b> רחפנים</span></div></div>`;
  };
  const grab = () => { // keep typed values before redraw
    for (const el of box.querySelectorAll('[name]')) {
      if (el.name === 'markDone' || (el.type === 'radio' && !el.checked)) continue;
      const v = el.type === 'number' ? (el.value === '' ? '' : +el.value) : el.value;
      if (el.name.startsWith('wx.')) s.wx[el.name.slice(3)] = v; else s[el.name] = v;
    }
  };
  const redraw = () => { const st = box.scrollTop; grab(); draw(); box.scrollTop = st; };
  draw();
  box.oninput = e => {
    const t = e.target;
    if ('fq' in t.dataset) { fq = t.value; const st = box.scrollTop; grab(); draw(); box.scrollTop = st; const n = $('[data-fq]', box); n.focus(); n.setSelectionRange(fq.length, fq.length); }
    if (t.dataset.mi != null) { s.mats[+t.dataset.mi][t.dataset.mk] = t.dataset.mk === 'q' ? (t.value === '' ? '' : +t.value) : t.value; if (t.tagName === 'SELECT') redraw(); }
  };
  box.onchange = e => {
    const t = e.target;
    if (t.dataset.fid) { const id = t.dataset.fid; s.fieldIds = t.checked ? [...new Set([...s.fieldIds, id])] : s.fieldIds.filter(x => x !== id); redraw(); }
    if (t.dataset.grp != null) { const ids = DB.list('fields').filter(f => ((f.layer === lay?.id && isPlot(f)) || s.fieldIds.includes(f.id)) && MapV.groupOf(f, MapV.groupKey()) === t.dataset.grp).map(f => f.id);
      s.fieldIds = t.checked ? [...new Set([...s.fieldIds, ...ids])] : s.fieldIds.filter(x => !ids.includes(x)); redraw(); }
    if (t.dataset.mi != null && t.dataset.mk === 'q') redraw();
  };
  box.onclick = async e => {
    const t = e.target.closest('button'); if (!t) return; const d = t.dataset;
    if (d.go) { box.querySelector('#' + d.go)?.scrollIntoView({behavior: 'smooth', block: 'start'}); return; }
    if (d.v != null) {
      const k = t.parentElement.dataset.pick, on = !s[k].includes(d.v);
      s[k] = on ? [...s[k], d.v] : s[k].filter(x => x !== d.v);
      const pr = pairOf(d.v), pk = k === 'drones' ? 'remotes' : k === 'remotes' ? 'drones' : null;
      if (pr && pk && available(pr)) s[pk] = on ? [...new Set([...s[pk], pr])] : s[pk].filter(x => x !== pr);
      redraw();
    }
    else if (d.new) {
      const k = d.new, wrap = t.parentElement;
      t.outerHTML = `<input class="inl" placeholder="שם" aria-label="שם חדש"><button type="button" class="tog on" data-newok="${k}">הוסף</button>`;
      $('.inl', wrap).focus();
    }
    else if (d.newok) {
      const k = d.newok, name = $('.inl', t.parentElement).value.trim(); if (!name) return;
      if (k === 'workers') DB.put('workers', {name, role: 'מטיס'}, true);
      else DB.put('equipment', {name, type: EQ_PICK.find(x => x[0] === k)[2], status: 'תקין'}, true);
      s[k] = [...s[k], name]; redraw();
    }
    else if ('madd' in d) { s.mats.push({m: '', q: ''}); redraw(); }
    else if (d.mdel) { s.mats.splice(+d.mdel, 1); redraw(); }
    else if ('mnew' in d) {
      t.outerHTML = `<input class="inl" placeholder="שם החומר"><select class="inl2">${SCHEMAS.materials.fields[1].o.map(o => `<option>${o}</option>`).join('')}</select><button type="button" class="btn sm pri" data-mnewok>הוסף</button>`;
    }
    else if ('mnewok' in d) {
      const name = $('.inl', t.parentElement).value.trim(); if (!name) return;
      DB.put('materials', {name, unit: $('.inl2', t.parentElement).value, stock: '', stockDate: today()}, true);
      s.mats.push({m: name, q: ''}); redraw();
    }
    else if ('wx' in d) {
      t.textContent = 'טוען…';
      try {
        const f = sprayFields(s)[0]; let c = {lat: 32.18, lng: 34.91};
        if (f) c = L.geoJSON(f.geo).getBounds().getCenter();
        grab(); Object.assign(s.wx, await fetchWeather(c.lat.toFixed(3), c.lng.toFixed(3))); redraw(); toast('מזג האוויר עודכן');
      } catch (err) { console.error(err); t.textContent = 'משיכת מזג אוויר עכשיו'; toast('אין חיבור לשירות מזג האוויר'); }
    }
    else if ('dup' in d) { grab(); const c = {...s, id: undefined, created_at: undefined, status: 'מתוכנן', wx: {}, date: today()}; delete c.id; delete c.created_at; closeModal(true); openSpray(c); toast('שוכפל. בחרו תאריך ושמרו'); }
    else if (d.x === 'del') confirmBox('למחוק את יום הריסוס?', () => { DB.del('sprays', s.id); toast('נמחק'); });
  };
  box.onsubmit = e => {
    e.preventDefault(); grab();
    if (!s.date) return toast('חסר תאריך');
    s.status = box.querySelector('[name=status]:checked')?.value || s.status;
    const markDone = box.querySelector('[name=markDone]').checked;
    s.mats = s.mats.filter(x => x.m);
    closeModal(true);
    if (s.fromReq) { const rq = DB.get('requests', s.fromReq); if (rq && ['חדשה','אושרה'].includes(rq.status)) DB.put('requests', {...rq, status: s.status === 'בוצע' ? 'בוצעה' : 'שובצה'}, true); }
    DB.put('sprays', s, true);
    if (markDone) DB.putMany('fields', sprayFields(s).filter(f => f.status !== 'בוצע').map(f => ({...f, status: 'בוצע', doneAt: s.date})));
    else render();
    const low = s.mats.map(x => DB.list('materials').find(m => m.name === x.m)).filter(m => m && m.minStock !== '' && m.minStock != null && remaining(m) != null && remaining(m) < +m.minStock);
    vib(); toast(low.length ? 'נשמר. מלאי נמוך: ' + low.map(m => m.name).join(', ') : 'יום הריסוס נשמר');
  };
  $('#modal').hidden = false;
}

VIEWS.sprays = v => {
  const mode = UI.sMode || 'month';
  const from = mode === 'week' ? ymd(weekStart()) : mode === 'month' ? today().slice(0, 8) + '01' : '0';
  const list = DB.list('sprays').filter(s => s.date >= from).sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')));
  const done = list.filter(s => s.status === 'בוצע');
  const totD = done.reduce((a, s) => a + sprayDunam(s), 0);
  const mt = {}; for (const s of done) for (const x of s.mats || []) mt[x.m] = (mt[x.m] || 0) + (+x.q || 0);
  const unit = n => DB.list('materials').find(m => m.name === n)?.unit || '';
  v.innerHTML = `<div class="head"><h2>יומן ריסוס</h2>
      <div class="filters" style="margin:0">${[['week','השבוע'],['month','החודש'],['all','הכל']].map(([k, l]) => `<button data-m="${k}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="btn" data-csv>ייצוא לאקסל</button><button class="btn pri hide-m" data-add>${ic('plus')}יום ריסוס</button></div>
    <div class="stats" style="margin-bottom:14px"><div class="card stat"><b>${done.length}</b>ימים שבוצעו</div><div class="card stat"><b>${fmtN(totD, 0)}</b>דונם רוססו</div>
      ${Object.entries(mt).map(([n, q]) => `<div class="card stat"><b>${fmtN(q)}</b>${esc(n)} (${esc(unit(n))})</div>`).join('')}</div>
    ${list.length ? `<div class="grid">${list.map(s => `<div class="card click lc" data-id="${esc(s.id)}">
      <div class="top">${chip(s.status, {'מתוכנן':'s-info','בוצע':'s-done','בוטל':'s-bad'}[s.status])}<span class="when">${fmtRel(s.date)} ${esc(s.time || '')}</span></div>
      <h3>${esc(sprayTitle(s))}</h3>
      <div class="muted">${sprayFields(s).length} חלקות${s.areasNote ? ' · ' + esc(s.areasNote) : ''}</div>
      <div class="muted">${[s.workers.join(', '), s.drones.join(', '), s.vehicles.join(', ')].filter(Boolean).map(esc).join(' · ')}</div>
      <div class="muted">${(s.mats || []).map(x => `${esc(x.m)} ${fmtN(+x.q || 0)} ${esc(unit(x.m))}`).join(' · ')}</div>
      ${s.wx?.wind !== '' && s.wx?.wind != null ? `<div class="muted">רוח ${fmtN(s.wx.wind)} קמ״ש ${esc(s.wx.dir || '')}${s.wx.temp !== '' && s.wx.temp != null ? ' · ' + fmtN(s.wx.temp) + '°' : ''}</div>` : ''}
    </div>`).join('')}</div>` : `<div class="empty">${ic('drone')}<b>אין ימי ריסוס בתקופה</b><button class="btn pri" data-add>${ic('plus')}יום ריסוס חדש</button></div>`}`;
  fab('יום ריסוס', () => openSpray());
  v.onclick = e => {
    const t = e.target.closest('[data-m],[data-add],[data-csv],[data-id]'); if (!t) return; const d = t.dataset;
    if (d.m) { UI.sMode = d.m; render(); }
    else if ('add' in d) openSpray();
    else if ('csv' in d) {
      const rows = [['תאריך','שעה','סטטוס','מגדל','חלקות','דונם','מרססים','רחפנים','שלטים','טאבלטים','רכב','חומרים','נפח ל/ד׳','רוח','משבים','כיוון','טמפ׳','לחות','מצב','הערות'].map(I18N.t),
        ...list.map(s => [s.date, s.time, I18N.t(s.status), s.grower, sprayFields(s).map(f => f.name).join('; ') + (s.areasNote ? '; ' + s.areasNote : ''), fmtN(sprayDunam(s), 2), s.workers.join('; '), s.drones.join('; '), s.remotes.join('; '), s.tablets.join('; '), s.vehicles.join('; '),
          (s.mats || []).map(x => `${x.m} ${x.q} ${unit(x.m)}`).join('; '), s.vol, s.wx?.wind, s.wx?.gust, I18N.t(s.wx?.dir), s.wx?.temp, s.wx?.hum, I18N.t(s.wx?.cond), s.notes])];
      download(`${I18N.t('יומן ריסוס').replace(/ /g, '-')}-${today()}.csv`, '﻿' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
    }
    else if (d.id) openSpray(DB.get('sprays', d.id));
  };
};

VIEWS.materials = v => listView(v, 'materials', m => { const r = remaining(m), low = r != null && m.minStock !== '' && m.minStock != null && r < +m.minStock; return `
  <div class="row"><h3 class="sp" style="margin:0">${esc(m.name)}</h3>${low ? chip('מלאי נמוך', 's-bad') : ''}</div>
  <div style="font-size:26px;font-weight:800;margin-top:6px">${r != null ? fmtN(r) : '—'} <span class="muted">${esc(m.unit || '')} במלאי</span></div>
  <div class="muted">${m.stock !== '' && m.stock != null ? `ספירה ${fmtD(m.stockDate)}: ${fmtN(+m.stock)} · נוצל מאז ${fmtN(used(m.name, m.stockDate))}` : 'לא הוזנה כמות במלאי'}</div>
  <div class="muted">${m.dose ? `מינון מומלץ ${fmtN(m.dose, 2)} ${esc(m.unit)}/ד׳` : ''}</div>`; },
  {extraHead: '<span class="muted">המלאי יורד אוטומטית לפי ימי הריסוס</span>'});

/* ================= faults (תקלות) ================= */
const pairOf = name => { if (!name) return ''; const eq = DB.list('equipment'); const e = eq.find(x => x.name === name); return e?.pair || eq.find(x => x.pair === name)?.name || ''; };
const openFaults = () => DB.list('faults').filter(f => f.status !== 'תוקנה');
const available = name => { const e = DB.list('equipment').find(x => x.name === name); if (e && ['בתיקון','לא תקין'].includes(e.status)) return false; return !openFaults().some(f => f.item === name || f.pairItem === name); };
const FAULT_SECS = [['רחפנים', ['רחפן']], ['שלטים', ['שלט/בקר']], ['שונה', null]];
const FAULT_TYPES = ['רחפן','שלט/בקר','רכב','טאבלט','סוללה','מטען','גנרטור','מיכל/משאבה','אחר'];
const setEqStatus = (name, st) => { const e = DB.list('equipment').find(x => x.name === name); if (e && e.status !== st) DB.put('equipment', {...e, status: st}, true); };
async function shrink(file, max = 1280) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .72);
}
function openFault(rec = {}) {
  const isNew = !rec.id;
  const f = {date: today(), status: 'פתוחה', type: 'רחפן', item: '', photos: [], reporter: localStorage.getItem('agri.me') || '', ...rec};
  f.photos = [...(f.photos || [])];
  const box = $('#modalBox');
  const draw = () => {
    const items = DB.list('equipment').filter(e => e.type === f.type).map(e => e.name).sort((a, b) => a.localeCompare(b, 'he', {numeric: true}));
    const pr = pairOf(f.item);
    box.innerHTML = `<h2>${isNew ? 'דיווח תקלה' : 'תקלה'}</h2>
      <div class="two"><label>תאריך<input type="date" name="date" value="${esc(f.date)}"></label>
        <label>מדווח<select name="reporter"><option value="">—</option>${workerOpts().map(w => `<option ${w === f.reporter ? 'selected' : ''}>${esc(w)}</option>`).join('')}</select></label></div>
      <div class="lbl">מה התקלקל</div>
      <div class="row picks">${FAULT_TYPES.map(t => `<button type="button" class="tog ${t === f.type ? 'on' : ''}" data-type="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <div class="lbl">איזה מספר</div>
      <div class="row picks">${items.map(n => `<button type="button" class="tog ${n === f.item ? 'on' : ''}" data-item="${esc(n)}">${esc(n)}</button>`).join('') || '<span class="muted">אין פריטים מהסוג הזה בציוד</span>'}
        <button type="button" class="tog add" data-newitem>+ חדש</button></div>
      ${pr ? `<div class="donebar warn">${esc(f.item)} ו-${esc(pr)} עובדים כזוג, ולכן שניהם יורדו מהמאגר עד שהתקלה תתוקן</div>` : ''}
      <label>פירוט התקלה *<textarea name="desc" placeholder="מה קרה, מתי, מה כבר נבדק">${esc(f.desc || '')}</textarea></label>
      <div class="lbl">תמונות</div>
      <div class="row">${f.photos.map((p, i) => `<div class="ph"><img src="${p}" alt="תמונת תקלה ${i + 1}"><button type="button" data-delph="${i}" aria-label="מחיקת תמונה">✕</button></div>`).join('')}
        <label class="btn" style="cursor:pointer">+ תמונה<input type="file" accept="image/*" capture="environment" multiple hidden data-photo></label></div>
      ${isNew ? '' : `<div class="two"><label>סטטוס<select name="status">${['פתוחה','בטיפול','תוקנה'].map(o => `<option ${o === f.status ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
        <label>מי מטפל<input name="handler" value="${esc(f.handler || '')}"></label></div>
        <label>מה תוקן<textarea name="fixNote">${esc(f.fixNote || '')}</textarea></label>`}
      ${isNew ? '' : '<div class="row"><span class="sp"></span><button class="btn danger" type="button" data-x="del">מחיקת התקלה</button></div>'}
      <div class="row"><button class="btn pri" type="submit">${isNew ? 'שליחה למאגר תקלות' : 'שמירה'}</button>
        ${!isNew && f.status !== 'תוקנה' ? `<button class="btn acc" type="button" data-fixed>${ic('check')}תוקן</button>` : ''}</div>`;
  };
  const grab = () => { for (const el of box.querySelectorAll('[name]')) f[el.name] = el.value; };
  draw();
  box.onchange = async e => {
    if (!('photo' in e.target.dataset)) return;
    grab(); toast('מעבד תמונה…');
    for (const file of e.target.files) try { f.photos.push(await shrink(file)); } catch { toast('לא ניתן לקרוא את התמונה'); }
    draw();
  };
  box.onclick = e => {
    const t = e.target.closest('button'); if (!t) return; const d = t.dataset;
    if (d.type) { grab(); f.type = d.type; f.item = ''; draw(); }
    else if (d.item != null) { grab(); f.item = d.item; draw(); }
    else if ('newitem' in d) { t.outerHTML = `<input class="inl" placeholder="שם / מספר"><button type="button" class="tog on" data-newok>הוסף</button>`; $('.inl', box).focus(); }
    else if ('newok' in d) { const n = $('.inl', box).value.trim(); if (!n) return; grab(); DB.put('equipment', {name: n, type: f.type, status: 'תקין'}, true); f.item = n; draw(); }
    else if (d.delph) { grab(); f.photos.splice(+d.delph, 1); draw(); }
    else if ('fixed' in d) { grab(); f.status = 'תוקנה'; box.requestSubmit(); }
    else if (d.x === 'del') confirmBox('למחוק את התקלה?', () => { DB.del('faults', f.id); refreshEq(f); });
  };
  box.onsubmit = e => {
    e.preventDefault(); grab();
    if (!f.desc?.trim()) return toast('חסר פירוט התקלה');
    if (!f.item && f.type !== 'אחר') return toast('בחרו איזה ' + f.type);
    f.pairItem = pairOf(f.item);
    if (f.status === 'תוקנה' && !f.fixedAt) f.fixedAt = today();
    closeModal(true); DB.put('faults', f, true); refreshEq(f);
    toast(f.status === 'תוקנה' ? `${f.item}${f.pairItem ? ' + ' + f.pairItem : ''} חזרו למאגר` : `נשלח למאגר. ${f.item}${f.pairItem ? ' + ' + f.pairItem : ''} הורדו משיבוץ`);
  };
  $('#modal').hidden = false;
}
function refreshEq(f) { // equipment status follows open faults
  for (const n of [f.item, f.pairItem].filter(Boolean)) setEqStatus(n, openFaults().some(x => x.item === n || x.pairItem === n) ? 'בתיקון' : 'תקין');
  render();
}
VIEWS.faults = v => {
  const mode = UI.fMode || 'open';
  const list = DB.list('faults').filter(f => mode === 'all' || (mode === 'open' ? f.status !== 'תוקנה' : f.status === 'תוקנה'))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.created_at.localeCompare(a.created_at));
  const cls = {'פתוחה':'s-bad','בטיפול':'s-warn','תוקנה':'s-done'};
  const pool = DB.list('equipment').filter(e => ['רחפן','שלט/בקר'].includes(e.type));
  v.innerHTML = `<div class="head"><h2>תקלות</h2>
      <div class="filters" style="margin:0">${[['open','פתוחות'],['fixed','תוקנו'],['all','הכל']].map(([k, l]) => `<button data-m="${k}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="btn pri hide-m" data-add>${ic('plus')}דיווח תקלה</button></div>
    ${pool.length ? `<div class="card" style="margin-bottom:14px"><h3>מאגר רחפנים ושלטים ליום עבודה</h3><div class="row">${pool.sort((a, b) => a.name.localeCompare(b.name, 'he', {numeric: true})).map(e => `<span class="chip ${available(e.name) ? 's-ok' : 's-bad'}">${esc(e.name)}${available(e.name) ? '' : ' · בתיקון'}</span>`).join('')}</div></div>` : ''}
    ${list.length ? FAULT_SECS.map(([sec, types]) => { const fl = list.filter(f => types ? types.includes(f.type) : !FAULT_SECS.some(([, t]) => t?.includes(f.type))); return `
    <div class="sec"><h3>${sec}</h3><span class="muted">${fl.length}</span></div>
    ${fl.length ? `<div class="grid">${fl.map(f => `<div class="card click lc" data-id="${esc(f.id)}">
      <div class="top">${chip(f.status, cls[f.status])}<span class="chip">${esc(f.type)}</span><span class="when">${fmtRel(f.date)}</span></div>
      <h3>${esc(f.item || f.type)}${f.pairItem ? ` <span class="muted">+ ${esc(f.pairItem)}</span>` : ''}</h3>
      ${f.photos?.[0] ? `<img class="thumb" src="${f.photos[0]}" alt="">` : ''}
      <div class="clip">${esc(f.desc || '')}</div>
      <div class="muted">${f.reporter ? 'דיווח: ' + esc(f.reporter) : ''}${f.fixedAt ? ' · תוקן ' + fmtD(f.fixedAt) : ''}</div>
      ${f.status !== 'תוקנה' ? `<div class="acts"><button class="btn sm acc" data-fix="${esc(f.id)}">${ic('check')}תוקן</button></div>` : ''}
    </div>`).join('')}</div>` : '<div class="muted" style="margin-bottom:8px">אין</div>'}`; }).join('') : `<div class="empty">${ic('check')}<b>${mode === 'open' ? 'אין תקלות פתוחות. הכל עובד' : 'אין תקלות'}</b></div>`}`;
  fab('דיווח תקלה', () => openFault());
  v.onclick = e => {
    const t = e.target.closest('[data-m],[data-add],[data-fix],[data-id]'); if (!t) return; const d = t.dataset;
    if (d.m) { UI.fMode = d.m; render(); }
    else if ('add' in d) openFault();
    else if (d.fix) { const f = DB.get('faults', d.fix); const prev = {...f}, n = {...f, status: 'תוקנה', fixedAt: today()}; DB.put('faults', n, true); refreshEq(n); vib(); toast(`${f.item || f.type}${f.pairItem ? ' + ' + f.pairItem : ''} חזרו למאגר`, () => { DB.put('faults', prev, true); refreshEq(prev); }); }
    else if (d.id) openFault(DB.get('faults', d.id));
  };
};

/* ================= pre-departure checklist ================= */
const DEFAULT_CHECK = ['סוללות טעונות וספורות','מדחפים וזרועות תקינים, בלי סדקים','מיכל, משאבה ופיות נקיים ותקינים','שלטים טעונים ומצומדים לרחפנים','טאבלטים טעונים עם מפת השבוע','חומרי ריסוס הועמסו לפי ההקצאה','גנרטור ודלק','ציוד מגן: כפפות, מסכה, משקפיים','ערכת עזרה ראשונה ומים','רכב: דלק, שמן ותקינות'];
const checkItems = () => DB.get('config', 'checklist')?.items || DEFAULT_CHECK;
const me = () => { try { return localStorage.getItem('agri.me') || ''; } catch { return ''; } };
const doneCheck = (w, d = today()) => DB.list('checks').find(c => c.worker === w && c.date === d);
function needCheck() {
  let skip; try { skip = localStorage.getItem('agri.skip'); } catch {}
  return workerOpts().length > 0 && skip !== today() && !(me() && doneCheck(me()));
}
VIEWS.check = v => {
  const who = me(), workers = workerOpts().sort((a, b) => a.localeCompare(b, 'he'));
  const items = checkItems(); UI.ticks ||= {};
  const tk = UI.ticks[today()] ||= {};
  const done = who && doneCheck(who);
  const all = items.every((_, i) => tk[i]);
  const todays = DB.list('checks').filter(c => c.date === today());
  v.innerHTML = `
    <div class="hero"><div style="font-size:15px">${new Date().toLocaleDateString(I18N.loc, {weekday: 'long', day: 'numeric', month: 'long'})}</div>
      <div style="font-size:28px;font-weight:800;line-height:1.1">${done ? `✓ ${esc(who)} מוכן ליציאה` : 'בדיקה לפני יציאה ליום עבודה'}</div>
      ${done ? `<div>הבדיקה הושלמה ב-${esc(done.at)}</div>` : `<div class="bar"><i style="width:${items.length ? Object.values(tk).filter(Boolean).length / items.length * 100 : 0}%"></i></div>`}</div>
    ${notesCard()}
    ${Auth.member?.approved ? '' : `<div class="card" style="margin-bottom:12px"><div class="lbl" style="margin-bottom:8px">מי אני (במכשיר הזה)</div>
      <div class="row picks">${workers.map(w => `<button type="button" class="tog ${w === who ? 'on' : ''}" data-me="${esc(w)}">${esc(w)}</button>`).join('')}</div>
      ${workers.length ? '' : '<div class="muted">קודם מוסיפים עובדים במסך "עובדים ושעות"</div>'}</div>`}
    ${done ? '' : `<div class="checklist">${items.map((t, i) => ({t, i})).sort((a, b) => (+tk[a.i] || 0) - (+tk[b.i] || 0) || a.i - b.i).map(({t, i}) => `<button type="button" class="ck ${tk[i] ? 'on' : ''}" data-i="${i}"><span class="box">${tk[i] ? '✓' : ''}</span>${esc(t)}</button>`).join('')}</div>
      <label class="chk" style="margin:12px 0"><input type="checkbox" id="clockIn" checked> לרשום גם כניסה לשעון נוכחות</label>
      <div class="row"><button class="btn pri" id="goBtn" ${all && who ? '' : 'disabled'} style="flex:1;min-height:56px;font-size:18px">${who ? (all ? 'יוצאים לעבודה' : `נשארו ${items.filter((_, i) => !tk[i]).length} פריטים לסמן`) : 'בחרו מי אתם'}</button></div>`}
    <div class="row" style="margin-top:12px"><a class="btn" href="#home" id="skipBtn">${done ? 'להמשיך לאפליקציה' : 'לא יוצא לשטח היום'}</a><span class="sp"></span><button class="btn sm" id="editList">עריכת רשימת הבדיקה</button></div>
    <h3 style="margin-top:20px">מי סיים בדיקה היום</h3>
    <ul class="plain card">${workers.map(w => { const c = todays.find(x => x.worker === w); return `<li>${c ? chip('✓ ' + c.at, 's-done') : chip('טרם', 's-wait')}<span class="sp">${esc(w)}</span></li>`; }).join('') || '<li class="muted">אין עובדים</li>'}</ul>`;

  $('#skipBtn').onclick = () => { if (!done) localStorage.setItem('agri.skip', today()); };
  $('#editList').onclick = () => {
    const box = $('#modalBox');
    box.innerHTML = `<h2>רשימת בדיקה לפני יציאה</h2><label>פריט בכל שורה<textarea id="ckTxt" style="min-height:260px">${esc(items.join('\n'))}</textarea></label>
      <div class="row"><button class="btn pri" type="submit">שמירה</button><button class="btn" type="button" data-n>ביטול</button><span class="sp"></span><button class="btn sm" type="button" data-def>שחזור ברירת מחדל</button></div>`;
    box.onsubmit = e => { e.preventDefault(); const it = $('#ckTxt').value.split('\n').map(x => x.trim()).filter(Boolean); closeModal(true); UI.ticks = {}; DB.put('config', {id: 'checklist', items: it}); toast('הרשימה עודכנה לכולם'); };
    box.onclick = e => { if ('n' in e.target.dataset) closeModal(); if ('def' in e.target.dataset) $('#ckTxt').value = DEFAULT_CHECK.join('\n'); };
    $('#modal').hidden = false;
  };
  v.onclick = e => {
    if (remClick(e)) return;
    const mb = e.target.closest('[data-me]'); if (mb) { localStorage.setItem('agri.me', mb.dataset.me); Push.refresh(); vib(); render(); return; }
    const b = e.target.closest('.ck'); if (b) {
      vib(); const top = {}; for (const el of v.querySelectorAll('.checklist .ck')) top[el.dataset.i] = el.getBoundingClientRect().top;
      tk[b.dataset.i] = tk[b.dataset.i] ? 0 : Date.now(); render();
      for (const el of v.querySelectorAll('.checklist .ck')) { const d = top[el.dataset.i] - el.getBoundingClientRect().top;
        if (d) el.animate([{transform: `translateY(${d}px)`}, {transform: 'none'}], {duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)'}); }
      return; }
    if (e.target.closest('#goBtn')) {
      DB.put('checks', {date: today(), worker: who, at: nowHM(), items: items.map((t, i) => ({t, ok: !!tk[i]}))}, true);
      if ($('#clockIn').checked && !DB.list('hours').some(h => h.worker === who && h.date === today() && !h.end)) DB.put('hours', {worker: who, date: today(), start: nowHM(), end: ''}, true);
      toast('בהצלחה! יום עבודה טוב'); location.hash = 'home';
    }
  };
};

/* ================= end of day (סגירת יום) + reminders ================= */
SCHEMAS.reminders = { one: 'תזכורת', title: 'תזכורות',
  fields: [
    {k:'text', l:'מה צריך לזכור', t:'textarea', req:1},
    {k:'date', l:'להציג מתאריך', t:'date', d: () => nextDay(today())},
    {k:'who', l:'עבור', t:'select', o: () => ['כולם', ...workerOpts()], d: 'כולם'},
    {k:'status', l:'סטטוס', t:'select', o: ['פתוחה','בוצעה'], d: 'פתוחה'}
  ] };
const nextDay = (d, n = 1) => { const x = parseD(d); x.setDate(x.getDate() + n); if (n === 1 && x.getDay() === 6) x.setDate(x.getDate() + 1); return ymd(x); }; // skip Saturday
const DEFAULT_END = ['רחפנים נוקו','רכב: נשאר דלק למחר'];
const OLD_END = 'רחפנים נוקו ונשטפו|מיכלים, משאבות ופיות נשטפו|סוללות הוכנסו לטעינה|שלטים וטאבלטים בטעינה|שאריות חומר אוחסנו בארון|רכב: נשאר דלק למחר|ציוד הוחזר ונעול';
const endItems = () => { const it = DB.get('config', 'endlist')?.items; return it && it.join('|') !== OLD_END ? it : DEFAULT_END; };
const CARRY_REASONS = ['רוח','גשם','תקלה','אין גישה לשטח','בקשת מגדל','לא הספקנו','אחר'];
const matUnit = n => DB.list('materials').find(m => m.name === n)?.unit || '';
const movedLater = (f, d) => DB.list('sprays').some(s => s.status !== 'בוטל' && s.date > d && (s.fieldIds || []).includes(f.id));
const closeOf = (w, d = today()) => w && DB.list('closes').find(c => c.worker === w && c.date === d);
// Spray days in the last week that are not finished: a pilot didn't close the day, or plots of that day are still not done.
// Today counts only from 16:00. A plot moved to a later spray day is reported under that later day.
const unfinished = () => {
  const td = today(), from = nextDay(td, -7), late = new Date().getHours() >= 16, out = [];
  const sp = DB.list('sprays').filter(s => s.status !== 'בוטל' && s.date >= from && (s.date < td || s.date === td && late));
  const all = DB.list('sprays').filter(s => s.status !== 'בוטל');
  for (const d of [...new Set(sp.map(s => s.date))].sort().reverse()) {
    const day = sp.filter(s => s.date === d);
    for (const w of [...new Set(day.flatMap(s => s.workers || []))]) {
      const mine = day.filter(s => s.workers.includes(w)), c = closeOf(w, d);
      const open = [...new Map(mine.flatMap(sprayFields).map(f => [f.id, f])).values()]
        .filter(f => f.status !== 'בוצע' && !all.some(s => s.date > d && (s.fieldIds || []).includes(f.id)));
      if (!c || open.length) out.push({d, w, c, open, why: [...new Set((c?.carry || []).filter(x => open.some(f => f.id === x.id)).map(x => x.why).filter(Boolean))]});
    }
  }
  return out;
};
const unfinCard = () => { const u = unfinished(); return u.length ? `<div class="card unfin"><b>${ic('alert')} ימים שלא הושלמו</b>${u.slice(0, 6).map(x => `<button type="button" data-cfor="${esc(x.w)}|${x.d}">
  <span class="sp"><b>${esc(x.w)} · ${esc(fmtRel(x.d))}</b><small>${!x.c ? 'יום העבודה לא נסגר' + (x.open.length ? ` · ${x.open.length} ${I18N.t('חלקות לא סומנו')}` : '') : `${x.open.length} ${I18N.t('חלקות לא הושלמו')}${x.why.length ? ' (' + x.why.map(I18N.t).join(', ') + ')' : ''}`}</small></span>
  <span class="btn sm">${x.c ? 'עדכון' : 'סגירה עבורו'}</span></button>`).join('')}${u.length > 6 ? `<div class="muted">ועוד ${u.length - 6}</div>` : ''}</div>` : ''; };
const cforClick = e => { const b = e.target.closest('[data-cfor]'); if (!b) return false; const [w, d] = b.dataset.cfor.split('|'), c = closeOf(w, d); openClose(c ? {...c} : {worker: w, date: d}); return true; };
const dueReminders = (w = me(), d = today()) => DB.list('reminders')
  .filter(r => r.status !== 'בוצעה' && r.date <= d && (!r.who || r.who === 'כולם' || !w || r.who === w))
  .sort((a, b) => a.date.localeCompare(b.date));
const lastHandover = () => DB.list('closes').filter(c => c.handover && c.date >= nextDay(today(), -4) && !(c.worker === me() && c.date === today()))
  .sort((a, b) => (b.date + (b.at || '')).localeCompare(a.date + (a.at || '')))[0];
const csvText = rows => '﻿' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');

const remRow = r => `<div class="rem ${r.status === 'בוצעה' ? 'done' : ''}">
  <button type="button" class="rbox" data-rdone="${esc(r.id)}" aria-label="סמן כבוצע">${r.status === 'בוצעה' ? '✓' : ''}</button>
  <div class="sp" data-redit="${esc(r.id)}"><div class="rt">${esc(r.text)}</div>
    <small class="muted">${[fmtRel(r.date), r.who && r.who !== 'כולם' ? 'עבור: ' + r.who : '', r.from ? 'מאת: ' + r.from : ''].filter(Boolean).map(esc).join(' · ')}</small></div></div>`;
function notesCard() {
  const rs = dueReminders(), h = lastHandover();
  if (!rs.length && !h) return '';
  return `<div class="card notes">
    <div class="row"><b class="sp">${ic('bell')} תזכורות והודעות</b><a href="#closes" class="muted">הכל</a></div>
    ${h ? `<div class="hand"><small class="muted">${esc(h.worker)} · סגירת יום ${esc(fmtRel(h.date))}</small><div>${esc(h.handover)}</div></div>` : ''}
    ${rs.map(remRow).join('')}</div>`;
}
function remClick(e) {
  if (cforClick(e)) return true;
  const a = e.target.closest('[data-rdone]');
  if (a) {
    const r = DB.get('reminders', a.dataset.rdone), prev = {...r}, done = r.status !== 'בוצעה';
    DB.put('reminders', {...r, status: done ? 'בוצעה' : 'פתוחה', doneBy: done ? me() : '', doneAt: done ? today() : ''}); vib();
    if (done) toast('התזכורת סומנה כבוצעה', () => DB.put('reminders', prev));
    return true;
  }
  const b = e.target.closest('[data-redit]');
  if (b) { e.preventDefault(); openForm('reminders', {...DB.get('reminders', b.dataset.redit)}); return true; }
  return false;
}

function closeText(c) {
  const T = I18N.t, L = [];
  L.push(`${T('סגירת יום')} · ${fmtD(c.date)} · ${c.worker}`);
  L.push(`${fmtN(c.dunam || 0, 0)} ${T('דונם')} · ${c.doneN || 0} ${T('חלקות')} · ${fmtN(c.hours || 0)} ${T('שעות')}`);
  const bt = Object.entries(c.bats || {}).filter(([, n]) => +n); if (bt.length) L.push(`${T('סוללות')}: ${bt.map(([k, n]) => `${k} ${n}`).join(', ')}`);
  if (c.carry?.length) L.push(`${T('לא הושלם')}: ` + c.carry.map(x => `${x.name} (${[x.st, x.why].filter(Boolean).map(T).join(', ')})`).join(', '));
  if (c.fieldNote) L.push(`${T('הערות על השטח')}: ${c.fieldNote}`);
  if (c.left?.length) L.push(`${T('חזר למלאי')}: ` + c.left.map(x => `${x.m} ${fmtN(x.q)} ${T(matUnit(x.m))}`).join(', '));
  const miss = endItems().filter(t => !c.ends?.[t]); if (miss.length) L.push(`${T('לא סומן בסיום')}: ${miss.map(T).join(', ')}`);
  if (c.safety === 'כן') L.push(`⚠️ ${T('אירוע בטיחות')}: ${c.safetyNote || ''}`);
  if (c.growerNote) L.push(`${T('הערות מהמגדל')}: ${c.growerNote}`);
  if (c.handover) L.push(`${T('הודעה למטיס הבא')}: ${c.handover}`);
  const rs = DB.list('reminders').filter(r => r.closeId === c.id);
  if (rs.length) L.push(`${T('תזכורות')}:\n` + rs.map(r => `• ${fmtD(r.date)}: ${r.text}`).join('\n'));
  return L.join('\n');
}
function shareClose(c) {
  const text = closeText(c);
  if (navigator.share) navigator.share({text}).catch(() => {});
  else open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
}

function openClose(rec = {}) {
  const isNew = !rec.id;
  const c = {date: today(), worker: me(), safety: 'לא', ...rec};
  c.carry = (c.carry || []).map(x => ({...x})); c.left = (c.left || []).map(x => ({...x})); c.ends = {...c.ends};
  const rem = isNew ? [] : DB.list('reminders').filter(r => r.closeId === c.id && !r.auto).map(r => ({...r}));
  const removed = [];
  const box = $('#modalBox');
  let editEnd = false, clockOut = true, sum = {};
  const okIds = new Set(); c.bats = {...c.bats};
  const dayDrones = sp => { const d = [...new Set(sp.flatMap(s => s.drones || []))]; return d.length ? d : DB.list('equipment').filter(e => e.type === 'רחפן' && !['בתיקון','לא תקין'].includes(e.status)).map(e => e.name).sort((a, b) => a.localeCompare(b, 'he', {numeric: true})); };
  const openShift = () => DB.list('hours').find(h => h.worker === c.worker && !h.end && h.start);
  const daySprays = () => { const all = DB.list('sprays').filter(s => s.date === c.date && s.status !== 'בוטל'); const mine = all.filter(s => s.workers.includes(c.worker)); return mine.length ? mine : all; };
  const dayFields = sp => [...new Map(sp.flatMap(sprayFields).map(f => [f.id, f])).values()];
  const draw = () => {
    const sp = daySprays(), todo = dayFields(sp).filter(f => f.status !== 'בוצע' && !movedLater(f, c.date));
    const doneF = DB.list('fields').filter(f => f.status === 'בוצע' && f.doneAt === c.date);
    const dun = doneF.reduce((a, f) => a + (f.area || 0), 0) || sp.filter(s => s.status === 'בוצע').reduce((a, s) => a + sprayDunam(s), 0);
    const hrs = DB.list('hours').filter(h => h.worker === c.worker && h.date === c.date).reduce((a, h) => a + hoursOf(h.end ? h : {...h, end: nowHM()}), 0);
    sum = {dunam: dun, doneN: doneF.length, hours: hrs, sprayIds: sp.map(s => s.id)};
    const alloc = {}; for (const s of sp) for (const x of s.mats || []) if (x.m && +x.q) alloc[x.m] = (alloc[x.m] || 0) + +x.q;
    for (const x of c.left) alloc[x.m] ??= 0;
    const ends = endItems(), endN = ends.filter(t => c.ends[t]).length;
    const open = todo.filter(f => !okIds.has(f.id) && !c.carry.some(x => x.id === f.id));
    const drones = [...new Set([...dayDrones(sp), ...Object.keys(c.bats).filter(k => +c.bats[k])])], batN = Object.values(c.bats).reduce((a, n) => a + (+n || 0), 0);
    const sh = openShift(), workers = workerOpts().sort((a, b) => a.localeCompare(b, 'he'));
    if (c.worker && !workers.includes(c.worker)) workers.push(c.worker);
    const st = [['cs-s', 'סיכום', 1], ['cs-c', 'חלקות', !open.length], ['cs-m', 'חומרים', !Object.keys(alloc).length || c.left.length], ['cs-e', 'ציוד', endN === ends.length && (!drones.length || batN)], ['cs-h', 'העברה', c.handover || rem.length]];
    box.innerHTML = `<h2>${isNew ? 'סגירת יום' : 'סגירת יום · ' + esc(fmtRel(c.date))}</h2>
      <div class="steps">${st.map(([id, l, ok]) => `<button type="button" class="${ok ? 'ok' : ''}" data-go="${id}">${ok ? ic('check') : ''}${l}</button>`).join('')}</div>
      <div class="two"><label>תאריך<input type="date" name="date" value="${esc(c.date)}"></label>
        <label>מטיס<select name="worker"><option value="">—</option>${workers.map(w => `<option ${w === c.worker ? 'selected' : ''}>${esc(w)}</option>`).join('')}</select></label></div>
      <fieldset id="cs-s"><legend>סיכום היום</legend>
        <div class="sumbar"><span><b>${fmtN(dun, 0)}</b> דונם רוססו</span><span><b>${doneF.length}</b> חלקות סומנו</span><span><b>${fmtN(hrs)}</b> שעות</span></div>
        ${sp.length ? `<div class="tags">${sp.map(s => `<span class="tag">${ic('drone')}${esc(sprayTitle(s))}</span>`).join('')}</div>` : '<div class="muted">אין יום ריסוס רשום לתאריך הזה</div>'}
        ${open.length ? `<div class="warnline">${ic('alert')}${open.length} חלקות עוד לא סומנו. יש לעבור עליהן לפני הסגירה.</div>` : ''}
      </fieldset>
      <fieldset id="cs-c"><legend>חלקות שלא סומנו</legend>
        ${open.length > 1 ? `<div class="row"><span class="muted sp">${open.length} מתוך ${todo.length} עוד פתוחות</span><button type="button" class="btn sm" data-allok>כל הפתוחות הושלמו</button></div>` : ''}
        ${todo.length ? todo.map(f => { const x = c.carry.find(y => y.id === f.id), v = x ? x.st : okIds.has(f.id) ? 'הושלם' : ''; return `<div class="crow ${v ? '' : 'bad'}">
          <div class="row"><b class="sp">${esc(f.name)}</b><span class="muted">${fmtN(f.area)} ד׳</span></div>
          <div class="row picks">${['הושלם','חלקי','לא רוסס'].map(o => `<button type="button" class="tog sm ${v === o ? 'on' : ''}" data-cst="${esc(f.id)}" data-v="${o}">${o}</button>`).join('')}</div>
          ${x ? `<div class="row picks"><span class="muted">למה?</span>${CARRY_REASONS.map(r => `<button type="button" class="tog sm ${x.why === r ? 'on' : ''}" data-cwhy="${esc(f.id)}" data-v="${esc(r)}">${esc(r)}</button>`).join('')}</div>` : ''}</div>`; }).join('')
          : '<div class="muted">כל החלקות של היום סומנו ✓</div>'}
        ${c.carry.length ? `<label class="chk"><input type="checkbox" id="carryRem" ${c.carryRem !== false ? 'checked' : ''}>ליצור תזכורת ליום העבודה הבא להשלים את החלקות</label>` : ''}
        <label>הערות על השטח<textarea name="fieldNote" placeholder="למשל: שער נעול בכניסה הצפונית, קווי חשמל מעל בלוק 3">${esc(c.fieldNote || '')}</textarea></label>
      </fieldset>
      <fieldset id="cs-m"><legend>חומרים שלא נוצלו</legend>
        ${Object.keys(alloc).length ? Object.entries(alloc).map(([m, q]) => { const x = c.left.find(y => y.m === m); return `<div class="row"><b class="sp">${esc(m)}</b><span class="muted">הוקצה ${fmtN(q)} ${esc(matUnit(m))}</span>
          <input type="number" step="any" min="0" inputmode="decimal" class="lq" data-lm="${esc(m)}" value="${esc(x?.q ?? '')}" placeholder="0" aria-label="חזר למלאי"></div>`; }).join('') + '<div class="muted">כמות שחזרה לארון מתווספת חזרה למלאי</div>'
          : '<div class="muted">לא הוקצו חומרים ליום הזה</div>'}
      </fieldset>
      <fieldset id="cs-e"><legend>ציוד</legend>
        ${drones.length ? `<div class="lbl">סוללות ששומשו</div><div class="bats">${drones.map(n => `<label>${esc(n)}<input type="number" min="0" step="1" inputmode="numeric" class="lq" data-bat="${esc(n)}" value="${esc(c.bats[n] ?? '')}" placeholder="0"></label>`).join('')}</div>
          <div class="muted">נספר לשעות הטיסה ולטיפול של כל רחפן</div>` : ''}
        ${editEnd ? `<label>פריט בכל שורה<textarea id="endTxt" style="min-height:200px">${esc(ends.join('\n'))}</textarea></label><div class="row"><button type="button" class="btn sm pri" data-saveend>שמירת הרשימה</button><button type="button" class="btn sm" data-defend>שחזור ברירת מחדל</button></div>`
          : `<div class="checklist">${ends.map((t, i) => `<button type="button" class="ck sm ${c.ends[t] ? 'on' : ''}" data-end="${i}"><span class="box">${c.ends[t] ? '✓' : ''}</span>${esc(t)}</button>`).join('')}</div>
          <div class="row"><span class="muted sp">${endN} מתוך ${ends.length} סומנו</span><button type="button" class="btn sm" data-editend>עריכת הרשימה</button></div>`}
      </fieldset>
      <fieldset id="cs-h"><legend>העברה למטיס הבא ולימים הבאים</legend>
        <label>הודעה למטיס הבא<textarea name="handover" placeholder="מה חשוב לדעת מחר: מצב ציוד, שטחים בעייתיים, תיאומים">${esc(c.handover || '')}</textarea></label>
        <label>הערות מהמגדל<textarea name="growerNote" placeholder="בקשות, תלונות, תיאומים עם המגדל">${esc(c.growerNote || '')}</textarea></label>
        <div class="lbl">תזכורות</div>
        ${rem.map((r, i) => `<div class="remd"><input class="rt" name="rem.text.${i}" value="${esc(r.text || '')}" placeholder="מה להזכיר"><input type="date" name="rem.date.${i}" value="${esc(r.date)}">
          <select name="rem.who.${i}">${['כולם', ...workers].map(w => `<option ${w === (r.who || 'כולם') ? 'selected' : ''}>${esc(w)}</option>`).join('')}</select>
          <button type="button" class="btn sm danger" data-rdel="${i}" aria-label="הסרה">✕</button></div>`).join('')}
        <div class="row"><button type="button" class="btn sm" data-radd="1">+ תזכורת למחר</button><button type="button" class="btn sm" data-radd="7">+ בעוד שבוע</button></div>
      </fieldset>
      ${sh && c.date === today() ? `<label class="chk"><input type="checkbox" id="clockOut" ${clockOut ? 'checked' : ''}>לרשום יציאה ממשמרת (${esc(sh.start)}–${nowHM()})</label>` : ''}
      ${isNew ? '' : '<div class="row"><span class="sp"></span><button class="btn danger" type="button" data-x="del">מחיקה</button></div>'}
      <div class="row"><button class="btn pri" type="submit">${ic('check')}סגירת היום</button></div>`;
  };
  const grab = () => {
    for (const el of box.querySelectorAll('[name]')) {
      const n = el.name;
      if (n.startsWith('rem.')) { const [, k, i] = n.split('.'); rem[+i][k] = el.value; }
      else if (el.type === 'radio') { if (el.checked) c[n] = el.value; }
      else c[n] = el.value;
    }
    c.left = [...box.querySelectorAll('[data-lm]')].filter(el => +el.value > 0).map(el => ({m: el.dataset.lm, q: +el.value}));
    const g = id => box.querySelector('#' + id);
    for (const el of box.querySelectorAll('[data-bat]')) { const n = Math.max(0, Math.round(+el.value || 0)); if (n) c.bats[el.dataset.bat] = n; else delete c.bats[el.dataset.bat]; }
    if (g('carryRem')) c.carryRem = g('carryRem').checked;
    if (g('clockOut')) clockOut = g('clockOut').checked;
  };
  draw();
  box.onchange = e => { if (['date', 'worker', 'safety'].includes(e.target.name)) { grab(); draw(); } };
  box.onclick = e => {
    const t = e.target.closest('button'); if (!t) return; const d = t.dataset;
    if (d.go) { box.querySelector('#' + d.go)?.scrollIntoView({behavior: 'smooth', block: 'start'}); return; }
    if (d.cst) {
      grab(); const i = c.carry.findIndex(x => x.id === d.cst);
      if (d.v === 'הושלם') { if (i >= 0) c.carry.splice(i, 1); okIds.add(d.cst); }
      else if (i >= 0) c.carry[i].st = d.v;
      else okIds.delete(d.cst), c.carry.push({id: d.cst, name: DB.get('fields', d.cst)?.name || '', st: d.v, why: ''});
      vib(); draw();
    }
    else if ('allok' in d) { grab(); for (const f of dayFields(daySprays())) if (f.status !== 'בוצע' && !movedLater(f, c.date) && !c.carry.some(x => x.id === f.id)) okIds.add(f.id); vib(); draw(); }
    else if (d.cwhy) { grab(); const x = c.carry.find(y => y.id === d.cwhy); if (x) x.why = x.why === d.v ? '' : d.v; draw(); }
    else if (d.end != null) { grab(); const tx = endItems()[+d.end]; c.ends[tx] = !c.ends[tx]; vib(); draw(); }
    else if ('editend' in d) { grab(); editEnd = true; draw(); }
    else if ('defend' in d) { $('#endTxt', box).value = DEFAULT_END.join('\n'); }
    else if ('saveend' in d) { const it = $('#endTxt', box).value.split('\n').map(x => x.trim()).filter(Boolean); grab(); editEnd = false; DB.put('config', {id: 'endlist', items: it}, true); toast('הרשימה עודכנה לכולם'); draw(); }
    else if (d.radd) { grab(); rem.push({text: '', date: nextDay(c.date, +d.radd), who: 'כולם'}); draw(); box.querySelector(`[name="rem.text.${rem.length - 1}"]`)?.focus(); }
    else if (d.rdel) { grab(); const [r] = rem.splice(+d.rdel, 1); if (r.id) removed.push(r.id); draw(); }
    else if (d.x === 'del') confirmBox('למחוק את סגירת היום?', () => { for (const r of DB.list('reminders').filter(r => r.closeId === c.id)) DB.put('reminders', {...r, deleted: true}, true); DB.del('closes', c.id); toast('נמחק'); });
  };
  box.onsubmit = e => {
    e.preventDefault(); grab();
    if (!c.worker) return toast('בחרו מטיס');
    if (isNew && closeOf(c.worker, c.date)) return toast(`${c.worker} כבר סגר את ${fmtRel(c.date)}`);
    const sp = daySprays(), carryIds = new Set(c.carry.map(x => x.id));
    const left = dayFields(sp).filter(f => f.status !== 'בוצע' && !movedLater(f, c.date) && !carryIds.has(f.id) && !okIds.has(f.id));
    if (left.length) { box.querySelector('#cs-c')?.scrollIntoView({behavior: 'smooth', block: 'start'}); return toast(`${left.length} ${I18N.t('חלקות לא סומנו')}: ${left.slice(0, 4).map(f => f.name).join(', ')}${left.length > 4 ? '…' : ''}`); }
    Object.assign(c, sum); c.at ||= nowHM();
    const fs = dayFields(sp).filter(f => okIds.has(f.id) && f.status !== 'בוצע');
    for (const f of fs) DB.put('fields', {...f, status: 'בוצע', doneAt: c.date}, true);
    for (const s of sp.filter(s => s.status === 'מתוכנן')) DB.put('sprays', {...s, status: 'בוצע'}, true);
    c.dunam += fs.reduce((a, f) => a + (f.area || 0), 0); c.doneN += fs.length;
    for (const x of c.carry) { const f = DB.get('fields', x.id); if (f && x.st === 'חלקי' && f.status !== 'חלקי') DB.put('fields', {...f, status: 'חלקי', doneAt: ''}, true); }
    const saved = DB.put('closes', c, true);
    const autoR = DB.list('reminders').find(r => r.closeId === saved.id && r.auto);
    if (c.carry.length && c.carryRem !== false) {
      const text = 'להשלים: ' + c.carry.map(x => `${x.name} (${[x.st, x.why].filter(Boolean).join(', ')})`).join(' · ');
      DB.put('reminders', {status: 'פתוחה', date: nextDay(c.date), who: 'כולם', ...(autoR || {}), text, from: c.worker, closeId: saved.id, auto: 1}, true);
    } else if (autoR) DB.put('reminders', {...autoR, deleted: true}, true);
    for (const r of rem) if (r.text?.trim()) DB.put('reminders', {status: 'פתוחה', ...r, text: r.text.trim(), from: r.from || c.worker, closeId: saved.id}, true);
    for (const id of removed) { const r = DB.get('reminders', id); if (r) DB.put('reminders', {...r, deleted: true}, true); }
    const sh = openShift(); if (clockOut && sh && c.date === today()) DB.put('hours', {...sh, end: nowHM()}, true);
    closeModal(true); render(); vib();
    toast(isNew ? 'היום נסגר. תודה!' : 'נשמר', () => shareClose(DB.get('closes', saved.id)), 'שיתוף');
  };
  $('#modal').hidden = false;
}

const closeCard = c => `<div class="card click lc" data-cid="${esc(c.id)}">
  <div class="top">${chip(fmtN(c.dunam || 0, 0) + ' ד׳', 's-done')}${c.carry?.length ? chip(c.carry.length + ' לא הושלמו', 's-warn') : ''}${c.safety === 'כן' ? chip('בטיחות', 's-bad') : ''}<span class="when">${esc(fmtRel(c.date))}</span></div>
  <h3>${esc(c.worker)}${c.at ? ` <span class="muted">${esc(c.at)}</span>` : ''}</h3>${c.by && c.by !== c.worker ? `<div class="muted">מולא ע״י ${esc(c.by)}</div>` : ''}
  ${c.handover ? `<div class="clip">${esc(c.handover)}</div>` : ''}${c.fieldNote ? `<div class="muted clip" style="-webkit-line-clamp:1">${esc(c.fieldNote)}</div>` : ''}
  <div class="acts"><button class="btn sm" data-share="${esc(c.id)}">${ic('share')}שיתוף</button></div></div>`;
ROUTES.closes = 'סגירת יום';
VIEWS.closes = v => {
  const who = me(), mine = closeOf(who);
  const all = DB.list('closes').sort((a, b) => (b.date + (b.at || '')).localeCompare(a.date + (a.at || '')));
  const rMode = UI.rMode || 'open';
  const rs = DB.list('reminders').filter(r => rMode === 'all' || r.status !== 'בוצעה').sort((a, b) => (a.status === 'בוצעה') - (b.status === 'בוצעה') || a.date.localeCompare(b.date));
  const ws = ymd(weekStart()), wk = all.filter(c => c.date >= ws);
  v.innerHTML = `<div class="head"><h2>סגירת יום</h2><button class="btn sm" data-csv>ייצוא לאקסל</button><button class="btn pri hide-m" data-new>${ic('note')}${mine ? 'עריכת הסגירה שלי' : 'סגירת היום'}</button></div>
    ${mine ? `<div class="donebar">✓ ${esc(who)} סגר את היום ב-${esc(mine.at)}</div>` : ''}
    <div class="sec"><h3>תזכורות</h3><div class="filters" style="margin:0">${[['open', 'פתוחות'], ['all', 'הכל']].map(([k, l]) => `<button data-rm="${k}" class="${k === rMode ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="card">${rs.map(remRow).join('') || '<div class="muted">אין תזכורות פתוחות</div>'}<div class="row" style="margin-top:8px"><button class="btn sm" data-radd>${ic('plus')}תזכורת</button></div></div>
    <div class="sec"><h3>יומן סגירות</h3><span class="muted">השבוע: ${wk.length} סגירות · ${fmtN(wk.reduce((a, c) => a + (c.dunam || 0), 0), 0)} דונם</span></div>
    ${all.length ? `<div class="grid">${all.slice(0, UI.cMore ? 1e4 : 30).map(closeCard).join('')}</div>${all.length > 30 && !UI.cMore ? '<button class="btn" data-more style="margin-top:10px">הצג הכל</button>' : ''}`
      : `<div class="empty">${ic('note')}<b>עוד אין סגירות יום</b><button class="btn pri" data-new>${ic('plus')}סגירת היום</button></div>`}`;
  fab(mine ? 'עריכת הסגירה' : 'סגירת היום', () => openClose(mine ? {...mine} : {}));
  v.onclick = e => {
    if (remClick(e)) return;
    const t = e.target.closest('[data-new],[data-csv],[data-rm],[data-radd],[data-share],[data-more],[data-cid]'); if (!t) return; const d = t.dataset;
    if ('new' in d) openClose(mine ? {...mine} : {});
    else if (d.rm) { UI.rMode = d.rm; render(); }
    else if ('radd' in d) openForm('reminders', {from: who});
    else if (d.share) shareClose(DB.get('closes', d.share));
    else if ('more' in d) { UI.cMore = 1; render(); }
    else if ('csv' in d) {
      const T = I18N.t;
      const rows = [['תאריך','שעה','מטיס','דונם','חלקות','שעות','לא הושלם','חזר למלאי','ציוד','סוללות','הערות על השטח','הערות מהמגדל','הודעה למטיס הבא'].map(T),
        ...all.map(c => [c.date, c.at, c.worker, fmtN(c.dunam || 0, 1), c.doneN, fmtN(c.hours || 0), (c.carry || []).map(x => `${x.name} (${[x.st, x.why].filter(Boolean).map(T).join(', ')})`).join('; '),
          (c.left || []).map(x => `${x.m} ${x.q}`).join('; '), `${Object.values(c.ends || {}).filter(Boolean).length}/${endItems().length}`,
          Object.entries(c.bats || {}).map(([k, n]) => `${k} ${n}`).join('; '), c.fieldNote, c.growerNote, c.handover])];
      download(`${T('סגירת יום').replace(/ /g, '-')}-${today()}.csv`, csvText(rows), 'text/csv');
    }
    else if (d.cid) openClose({...DB.get('closes', d.cid)});
  };
};

/* ================= airspace closures (סגירות אוויריות) ================= */
ROUTES.airspace = 'סגירות אוויריות';
SCHEMAS.airspace = { one: 'סגירה אווירית', title: 'סגירות אוויריות',
  fields: [
    {k:'title', l:'אזור / שם', t:'text', req:1},
    {k:'from', l:'מתאריך', t:'date', d: today, req:1},
    {k:'to', l:'עד תאריך', t:'date'},
    {k:'start', l:'משעה', t:'time'},
    {k:'end', l:'עד שעה', t:'time'},
    {k:'alt', l:'גובה / הגבלה', t:'text'},
    {k:'notes', l:'הערות', t:'textarea'}
  ] };
const airOn = (d = today()) => DB.list('airspace').filter(a => a.from && a.from <= d && (a.to || a.from) >= d);
const airTxt = a => [a.start || a.end ? `${a.start || ''}–${a.end || ''}` : 'כל היום', a.alt].filter(Boolean).join(' · ');
const airRank = a => (a.to || a.from) < today() ? 2 : a.from <= today() ? 0 : 1;
const AIR_STYLE = {color: '#d63a2f', weight: 2, dashArray: '6 5', fillColor: '#d63a2f', fillOpacity: .12};
VIEWS.airspace = v => listView(v, 'airspace', a => `
  <div class="top">${airRank(a) === 0 ? chip('פעילה היום', 's-bad') : airRank(a) === 1 ? chip('עתידית', 's-info') : chip('הסתיימה', '')}<span class="when">${fmtD(a.from)}${a.to && a.to !== a.from ? ' – ' + fmtD(a.to) : ''}</span></div>
  <h3>${esc(a.title)}</h3><div class="muted">${esc(airTxt(a))}</div>${a.notes ? `<div class="clip">${esc(a.notes)}</div>` : ''}
  <div class="acts"><button class="btn sm" data-act="kml">${a.geo ? 'החלפת שטח (KML)' : '+ שטח מקובץ KML'}</button>${a.geo ? `<button class="btn sm" data-act="map">${ic('map')}במפה</button>` : ''}</div>`,
  {icon: 'alert', emptyText: 'אין סגירות אוויריות', sort: (a, b) => airRank(a) - airRank(b) || (airRank(a) === 2 ? b.from.localeCompare(a.from) : a.from.localeCompare(b.from)),
   act: (act, id) => {
     const a = DB.get('airspace', id);
     if (act === 'map') { UI.mapFocus = [a.geo]; UI.mapAir = id; location.hash = 'map'; }
     if (act === 'kml') {
       const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.kml,.kmz';
       inp.onchange = async () => { try { const {gj} = await readKml(inp.files[0]); const g = gj.features.filter(f => f.geometry).map(f => f.geometry);
         if (!g.length) return toast('לא נמצאו שטחים בקובץ'); DB.put('airspace', {...a, geo: g.length === 1 ? g[0] : {type: 'GeometryCollection', geometries: g}}); toast('השטח נשמר'); } catch (e) { toast('קובץ לא תקין'); } };
       inp.click();
     }
   }});

/* ================= push notifications ================= */
const Push = {
  can: () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!window.APP_CONFIG?.vapidPublicKey && !!Sync.cfg().url,
  on: () => { try { return localStorage.getItem('agri.push') === 'on'; } catch { return false; } },
  id: ep => 'p' + Math.abs([...ep].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)).toString(36) + ep.length.toString(36),
  key: s => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)); return Uint8Array.from(b, c => c.charCodeAt(0)); },
  async enable() {
    if (!me()) { toast('קודם בוחרים מי אתם'); location.hash = 'check'; return; }
    if (Inst.ios() && !Inst.standalone()) { toast('באייפון התראות עובדות רק אחרי התקנה למסך הבית'); location.hash = 'install'; return; }
    try {
      if (await Notification.requestPermission() !== 'granted') return toast('ההתראות חסומות. אפשר לאשר אותן בהגדרות הטלפון');
      const r = await navigator.serviceWorker.ready;
      const s = await r.pushManager.getSubscription() || await r.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: this.key(window.APP_CONFIG.vapidPublicKey)});
      this.save(s); localStorage.setItem('agri.push', 'on'); vib(); toast('התראות הופעלו'); render();
    } catch (e) { console.error(e); toast('לא הצלחנו להפעיל התראות'); }
  },
  save(s) { const j = s.toJSON(); DB.put('push', {id: this.id(j.endpoint), worker: me(), uid: Auth.member?.id || '', sub: j, lang: I18N.lang, device: navigator.userAgent.slice(0, 90)}, true); },
  async refresh() { // keep the server record in step with who uses this phone and its language
    if (!this.on() || !('serviceWorker' in navigator)) return;
    try { const s = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (!s) { localStorage.removeItem('agri.push'); return; }
      const rec = DB.get('push', this.id(s.endpoint)); if (!rec || rec.deleted || rec.worker !== me() || rec.lang !== I18N.lang) this.save(s); } catch {}
  },
  async disable(quiet) {
    try { const s = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (s) { const id = this.id(s.endpoint); await s.unsubscribe(); if (DB.get('push', id)) DB.del('push', id); } } catch {}
    localStorage.removeItem('agri.push'); if (!quiet) { toast('התראות כובו'); render(); }
  },
  async call(body) {
    const {url, key} = Sync.cfg();
    const h = {'Content-Type': 'application/json', apikey: key};
    try { const {data} = await Sync.sb.auth.getSession(); if (data.session) h.Authorization = 'Bearer ' + data.session.access_token; } catch {}
    const r = await fetch(url + '/functions/v1/notify', {method: 'POST', headers: h, body: JSON.stringify(body)});
    if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
  },
  report(r) {
    if (!r.sent?.length && !r.noDevice?.length && !r.same?.length) return toast('אין מטיסים משובצים ליום הריסוס של מחר');
    const parts = [`נשלח ל-${new Set(r.sent).size} עובדים`];
    if (r.noDevice?.length) parts.push(`בלי מכשיר רשום: ${r.noDevice.join(', ')}`);
    toast(parts.join(' · '));
  }
};
const pushCard = () => {
  const hour = +(DB.get('config', 'push')?.hour ?? 19), devs = DB.list('push');
  return `<div class="card" id="pushCard" style="margin-bottom:16px"><h3>${ic('bell')} התראות לטלפון</h3>
    <p class="muted" style="margin-top:0">ערב לפני יום עבודה, כל מטיס מקבל התראה עם השטחים, השעה, הרחפנים והסגירות האוויריות. אם יום העבודה משתנה אחרי השליחה, נשלח עדכון.</p>
    ${!Push.can() ? `<div class="donebar warn">${Inst.ios() && !Inst.standalone() ? 'באייפון התראות עובדות רק אחרי התקנה למסך הבית' : 'המכשיר או הדפדפן לא תומכים בהתראות'}</div>`
      : `<div class="row"><b class="sp">${Push.on() ? `✓ פעיל במכשיר הזה${me() ? ' · ' + esc(me()) : ''}` : 'כבוי במכשיר הזה'}</b>
        ${Push.on() ? '<button type="button" class="btn sm" data-pushtest>שליחת בדיקה</button><button type="button" class="btn sm" data-pushoff>כיבוי</button>' : '<button type="button" class="btn pri sm" data-push>הפעלה</button>'}</div>`}
    <div class="row" style="margin-top:12px"><label class="muted">שעת שליחה (לכולם)<select id="pushHour" style="width:auto;margin-inline-start:8px">${[15, 16, 17, 18, 19, 20, 21, 22].map(h => `<option value="${h}" ${h === hour ? 'selected' : ''}>${h}:00</option>`).join('')}</select></label>
      <span class="sp"></span><button type="button" class="btn sm" data-pushnow>שליחה עכשיו לצוות של מחר</button></div>
    <div class="muted" style="margin-top:8px">מכשירים רשומים: ${devs.length ? esc([...new Set(devs.map(p => p.worker))].join(', ')) : 'אין'}</div></div>`;
};
const bindPush = el => el.addEventListener('click', async e => {
  const t = e.target.closest('[data-push],[data-pushoff],[data-pushtest],[data-pushnow],[data-pushno]'); if (!t) return; const d = t.dataset;
  if ('push' in d) Push.enable();
  else if ('pushoff' in d) Push.disable();
  else if ('pushno' in d) { localStorage.setItem('agri.pushNo', '1'); render(); }
  else try { toast('שולח…'); Push.report(await Push.call('pushtest' in d ? {test: me()} : {now: true})); }
    catch { toast('השרת עוד לא הוגדר לשליחת התראות'); }
});
{ const set = VIEWS.settings; VIEWS.settings = v => { set(v); v.insertAdjacentHTML('afterbegin', pushCard()); bindPush($('#pushCard'));
    $('#pushHour').onchange = e => { DB.put('config', {...(DB.get('config', 'push') || {id: 'push'}), hour: +e.target.value}, true); toast('נשמר'); }; }; }

/* ================= today: small map of the day's fields ================= */
function miniMap(fs, air, marks = []) {
  const el = $('#miniMap'); if (!el) return;
  const m = UI.mini = L.map(el, {zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, tap: false, rotateControl: false});
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {maxZoom: 19}).addTo(m);
  const g = L.featureGroup().addTo(m);
  for (const a of air) if (a.geo) L.geoJSON(a.geo, {style: AIR_STYLE, interactive: false}).addTo(m);
  for (const f of fs) if (f.geo) { const c = STATUS_COLOR[f.status]; L.geoJSON(f.geo, {interactive: false, style: {color: c, weight: 2, fillColor: c, fillOpacity: f.status === 'בוצע' ? .55 : .3}, pointToLayer: (_, ll) => L.circleMarker(ll, {radius: 6, color: c})}).addTo(g); }
  for (const f of marks) if (f.geo && Shapes.role(f) === 'zone') L.geoJSON(f.geo, {interactive: false, style: ZONE}).addTo(m);
  if (g.getLayers().length) m.fitBounds(g.getBounds(), {padding: [14, 14], maxZoom: 16}); else m.setView([32.18, 34.92], 11);
}

/* ================= message history: everything people wrote, newest first ================= */
// ===== Overview: progress of the weekly KML, day by day, plus discipline, open items, equipment and materials =====
ROUTES.overview = 'סקירת התקדמות';
VIEWS.overview = v => {
  const ls = DB.list('layers').sort((a, b) => b.created_at.localeCompare(a.created_at));
  const L0 = ls.find(l => l.id === UI.ovLayer) || MapV.activeLayer(), td = today();
  if (!L0) { v.onclick = cforClick; v.innerHTML = `<div class="head"><h2>סקירת התקדמות</h2></div>${unfinCard()}<div class="empty">${ic('map')}<b>עוד לא הועלה קובץ KML שבועי</b><a class="btn pri" href="#map">למפה</a></div>`; return; }
  const sum = a => a.reduce((s, f) => s + (f.area || 0), 0), pctOf = (a, b) => b ? Math.round(a / b * 100) : 0;
  const all = DB.list('fields').filter(f => f.layer === L0.id), fs = all.filter(isPlot), ids = new Set(fs.map(f => f.id));
  const ws = L0.week || ymd(weekStart(new Date(L0.created_at))), days = [...Array(7)].map((_, i) => { const d = parseD(ws); d.setDate(d.getDate() + i); return ymd(d); });
  const we = days[6], inWeek = d => d >= ws && d <= we;
  const done = fs.filter(f => f.status === 'בוצע'), part = fs.filter(f => f.status === 'חלקי'), tot = sum(fs), dn = sum(done);
  const sprays = DB.list('sprays').filter(s => s.status !== 'בוטל' && inWeek(s.date));
  const plotsOf = s => (s.fieldIds || []).filter(id => ids.has(id));
  const planned = new Map(); for (const s of sprays) for (const id of plotsOf(s)) if (!planned.has(id) || s.date < planned.get(id)) planned.set(id, s.date);
  const late = fs.filter(f => f.status !== 'בוצע' && planned.has(f.id) && planned.get(f.id) < td);
  const unplanned = fs.filter(f => f.status !== 'בוצע' && !planned.has(f.id));
  const closes = DB.list('closes').filter(c => inWeek(c.date));
  // per day
  const rows = days.map(d => {
    const pl = fs.filter(f => planned.get(f.id) === d || sprays.some(s => s.date === d && plotsOf(s).includes(f.id)));
    const dd = fs.filter(f => f.status === 'בוצע' && f.doneAt === d);
    const crew = [...new Set(sprays.filter(s => s.date === d).flatMap(s => s.workers || []))];
    return {d, pl, dd, crew, cl: closes.filter(c => c.date === d)};
  });
  const maxD = Math.max(1, ...rows.map(r => Math.max(sum(r.pl), sum(r.dd))));
  const sel = UI.ovDay === 'x' ? null : UI.ovDay && inWeek(UI.ovDay) ? UI.ovDay : inWeek(td) ? td : null, R = rows.find(r => r.d === sel);
  // per big area (outline): plots whose centre is inside it
  const info = Shapes.layer(L0.id).info, outs = all.filter(f => Shapes.role(f) === 'outline' && info[f.id]?.rs.length);
  const ctr = f => { const b = info[f.id]?.box; return b && [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; };
  const inA = new Set(), areas = outs.map(o => { const p = fs.filter(f => { const c = ctr(f); return c && o.id !== f.id && info[o.id].rs.some(r => Shapes.inside(c, r)); }); p.forEach(f => inA.add(f.id)); return {n: areaName(o), p}; })
    .filter(a => a.p.length).sort((a, b) => a.n.localeCompare(b.n, 'he', {numeric: true}));
  const rest = fs.filter(f => !inA.has(f.id)); if (areas.length && rest.length) areas.push({n: 'מחוץ לאזורים', p: rest});
  // why not done
  const why = {}, notes = [];
  for (const c of closes) for (const x of c.carry || []) { const f = DB.get('fields', x.id); if (!f || f.status === 'בוצע' || !ids.has(f.id)) continue; why[x.why || 'לא צוין'] = (why[x.why || 'לא צוין'] || 0) + 1; notes.push({f, x, c}); }
  // discipline: each assigned pilot on each spray day so far
  const disc = rows.filter(r => r.d <= td && r.crew.length).flatMap(r => r.crew.map(w => { const c = closeOf(w, r.d); return {d: r.d, w, ck: !!doneCheck(w, r.d), cl: !!c, bt: !!c && Object.values(c.bats || {}).some(n => +n), open: r.d === td}; }));
  const dOk = k => `${disc.filter(x => x[k]).length}/${disc.filter(x => k === 'ck' || !x.open || x.cl).length}`;
  // open items
  const faults = openFaults(), reqs = DB.list('requests').filter(r => r.status === 'חדשה');
  const tasks = DB.list('tasks').filter(t => !['הושלמה','בוטלה'].includes(t.status) && (t.priority === 'דחופה' || (t.due && t.due < td)));
  const rems = DB.list('reminders').filter(r => r.status !== 'בוצעה' && r.date <= td);
  // equipment and materials
  const drones = DB.list('equipment').filter(e => e.type === 'רחפן').map(e => ({e, f: flight(e)})).sort((a, b) => a.f.left - b.f.left);
  const notOk = DB.list('equipment').filter(e => ['דורש טיפול','בתיקון','לא תקין'].includes(e.status));
  const matW = {}; for (const s of sprays) for (const x of s.mats || []) if (x.m && +x.q) matW[x.m] = (matW[x.m] || 0) + +x.q;
  for (const c of closes) for (const x of c.left || []) if (matW[x.m] != null) matW[x.m] -= +x.q || 0;
  const mats = DB.list('materials').map(m => ({m, w: matW[m.name] || 0, r: remaining(m), low: remaining(m) != null && m.minStock !== '' && m.minStock != null && remaining(m) < +m.minStock})).filter(x => x.w || x.low);
  const pb = (a, b, cls = '') => `<div class="pb ${cls}"><i style="width:${Math.min(100, pctOf(a, b))}%"></i></div>`;
  const yn = (ok, open) => ok ? '<b class="ok">✓</b>' : open ? '<span class="muted">…</span>' : '<b class="no">✗</b>';
  const tile = (n, l, h, c = '') => `<a class="tile ${c}" href="${h}"><b>${n}</b><span>${l}</span></a>`;
  v.innerHTML = `<div class="head"><h2>סקירת התקדמות</h2></div>
  <div class="ov">
  ${unfinCard()}
  <label class="ovsel">שבוע (קובץ KML)<select data-ovl>${ls.map(l => `<option value="${esc(l.id)}" ${l.id === L0.id ? 'selected' : ''} data-raw>${esc(l.name)}</option>`).join('')}</select></label>
  <section class="card"><h3>${ic('map')} התקדמות השבוע</h3>
    <div class="big"><b>${pctOf(dn, tot)}%</b><span>${fmtN(dn, 0)} מתוך ${fmtN(tot, 0)} ד׳</span></div>${pb(dn, tot)}
    <div class="sumbar"><span><b>${done.length}</b> בוצעו</span><span><b>${part.length}</b> חלקי</span><span><b>${fs.length - done.length - part.length}</b> ממתינות</span><span><b>${fs.length}</b> חלקות</span></div>
    ${late.length ? `<div class="warnline">${ic('alert')}${late.length} חלקות באיחור (${fmtN(sum(late), 0)} ד׳): תוכננו לפני היום ולא בוצעו</div><div class="muted" data-raw>${late.slice(0, 12).map(f => esc(f.name)).join(' · ')}${late.length > 12 ? ' …' : ''}</div>` : ''}
    ${unplanned.length ? `<div class="muted">${unplanned.length} חלקות (${fmtN(sum(unplanned), 0)} ד׳) עוד לא שובצו ליום ריסוס</div>` : ''}
  </section>
  <section class="card"><h3>${ic('cal')} יום אחרי יום</h3><div class="muted">אפור: מתוכנן · ירוק: בוצע. לחיצה על יום מציגה פירוט</div>
    <div class="days">${rows.map(r => `<button type="button" class="dayr ${r.d === sel ? 'on' : ''} ${r.d === td ? 'td' : ''}" data-ovd="${r.d}">
      <span class="dn">${I18N.lang === "en" ? parseD(r.d).toLocaleDateString("en", {weekday: "short"}) : DAYS[parseD(r.d).getDay()]} <small>${parseD(r.d).getDate()}.${parseD(r.d).getMonth() + 1}</small></span>
      <span class="db"><i class="pl" style="width:${sum(r.pl) / maxD * 100}%"></i><i class="dd" style="width:${sum(r.dd) / maxD * 100}%"></i></span>
      <span class="dv">${r.pl.length || r.dd.length ? `${fmtN(sum(r.dd), 0)}/${fmtN(sum(r.pl), 0)}` : '—'}</span></button>`).join('')}</div>
    ${R ? `<div class="dayx"><b>${I18N.lang === "en" ? parseD(R.d).toLocaleDateString("en", {weekday: "long"}) : DAYS[parseD(R.d).getDay()]} ${fmtD(R.d)}</b>
      <div class="sumbar"><span><b>${R.dd.length}</b> חלקות בוצעו</span><span><b>${fmtN(sum(R.dd), 0)}</b> ד׳</span><span><b>${R.pl.length}</b> תוכננו</span></div>
      ${R.crew.length ? `<div class="muted">מטיסים: <span data-raw>${R.crew.map(esc).join(', ')}</span></div>` : ''}
      ${R.cl.map(c => `<div class="clx"><b data-raw>${esc(c.worker)}</b> · ${fmtN(c.dunam || 0, 0)} ד׳ · ${fmtN(c.hours || 0)} ש׳${Object.values(c.bats || {}).some(n => +n) ? ' · ' + Object.values(c.bats).reduce((a, n) => a + (+n || 0), 0) + ' סוללות' : ''}${c.carry?.length ? ` · <span class="no">${c.carry.length} לא הושלמו</span>` : ''}${c.handover ? `<div class="muted" data-raw>💬 ${esc(c.handover)}</div>` : ''}</div>`).join('')}
      ${R.d <= td && R.crew.some(w => !closeOf(w, R.d)) ? `<div class="muted">עוד לא סגרו: <span data-raw>${R.crew.filter(w => !closeOf(w, R.d)).map(esc).join(', ')}</span></div>` : ''}
      ${R.dd.length ? `<div class="muted" data-raw>✓ ${R.dd.map(f => esc(f.name)).join(' · ')}</div>` : ''}</div>` : ''}
  </section>
  ${areas.length ? `<section class="card"><h3>${ic('pin')} לפי אזור</h3>${areas.map(a => { const t = sum(a.p), d = sum(a.p.filter(f => f.status === 'בוצע')); return `<div class="arow"><span class="an" data-raw>${esc(a.n)}</span>${pb(d, t, pctOf(d, t) === 100 ? 'full' : '')}<span class="av">${pctOf(d, t)}% <small>${fmtN(d, 0)}/${fmtN(t, 0)}</small></span></div>`; }).join('')}</section>` : ''}
  ${notes.length || part.length ? `<section class="card"><h3>${ic('alert')} מה לא הושלם ולמה</h3>
    ${Object.keys(why).length ? `<div class="tags">${Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span class="tag">${esc(k)} · ${n}</span>`).join('')}</div>` : ''}
    ${notes.slice(0, 15).map(({f, x, c}) => `<div class="nrow"><b data-raw>${esc(f.name)}</b> <span class="muted">${esc(x.st)}${x.why ? ' · ' + esc(x.why) : ''} · ${esc(fmtRel(c.date))} · <span data-raw>${esc(c.worker)}</span></span></div>`).join('')}
    ${part.filter(f => !notes.some(n => n.f.id === f.id)).map(f => `<div class="nrow"><b data-raw>${esc(f.name)}</b> <span class="muted">חלקי</span></div>`).join('')}</section>` : ''}
  <section class="card"><h3>${ic('check')} משמעת עבודה</h3>
    ${disc.length ? `<div class="sumbar"><span><b>${dOk('ck')}</b> בדיקות בוקר</span><span><b>${dOk('cl')}</b> סגירות יום</span><span><b>${dOk('bt')}</b> סוללות נרשמו</span></div>
      <table class="disc"><tr><th>יום</th><th>מטיס</th><th>בדיקה</th><th>סגירה</th><th>סוללות</th></tr>${disc.slice().reverse().map(x => `<tr><td>${esc(fmtRel(x.d))}</td><td data-raw>${esc(x.w)}</td><td>${yn(x.ck)}</td><td>${yn(x.cl, x.open)}</td><td>${yn(x.bt, x.open && !x.cl)}</td></tr>`).join('')}</table>`
      : '<div class="muted">אין עדיין ימי ריסוס עם מטיסים משובצים בשבוע הזה</div>'}
  </section>
  <section class="card"><h3>${ic('inbox')} פתוחים</h3><div class="tiles">
    ${tile(faults.length, 'תקלות פתוחות', '#faults', faults.length ? 'r' : '')}${tile(reqs.length, 'בקשות חדשות', '#requests', reqs.length ? 'b' : '')}${tile(tasks.length, 'משימות דחופות / באיחור', '#tasks', tasks.length ? 'r' : '')}${tile(rems.length, 'תזכורות פתוחות', '#home', rems.length ? 'o' : '')}</div>
    ${faults.slice(0, 5).map(f => `<div class="nrow">${ic('wrench')}<b data-raw>${esc(f.item || f.type)}</b> <span class="muted" data-raw>${esc(f.desc || '')}</span></div>`).join('')}
  </section>
  <section class="card"><h3>${ic('drone')} ציוד</h3>
    ${drones.map(({e, f}) => `<div class="arow"><span class="an" data-raw>${esc(e.name)}</span>${pb(f.since, f.every, f.left <= 0 ? 'bad' : f.left <= SVC_WARN ? 'warn' : '')}<span class="av">${f.left <= 0 ? '<span class="no">עבר זמן טיפול</span>' : `${fmtN(f.left, 0)} ש׳ לטיפול`}</span></div>`).join('') || '<div class="muted">אין רחפנים ברשימת הציוד</div>'}
    ${notOk.length ? `<div class="tags">${notOk.map(e => `<span class="tag" data-raw>${esc(e.name)}</span>${chip(e.status)}`).join(' ')}</div>` : ''}
  </section>
  <section class="card"><h3>${ic('flask')} חומרים השבוע</h3>
    ${mats.length ? `<table class="disc"><tr><th>חומר</th><th>נוצל השבוע</th><th>נשאר במלאי</th></tr>${mats.map(x => `<tr class="${x.low ? 'low' : ''}"><td data-raw>${esc(x.m.name)}</td><td>${fmtN(x.w)} ${esc(x.m.unit || '')}</td><td>${x.r == null ? '—' : fmtN(x.r) + ' ' + esc(x.m.unit || '')}${x.low ? ' ⚠' : ''}</td></tr>`).join('')}</table>` : '<div class="muted">לא הוקצו חומרים השבוע</div>'}
  </section></div>`;
  v.onchange = e => { if (e.target.matches('[data-ovl]')) { UI.ovLayer = e.target.value; UI.ovDay = null; render(); } };
  v.onclick = e => { if (cforClick(e)) return; const b = e.target.closest('[data-ovd]'); if (b) { UI.ovDay = b.dataset.ovd === sel ? 'x' : b.dataset.ovd; render(); } };
};
ROUTES.history = 'היסטוריית הודעות';
function messages() {
  const T = I18N.t, out = [], add = (type, by, at, text, sub, open) => { if (text && String(text).trim()) out.push({type, by: by || '', at: at || '', text: String(text).trim(), sub: sub || '', open}); };
  for (const f of DB.list('faults')) add('תקלה', f.reporter || f.by, f.created_at, f.desc || (f.item || f.type), [T(f.type), f.item, f.pairItem].filter(Boolean).join(' · ') + (f.status === 'תוקנה' ? ' · ' + T('תוקנה') : ''), ['faults', f.id]);
  for (const c of DB.list('closes')) {
    const at = c.date + 'T' + (c.at || '23:00') + ':00';
    add('העברה למטיס הבא', c.worker || c.by, at, c.handover, T('סגירת יום') + ' ' + fmtD(c.date), ['closes', c.id]);
    add('הערות על השטח', c.worker || c.by, at, c.fieldNote, T('סגירת יום') + ' ' + fmtD(c.date), ['closes', c.id]);
    add('הערות מהמגדל', c.worker || c.by, at, c.growerNote, T('סגירת יום') + ' ' + fmtD(c.date), ['closes', c.id]);
    if (c.safety === 'כן') add('בטיחות', c.worker || c.by, at, c.safetyNote || 'אירוע בטיחות', T('סגירת יום') + ' ' + fmtD(c.date), ['closes', c.id]);
  }
  for (const r of DB.list('reminders')) if (!r.auto) add('תזכורת', r.by || DB.get('closes', r.closeId)?.worker, r.created_at, r.text, `${T('לתאריך')} ${fmtD(r.date)}${r.who && r.who !== 'כולם' ? ' · ' + T('עבור') + ' ' + r.who : ''}${r.status === 'בוצעה' ? ' · ' + T('בוצעה') : ''}`, ['reminders', r.id]);
  for (const r of DB.list('requests')) add('בקשת לקוח', r.by, r.created_at, [r.grower, r.notes].filter(Boolean).join(': '), [r.place, r.dunam && r.dunam + ' ' + T('ד׳'), T(r.status)].filter(Boolean).join(' · '), ['requests', r.id]);
  for (const s of DB.list('sprays')) add('יום ריסוס', s.by, s.created_at, s.notes, [s.grower, fmtD(s.date)].filter(Boolean).join(' · '), ['sprays', s.id]);
  for (const t of DB.list('tasks')) add('משימה', t.by, t.created_at, [t.title, t.notes].filter(Boolean).join(': '), T(t.status), ['tasks', t.id]);
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
VIEWS.history = v => {
  const all = messages(), types = ['הכל', ...new Set(all.map(m => m.type))], f = types.includes(UI.hType) ? UI.hType : 'הכל';
  const list = all.filter(m => f === 'הכל' || m.type === f), n = UI.hN || 60;
  const when = s => { const d = s.slice(0, 10); return fmtRel(d) + (s.length > 11 ? ' ' + new Date(s).toLocaleTimeString(I18N.loc, {hour: '2-digit', minute: '2-digit'}) : ''); };
  v.innerHTML = `<div class="head"><h2>היסטוריית הודעות</h2></div>
    <div class="filters">${types.map(t => `<button data-t="${esc(t)}" class="${t === f ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>
    ${list.length ? `<ul class="plain card msgs">${list.slice(0, n).map((m, i) => `<li data-i="${i}"><span class="ico-av">${esc((m.by || '?').slice(0, 1))}</span>
      <div class="sp"><div class="row" style="gap:6px"><b>${esc(m.by || 'לא ידוע')}</b><span class="chip">${esc(m.type)}</span><span class="muted sp" style="text-align:end">${esc(when(m.at))}</span></div>
      <div class="mt" data-raw dir="auto">${esc(m.text)}</div>${m.sub ? `<div class="muted" data-raw>${esc(m.sub)}</div>` : ''}</div></li>`).join('')}</ul>
      ${list.length > n ? `<button class="btn" data-more style="margin-top:10px">עוד ${list.length - n}</button>` : ''}`
      : `<div class="empty">${ic('note')}<b>אין הודעות עדיין</b></div>`}`;
  v.onclick = e => {
    const t = e.target.closest('[data-t],[data-more],li[data-i]'); if (!t) return;
    if (t.dataset.t) { UI.hType = t.dataset.t; UI.hN = 60; render(); }
    else if ('more' in t.dataset) { UI.hN = n + 60; render(); }
    else { const [k, id] = list[+t.dataset.i].open || []; const r = k && DB.get(k, id);
      if (!r) return; if (k === 'faults') openFault(r); else if (k === 'closes') openClose({...r}); else if (k === 'sprays') openSpray(r); else openForm(k, {...r}); }
  };
};

/* ================= users: login, manager approval ================= */
const Auth = {
  state: 'boot', member: null, list: [], err: '',
  // Supabase needs an email: the username is encoded into a private address that never receives mail
  email(u) {
    const b = new TextEncoder().encode(u.trim().replace(/\s+/g, ' ').toLowerCase()), A = 'abcdefghijklmnopqrstuvwxyz234567';
    let bits = 0, val = 0, out = '';
    for (const x of b) { val = (val << 8) | x; bits += 8; while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } val &= 255; }
    if (bits > 0) out += A[(val << (5 - bits)) & 31];
    // never mailed: with "Confirm email" off Supabase accepts example.com (existing accounts use it, do not change)
    return 'u' + out + '@example.com';
  },
  need: () => !!Sync.cfg().url && Auth.state !== 'ok',
  manager: () => Auth.member?.approved && Auth.member.role === 'manager',
  cache(m) {
    this.member = m;
    try { m ? localStorage.setItem('agri.member', JSON.stringify(m)) : localStorage.removeItem('agri.member'); if (m?.approved) localStorage.setItem('agri.me', m.worker || m.username); } catch {}
  },
  async boot() {
    if (!Sync.cfg().url) { this.state = 'ok'; return true; }
    let cached; try { cached = JSON.parse(localStorage.getItem('agri.member')); } catch {}
    try {
      const sb = await Sync.client();
      if (navigator.onLine) { // login turns on only once the server has the users table (supabase/users.sql)
        const {error} = await sb.from('members').select('id').limit(1);
        const missing = error && /does not exist|schema cache|PGRST205|42P01/i.test(`${error.code} ${error.message}`);
        try { missing ? localStorage.setItem('agri.legacy', '1') : localStorage.removeItem('agri.legacy'); } catch {}
        if (missing) { this.state = 'ok'; return true; }
      } else if (localStorage.getItem('agri.legacy')) { this.state = 'ok'; return true; }
      const {data: {session}} = await sb.auth.getSession();
      if (!session) { this.cache(null); this.state = 'login'; return false; }
      if (!navigator.onLine && cached?.approved && cached.id === session.user.id) { this.member = cached; this.state = 'ok'; return true; }
      return await this.load(session.user);
    } catch (e) {
      console.error(e);
      if (cached?.approved) { this.member = cached; this.state = 'ok'; return true; } // offline: last known approval
      this.state = 'login'; this.err = 'אין חיבור לשרת'; return false;
    }
  },
  async load(user) {
    const sb = Sync.sb;
    let {data: m, error} = await sb.from('members').select('*').eq('id', user.id).maybeSingle();
    if (error) throw error;
    if (!m) { const r = await sb.rpc('register_member', {p_username: user.user_metadata?.username || 'משתמש'}); if (r.error) throw r.error; m = r.data; }
    this.cache(m); this.state = m.approved ? 'ok' : 'pending'; this.err = '';
    return m.approved;
  },
  async login(u, p) {
    const sb = await Sync.client();
    const {data, error} = await sb.auth.signInWithPassword({email: this.email(u), password: p});
    if (error) throw new Error(/invalid/i.test(error.message) ? 'שם משתמש או סיסמה שגויים' : error.message);
    return this.load(data.user);
  },
  async signup(u, p) {
    const sb = await Sync.client();
    const {data, error} = await sb.auth.signUp({email: this.email(u), password: p, options: {data: {username: u.trim().replace(/\s+/g, ' ')}}});
    if (error) throw new Error(/already/i.test(error.message) ? 'שם המשתמש תפוס' : /password/i.test(error.message) ? 'סיסמה של 6 תווים לפחות' : error.message);
    if (!data.session) throw new Error('ההרשמה דורשת אישור מייל. צריך לכבות את Confirm email ב-Supabase');
    return this.load(data.user);
  },
  async logout() {
    if (Push.on()) await Push.disable(true);
    await Sync.flush().catch(() => {});
    await Sync.sb?.auth.signOut().catch(() => {});
    this.cache(null); try { localStorage.removeItem('agri.me'); } catch {}
    location.hash = 'home'; location.reload();
  },
  async refreshList() {
    if (!this.manager() || !Sync.sb) return;
    const {data, error} = await Sync.sb.from('members').select('*').order('created_at');
    if (!error) { this.list = data; badges(); if (route() === 'users') render(); }
  },
  async setMember(id, patch) {
    const {error} = await Sync.sb.from('members').update(patch).eq('id', id);
    if (error) { toast('שגיאה: ' + error.message); return false; }
    await this.refreshList(); return true;
  }
};

VIEWS.gate = v => {
  const st = Auth.state, mode = UI.authMode || 'login';
  const logo = '<img src="icon.svg" width="72" height="72" alt="">';
  if (st === 'boot') { v.innerHTML = `<div class="gatewrap"><div class="gbox">${logo}<div class="muted">טוען…</div></div></div>`; return; }
  if (st === 'pending') {
    v.innerHTML = `<div class="gatewrap"><div class="gbox card">${logo}<h2>ממתין לאישור</h2>
      <p>שלום <b>${esc(Auth.member?.username || '')}</b>, המשתמש נוצר. מנהל צריך לאשר אותו, ואז אפשר להתחיל לעבוד.</p>
      <button class="btn pri" type="button" data-recheck>בדיקה שוב</button><button class="btn" type="button" data-logout>יציאה</button></div></div>`;
    v.onclick = async e => {
      if (e.target.closest('[data-logout]')) Auth.logout();
      if (e.target.closest('[data-recheck]')) { if (await Auth.boot()) afterLogin(); else { render(); toast('עדיין ממתין לאישור'); } }
    };
    return;
  }
  v.innerHTML = `<div class="gatewrap"><form class="gbox card" id="authF" novalidate>${logo}<h2>ניהול ריסוס</h2>
    <div class="filters">${[['login', 'כניסה'], ['signup', 'משתמש חדש']].map(([k, l]) => `<button type="button" data-am="${k}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}</div>
    <label>שם משתמש<input name="u" autocomplete="username" maxlength="16" value="${esc(UI.authU || '')}" autocapitalize="none"></label>
    <label>סיסמה<input name="p" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}"></label>
    ${mode === 'signup' ? '<label>סיסמה שוב<input name="p2" type="password" autocomplete="new-password"></label><div class="muted">השם יופיע לכל הצוות. אחרי ההרשמה מנהל צריך לאשר.</div>' : '<div class="muted">שכחת סיסמה? מנהל יכול לאפס אותה.</div>'}
    ${Auth.err ? `<div class="donebar warn">${esc(Auth.err)}</div>` : ''}
    <button class="btn pri" type="submit">${mode === 'login' ? 'כניסה' : 'יצירת משתמש'}</button></form></div>`;
  const f = $('#authF');
  f.onclick = e => { const b = e.target.closest('[data-am]'); if (b) { UI.authMode = b.dataset.am; UI.authU = f.u.value; Auth.err = ''; render(); } };
  f.onsubmit = async e => {
    e.preventDefault();
    const u = f.u.value.trim(), p = f.p.value; UI.authU = u;
    const fail = m => { Auth.err = m; render(); };
    if (u.length < 2) return fail('שם משתמש של 2 תווים לפחות');
    if (p.length < 6) return fail('סיסמה של 6 תווים לפחות');
    if (mode === 'signup' && p !== f.p2.value) return fail('הסיסמאות לא זהות');
    const btn = f.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = '…';
    try { const ok = await (mode === 'login' ? Auth.login(u, p) : Auth.signup(u, p)); if (ok) afterLogin(); else render(); }
    catch (err) { fail(err.message); }
  };
  setTimeout(() => f.u.value ? f.p.focus() : f.u.focus(), 50);
};

ROUTES.users = 'משתמשים';
VIEWS.users = v => {
  if (!Auth.manager()) { v.innerHTML = `<div class="empty">${ic('users')}<b>רק מנהל יכול לנהל משתמשים</b></div>`; return; }
  const ms = Auth.list, pending = ms.filter(m => !m.approved), active = ms.filter(m => m.approved), workers = workerOpts();
  v.innerHTML = `<div class="head"><h2>משתמשים</h2><button class="btn sm" data-reload>רענון</button></div>
    ${pending.length ? `<div class="sec"><h3>ממתינים לאישור</h3></div><div class="grid">${pending.map(m => { const def = workers.includes(m.username) ? m.username : '__new'; return `<div class="card" data-uid="${esc(m.id)}">
      <h3>${esc(m.username)}</h3><div class="muted">נרשם ${esc(fmtRel(m.created_at.slice(0, 10)))}</div>
      <label>מי זה בצוות<select data-wk>${workers.map(w => `<option value="${esc(w)}" ${w === def ? 'selected' : ''}>${esc(w)}</option>`).join('')}<option value="__new" ${def === '__new' ? 'selected' : ''}>עובד חדש: ${esc(m.username)}</option></select></label>
      <div class="row" style="margin-top:8px"><button class="btn pri" data-ok>${ic('check')}אישור</button><button class="btn danger" data-del>דחייה</button></div></div>`; }).join('')}</div>` : ''}
    <div class="sec"><h3>משתמשים פעילים</h3></div>
    <div class="card"><ul class="plain users">${active.map(m => `<li data-uid="${esc(m.id)}"><span class="sp"><b>${esc(m.username)}</b>${m.worker && m.worker !== m.username ? ` <span class="muted">· ${esc(m.worker)}</span>` : ''}</span>${m.role === 'manager' ? chip('מנהל', 's-info') : ''}
      ${m.id === Auth.member.id ? '<span class="muted">(אני)</span>' : `<button class="btn sm" data-role>${m.role === 'manager' ? 'הסרת ניהול' : 'הפוך למנהל'}</button><button class="btn sm" data-reset>איפוס סיסמה</button><button class="btn sm danger" data-del>הסרה</button>`}</li>`).join('') || '<li class="muted">אין</li>'}</ul></div>
    <p class="muted">משתמש חדש נרשם בעצמו במסך הכניסה, ואז מופיע כאן לאישור.</p>`;
  v.onclick = e => {
    const t = e.target.closest('button'); if (!t) return;
    if ('reload' in t.dataset) return Auth.refreshList().then(() => toast('עודכן'));
    const id = t.closest('[data-uid]')?.dataset.uid, m = ms.find(x => x.id === id); if (!m) return;
    if ('ok' in t.dataset) {
      let w = t.closest('[data-uid]').querySelector('[data-wk]').value; if (w === '__new') w = m.username;
      if (!workerOpts().includes(w)) DB.put('workers', {name: w}, true);
      Auth.setMember(id, {approved: true, worker: w}).then(ok => ok && toast(`${m.username} אושר`));
    }
    else if ('del' in t.dataset) confirmBox(`להסיר את ${m.username}? הוא לא יוכל להיכנס יותר.`, async () => { const {error} = await Sync.sb.from('members').delete().eq('id', id); if (error) toast('שגיאה: ' + error.message); else { toast('הוסר'); Auth.refreshList(); } });
    else if ('role' in t.dataset) Auth.setMember(id, {role: m.role === 'manager' ? 'member' : 'manager'}).then(ok => ok && toast('עודכן'));
    else if ('reset' in t.dataset) {
      const box = $('#modalBox');
      box.innerHTML = `<h2>איפוס סיסמה · ${esc(m.username)}</h2><label>סיסמה חדשה<input name="np" autocomplete="off" minlength="6"></label><div class="muted">שלחו לו את הסיסמה החדשה. אפשר להחליף אותה אחר כך.</div>
        <div class="row"><button class="btn pri" type="submit">שמירה</button></div>`;
      box.onsubmit = async ev => { ev.preventDefault(); const np = box.np.value.trim(); if (np.length < 6) return toast('סיסמה של 6 תווים לפחות');
        try { await Push.call({action: 'reset', user_id: id, password: np}); closeModal(true); toast('הסיסמה עודכנה'); } catch { toast('לא הצליח. צריך את פונקציית השרת notify'); } };
      $('#modal').hidden = false;
    }
  };
  if (!ms.length) Auth.refreshList();
};
const accountCard = () => !Auth.member ? '' : `<div class="card" id="acctCard" style="margin-bottom:16px"><div class="row"><span class="ico-av">${esc((Auth.member.username || '?').slice(0, 1))}</span>
  <div class="sp"><b>${esc(Auth.member.username)}</b><div class="muted">${Auth.member.role === 'manager' ? 'מנהל' : 'משתמש'}${Auth.member.worker ? ' · ' + esc(Auth.member.worker) : ''}</div></div>
  ${Auth.manager() ? '<a class="btn sm" href="#users">משתמשים</a>' : ''}<button type="button" class="btn sm" data-logout>יציאה</button></div></div>`;
{ const set = VIEWS.settings; VIEWS.settings = v => { set(v); v.insertAdjacentHTML('afterbegin', accountCard()); $('#acctCard')?.addEventListener('click', e => { if (e.target.closest('[data-logout]')) confirmBox('לצאת מהמשתמש במכשיר הזה?', () => Auth.logout(), {yes: 'יציאה'}); }); }; }

/* ================= today ================= */
const WIND = {go: 12, warn: 18}; // km/h, sustained wind limits for drone spraying
const windLevel = (w, g) => w == null ? 'none' : w > WIND.warn || g > WIND.warn + 10 ? 'stop' : w > WIND.go || g > WIND.go + 10 ? 'warn' : 'go';
const WX_TXT = {go: 'מתאים לריסוס', warn: 'גבולי, לבדוק בשטח', stop: 'לא מומלץ לרסס', none: ''};
async function homeWeather() {
  let c; try { c = JSON.parse(localStorage.getItem('agri.wx')); } catch {}
  if (c && Date.now() - c.t < 20 * 60e3) return c.d;
  const L0 = MapV.activeLayer(), f = L0 && DB.list('fields').find(x => x.layer === L0.id);
  let lat = 32.18, lng = 34.91;
  if (f) { const b = L.geoJSON(f.geo).getBounds().getCenter(); lat = b.lat; lng = b.lng; }
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m&hourly=wind_speed_10m,wind_gusts_10m&forecast_hours=10&timezone=auto`;
  const j = await (await fetch(u)).json();
  const d = {w: j.current.wind_speed_10m, g: j.current.wind_gusts_10m, dir: WIND_DIR(j.current.wind_direction_10m), temp: j.current.temperature_2m, hum: j.current.relative_humidity_2m,
    hours: j.hourly.time.map((t, i) => ({h: t.slice(11, 13), w: j.hourly.wind_speed_10m[i], g: j.hourly.wind_gusts_10m[i]}))};
  try { localStorage.setItem('agri.wx', JSON.stringify({t: Date.now(), d})); } catch {}
  return d;
}
function wxHtml(d) {
  if (!d) return `<div class="wx none">${ic('wind')}<div>מזג אוויר לא זמין כרגע<small>בודקים שוב כשיש חיבור</small></div></div>`;
  const lv = windLevel(d.w, d.g);
  return `<div class="wx ${lv}">${ic('wind')}<div style="flex:1">רוח ${fmtN(d.w, 0)} קמ״ש ${esc(d.dir)} · משבים ${fmtN(d.g, 0)}<small>${WX_TXT[lv]} · ${fmtN(d.temp, 0)}° · לחות ${fmtN(d.hum, 0)}%</small></div></div>
    <div class="hours">${d.hours.slice(0, 8).map(x => `<div class="${windLevel(x.w, x.g)}"><b>${fmtN(x.w, 0)}</b><span>${x.h}:00</span></div>`).join('')}</div>`;
}
function shiftToggle(who) {
  const o = DB.list('hours').find(h => h.worker === who && !h.end && h.start);
  if (o) { const prev = {...o}; DB.put('hours', {...o, end: nowHM()}); toast(`יציאה נרשמה ${nowHM()} · ${fmtN(hoursOf({...o, end: nowHM()}))} שעות`, () => DB.put('hours', prev)); }
  else { const h = DB.put('hours', {worker: who, date: today(), start: nowHM(), end: ''}); toast('כניסה נרשמה ' + nowHM(), () => DB.del('hours', h.id)); }
  vib();
}
function finishSpray(s) {
  const prevS = {...s}, fs = sprayFields(s).filter(f => f.status !== 'בוצע'), prevF = fs.map(f => ({...f}));
  DB.put('sprays', {...s, status: 'בוצע'}, true);
  DB.putMany('fields', fs.map(f => ({...f, status: 'בוצע', doneAt: s.date})));
  vib(); toast(`יום הריסוס הושלם · ${fs.length} חלקות סומנו ✓`, () => { DB.put('sprays', prevS, true); DB.putMany('fields', prevF); });
}
const jobCard = s => `<div class="card job" data-spray="${esc(s.id)}">
  <div class="t">${chip(s.status, {'מתוכנן':'s-info','בוצע':'s-done','בוטל':'s-bad'}[s.status])}<b class="sp">${esc(s.grower || 'יום ריסוס')}</b><span class="muted">${esc(s.time || '')}</span></div>
  <div class="row"><span class="big">${fmtN(sprayDunam(s), 0)}</span><span class="muted">דונם · ${sprayFields(s).length} חלקות${s.areasNote ? ' · ' + esc(s.areasNote) : ''}</span></div>
  <div class="tags">${s.workers.map(w => `<span class="tag">${ic('users')}${esc(w)}</span>`).join('')}${[...s.drones, ...s.remotes].map(w => `<span class="tag">${ic('drone')}${esc(w)}</span>`).join('')}${s.vehicles.map(w => `<span class="tag">${ic('pin')}${esc(w)}</span>`).join('')}${(s.mats || []).map(x => `<span class="tag">${ic('flask')}${esc(x.m)} ${fmtN(+x.q || 0)}</span>`).join('')}</div>
  <div class="row"><button class="btn" data-open="${esc(s.id)}">פתיחה</button>${s.status === 'מתוכנן' ? `<button class="btn pri" data-finish="${esc(s.id)}">${ic('check')}סיום יום</button>` : ''}</div>
</div>`;

VIEWS.home = v => {
  const td = today(), who = me(), hr = new Date().getHours();
  const greet = hr < 12 ? 'בוקר טוב' : hr < 17 ? 'צהריים טובים' : hr < 21 ? 'ערב טוב' : 'לילה טוב';
  const sprays = DB.list('sprays').filter(x => x.status !== 'בוטל');
  const todays = sprays.filter(x => x.date === td).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  const tmr = ymd(new Date(Date.now() + 864e5)), tomorrow = sprays.filter(x => x.date === tmr);
  const others = [...DB.list('events').filter(e => e.date === td).map(e => ({i: 'cal', t: (e.time ? e.time + ' · ' : '') + e.title, k: 'events', id: e.id})),
                  ...DB.list('tasks').filter(t => t.due === td && !['הושלמה','בוטלה'].includes(t.status)).map(t => ({i: 'tasks', t: t.title, k: 'tasks', id: t.id}))];
  const L0 = MapV.activeLayer(), lfs = L0 ? DB.list('fields').filter(f => f.layer === L0.id) : [], fs = lfs.filter(isPlot);
  const tot = fs.reduce((a, f) => a + (f.area || 0), 0), done = fs.filter(f => f.status === 'בוצע').reduce((a, f) => a + (f.area || 0), 0), pct = tot ? Math.round(done / tot * 100) : 0;
  const ck = checkItems(), ticked = Object.values(UI.ticks?.[td] || {}).filter(Boolean).length;
  const needCk = workerOpts().length && (!who || !doneCheck(who));
  const onShift = who && DB.list('hours').find(h => h.worker === who && !h.end && h.start);
  const in7 = ymd(new Date(Date.now() + 7 * 864e5));
  const lowMat = DB.list('materials').filter(m => { const r = remaining(m); return r != null && m.minStock !== '' && m.minStock != null && r < +m.minStock; });
  const late = DB.list('tasks').filter(t => !['הושלמה','בוטלה'].includes(t.status) && (t.priority === 'דחופה' || (t.due && t.due < td)));
  const svc = DB.list('equipment').filter(e => e.nextService && e.nextService <= in7 && e.status === 'תקין');
  const alerts = [
    ...openFaults().map(f => ({c: 'r', i: 'wrench', t: `תקלה: ${f.item || f.type}${f.pairItem ? ' + ' + f.pairItem : ''}`, s: f.desc, h: '#faults'})),
    ...lowMat.map(m => ({c: 'o', i: 'flask', t: `מלאי נמוך: ${m.name}`, s: `נשארו ${fmtN(remaining(m))} ${m.unit}`, h: '#materials'})),
    ...late.map(t => ({c: 'r', i: 'tasks', t: t.title, s: t.due && t.due < td ? 'באיחור מ' + fmtRel(t.due) : 'דחופה', h: '#tasks'})),
    ...svc.map(e => ({c: 'o', i: 'box', t: (I18N.lang === 'en' ? 'Service: ' : 'טיפול ל') + e.name, s: fmtRel(e.nextService), h: '#equipment'})),
    ...DB.list('equipment').filter(e => e.type === 'רחפן').map(e => ({e, f: flight(e)})).filter(x => x.f.left <= SVC_WARN).map(({e, f}) => ({c: f.left <= 0 ? 'r' : 'o', i: 'drone', t: (I18N.lang === 'en' ? 'Service: ' : 'טיפול ל') + e.name, s: f.left <= 0 ? I18N.t('עבר זמן טיפול') + ` (${fmtN(f.since, 0)} ${I18N.t('ש׳')})` : `${I18N.t('נשארו')} ${fmtN(f.left, 0)} ${I18N.t('שעות טיסה')}`, h: '#equipment'})),
    ...DB.list('requests').filter(r => r.status === 'חדשה').map(r => ({c: 'b', i: 'inbox', t: `בקשה חדשה: ${r.grower}`, s: [r.place, r.dunam && r.dunam + ' ד׳', fmtRel(r.date)].filter(Boolean).join(' · '), h: '#requests'}))];
  let wxd; try { wxd = JSON.parse(localStorage.getItem('agri.wx'))?.d; } catch {}
  const closed = closeOf(who);
  const work = who && !closed && (onShift || doneCheck(who));
  const dayFs = todayFields(who), mapFs = dayFs, air = airOn(td);
  const flying = who && todays.some(s => !s.workers.length || s.workers.includes(who)); // pilot of the day: messages from the last pilot go first
  const mDone = mapFs.filter(f => f.status === 'בוצע'), mTot = mapFs.reduce((a, f) => a + (f.area || 0), 0), mDun = mDone.reduce((a, f) => a + (f.area || 0), 0);
  const myTmr = who ? tomorrow.filter(s => s.workers.includes(who)) : [];
  const pushAsk = who && !work && Push.can() && !Push.on() && localStorage.getItem('agri.pushNo') !== '1';
  const wantClose = who && !closed && !needCk && hr >= 11 && (onShift || todays.some(s => !s.workers.length || s.workers.includes(who)));
  v.innerHTML = `
    <div class="hello"><div class="sp"><h2>${greet}${who ? ', ' + esc(who) : ''}</h2><div class="muted">${new Date().toLocaleDateString(I18N.loc, {weekday: 'long', day: 'numeric', month: 'long'})}</div></div></div>
    ${installBanner()}
    ${flying ? notesCard() : ''}${unfinCard()}
    ${dayFs.length ? `<div class="card mapcard"><div id="miniMap" role="button" aria-label="פתיחת מפת היום" data-openmap></div>
      <div class="row"><div class="sp"><b>מפת היום</b><div class="muted">${mDone.length}/${mapFs.length} חלקות · ${fmtN(mDun, 0)}/${fmtN(mTot, 0)} ד׳</div></div>
      <button class="btn" data-shot>📷 צילום</button><button class="btn" data-mark>${ic('check')}סימון</button><button class="btn pri" data-openmap>${ic('map')}מפה</button></div></div>`
      : work ? `<a class="card airc" href="#map" data-week><span class="ico b">${ic('map')}</span><div class="sp"><b>אין שטחים משובצים להיום</b><div class="muted">משבצים חלקות ביום הריסוס · למפה השבועית</div></div>${ic('chev', 'chev')}</a>` : ''}
    ${flying ? '' : notesCard()}
    ${air.length ? `<a class="card airc" href="#airspace"><span class="ico r">${ic('alert')}</span><div class="sp"><b>סגירות אוויריות היום</b>${air.map(a => `<div>${esc(a.title)} <span class="muted">· ${esc(airTxt(a))}</span></div>`).join('')}</div>${ic('chev', 'chev')}</a>` : ''}
    ${wantClose ? `<a class="banner g" href="#" data-close>${ic('note')}<div style="flex:1">סגירת יום<small>מה לא הושלם, חומרים, הודעות ותזכורות למחר</small></div>${ic('chev')}</a>` : ''}
    ${needCk ? `<a class="banner" href="#check" style="margin-top:12px">${ic('clip')}<div style="flex:1">בדיקה לפני יציאה<small>${who ? `${ticked} מתוך ${ck.length} סומנו` : 'בחרו מי אתם והתחילו'}</small><div class="bar"><i style="width:${ticked / ck.length * 100}%"></i></div></div>${ic('chev')}</a>` : ''}
    <div class="sec"><h3>העבודה של היום</h3><a href="#sprays" class="muted">כל ימי הריסוס</a></div>
    ${todays.length ? `<div class="grid">${todays.map(jobCard).join('')}</div>` : `<div class="empty">${ic('drone')}<b>אין יום ריסוס מתוכנן להיום</b><button class="btn pri" data-new>${ic('plus')}תכנון יום ריסוס</button></div>`}
    ${others.length ? `<div class="card alerts" style="margin-top:10px">${others.map(o => `<a href="#" data-k="${o.k}" data-id="${esc(o.id)}"><span class="ico b">${ic(o.i)}</span><span>${esc(o.t)}</span>${ic('chev', 'chev')}</a>`).join('')}</div>` : ''}
    ${closed ? `<a class="muted" href="#closes" style="display:block;margin-top:8px">✓ סגרת את היום ב-${esc(closed.at)}</a>` : ''}
    ${myTmr.length ? `<div class="card tmr" style="margin-top:10px"><b>${ic('cal')} העבודה שלך מחר</b>${myTmr.map(s => `<div>${[s.time, s.grower].filter(Boolean).map(esc).join(' · ') || 'יום ריסוס'} · ${sprayFields(s).length} חלקות · ${fmtN(sprayDunam(s), 0)} ד׳${s.drones.length ? `<div class="muted">רחפנים: ${s.drones.map(esc).join(', ')}${s.remotes.length ? ' · שלטים: ' + s.remotes.map(esc).join(', ') : ''}</div>` : ''}</div>`).join('')}${airOn(tmr).length ? `<div class="muted">⚠ סגירה אווירית: ${airOn(tmr).map(a => esc(a.title)).join(', ')}</div>` : ''}</div>`
      : tomorrow.length ? `<div class="muted" style="margin-top:8px">מחר: ${tomorrow.map(x => esc(sprayTitle(x))).join(' · ')}</div>` : ''}
    ${pushAsk ? `<div class="card pushb">${ic('bell')}<div class="sp"><b>תזכורת ערב לפני יום עבודה</b><small>התראה לטלפון: אילו שטחים, באיזו שעה ועם אילו רחפנים</small></div><button class="btn pri sm" data-push>הפעלה</button><button class="icon" data-pushno aria-label="לא עכשיו">${ic('x')}</button></div>` : ''}
    <div class="sec"><h3>פעולות מהירות</h3></div>
    <div class="qa">
      <button data-new>${ic('drone')}יום ריסוס<small>תכנון או תיעוד</small></button>
      <button data-fault class="warn">${ic('wrench')}דיווח תקלה<small>עם תמונה</small></button>
      <button data-mark>${ic('check')}סימון במפה<small>✓ על שטח שרוסס</small></button>
      <button data-shift>${ic(onShift ? 'stop' : 'play')}${onShift ? 'יציאה ממשמרת' : 'כניסה למשמרת'}<small>${onShift ? 'במשמרת מ-' + esc(onShift.start) : who ? esc(who) : 'בחרו עובד'}</small></button>
    </div>
    <div class="sec"><h3>מזג אוויר ורוח</h3></div>
    <div id="wxBox" class="wxwrap">${wxHtml(wxd)}</div>
    <div class="sec"><h3>התקדמות השבוע</h3><a href="#map" class="muted">למפה</a></div>
    <a class="card progress" href="#map" style="text-decoration:none;color:inherit">
      ${L0 ? `<div class="muted">${esc(L0.name)}</div><div class="nums"><b>${fmtN(done, 0)}</b><span class="muted">מתוך ${fmtN(tot, 0)} דונם · ${pct}%</span></div><div class="bar"><i style="width:${pct}%"></i></div>
      <div class="muted">${fs.filter(f => f.status === 'בוצע').length} חלקות בוצעו · ${fs.filter(f => f.status === 'ממתין').length} ממתינות${fs.some(f => f.status === 'נדחה') ? ' · ' + fs.filter(f => f.status === 'נדחה').length + ' נדחו' : ''}</div>`
      : `<b>עוד לא הועלתה מפה שבועית</b><span class="muted">לחצו כדי להעלות קובץ KML</span>`}
    </a>
    <div class="sec"><h3>דורש תשומת לב</h3></div>
    <div class="card alerts">${alerts.length ? alerts.slice(0, 8).map(a => `<a href="${a.h}"><span class="ico ${a.c}">${ic(a.i)}</span><span style="flex:1"><b>${esc(a.t)}</b><div class="muted clip" style="-webkit-line-clamp:1">${esc(a.s || '')}</div></span>${ic('chev', 'chev')}</a>`).join('') + (alerts.length > 8 ? `<div class="muted" style="padding-top:8px">ועוד ${alerts.length - 8}</div>` : '')
      : `<div class="row" style="padding:6px 0"><span class="ico" style="background:var(--green-l);color:var(--green-d)">${ic('check')}</span><b>הכל תקין</b></div>`}</div>`;
  v.onclick = e => {
    if (remClick(e)) return;
    const t = e.target.closest('[data-new],[data-fault],[data-mark],[data-shift],[data-open],[data-finish],[data-k],[data-close],[data-openmap],[data-shot],[data-week]'); if (!t) return; const d = t.dataset;
    if ('week' in d) { UI.mapDay = false; return; }
    if ('shot' in d) { UI.mapDay = true; UI.shotNow = true; MapV.fitted = null; location.hash = 'map'; return; }
    if ('close' in d) { e.preventDefault(); return openClose(closed ? {...closed} : {}); }
    if ('openmap' in d) { UI.mapDay = true; MapV.fitted = null; location.hash = 'map'; return; }
    if ('new' in d) openSpray();
    else if ('fault' in d) openFault();
    else if ('mark' in d) { MapV.quick = true; UI.mapDay = !!dayFs.length; MapV.fitted = null; location.hash = 'map'; }
    else if ('shift' in d) { if (!who) location.hash = 'check'; else if (onShift && !closed) openClose(); else shiftToggle(who); }
    else if (d.open) openSpray(DB.get('sprays', d.open));
    else if (d.finish) finishSpray(DB.get('sprays', d.finish));
    else if (d.k) { e.preventDefault(); openForm(d.k, {...DB.get(d.k, d.id)}); }
  };
  if ($('.pushb', v)) bindPush($('.pushb', v));
  miniMap(mapFs, air, lfs.filter(f => !isPlot(f)));
  if (!homeWeather.busy) { homeWeather.busy = true; homeWeather().then(d => { const b = $('#wxBox'); if (b) b.innerHTML = wxHtml(d); }).catch(() => {}).finally(() => { homeWeather.busy = false; }); }
};

/* ================= install as an app ================= */
const Inst = {
  prompt: null,
  standalone: () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  ios: () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  dismissed: () => { try { return +localStorage.getItem('agri.instNo') > Date.now(); } catch { return false; } },
};
addEventListener('beforeinstallprompt', e => { e.preventDefault(); Inst.prompt = e; if (['home', 'install'].includes(route())) render(); });
addEventListener('appinstalled', () => { Inst.prompt = null; toast('האפליקציה הותקנה במסך הבית'); render(); });
async function doInstall() {
  if (Inst.prompt) { Inst.prompt.prompt(); const r = await Inst.prompt.userChoice; Inst.prompt = null; if (r.outcome === 'accepted') toast('מתקין…'); render(); }
  else location.hash = 'install';
}
const installBanner = () => Inst.standalone() || Inst.dismissed() ? '' : `
  <div class="instb">${ic('download')}<div class="sp"><b>להתקין כאפליקציה?</b><small>אייקון במסך הבית, מסך מלא ועבודה בלי קליטה</small></div>
    <button class="btn pri sm" data-inst>התקנה</button><button class="icon" data-instno aria-label="לא עכשיו">${ic('x')}</button></div>`;
document.addEventListener('click', e => {
  if (e.target.closest('[data-inst]')) doInstall();
  if (e.target.closest('[data-instno]')) { localStorage.setItem('agri.instNo', Date.now() + 14 * 864e5); render(); }
});
ROUTES.install = 'התקנה כאפליקציה';
VIEWS.install = v => {
  const ios = Inst.ios(), safari = ios && !/crios|fxios|edgios/i.test(navigator.userAgent);
  const step = (n, t, s) => `<li><span class="num">${n}</span><div><b>${t}</b>${s ? `<small>${s}</small>` : ''}</div></li>`;
  v.innerHTML = Inst.standalone() ? `<div class="empty">${ic('check')}<b>האפליקציה כבר מותקנת ופתוחה ממסך הבית</b><a class="btn pri" href="#home">למסך היום</a></div>` : `
    <div class="hero"><b style="font-size:24px">התקנה כאפליקציה</b><span>אחרי ההתקנה נוצר אייקון "ריסוס" במסך הבית. האפליקציה נפתחת במסך מלא, עובדת גם בלי קליטה ומתעדכנת לבד.</span></div>
    ${Inst.prompt ? `<button class="btn pri" data-inst style="width:100%;min-height:60px;font-size:18px">${ic('download')}התקנה עכשיו</button>` : ''}
    <div class="grid" style="margin-top:14px">
      <div class="card ${ios ? 'hl' : ''}"><h3>אייפון / אייפד</h3><ol class="steps2">
        ${safari ? '' : step('!', 'לפתוח את הקישור ב-Safari', 'בדפדפן אחר האפשרות עלולה לא להופיע')}
        ${step(1, `ללחוץ על כפתור השיתוף ${ic('share', 'inl')}`, 'בשורה התחתונה של Safari. אם לא רואים, לגלול קצת למעלה')}
        ${step(2, `לגלול ולבחור "הוסף למסך הבית" ${ic('addbox', 'inl')}`, 'אם לא מופיע: "ערוך פעולות" ולהוסיף')}
        ${step(3, 'ללחוץ "הוסף" למעלה', 'האייקון "ריסוס" יופיע במסך הבית')}
      </ol></div>
      <div class="card ${!ios ? 'hl' : ''}"><h3>אנדרואיד</h3><ol class="steps2">
        ${step(1, 'לפתוח את הקישור ב-Chrome')}
        ${step(2, 'ללחוץ על ⋮ למעלה', '')}
        ${step(3, '"התקנת אפליקציה" או "הוספה למסך הבית"', 'ואז "התקנה"')}
      </ol></div>
    </div>
    <div class="card" style="margin-top:14px"><h3>הקישור לשליחה לעובדים</h3><div class="row"><code class="sp" dir="ltr">${esc(location.origin + location.pathname)}</code><button class="btn sm" data-copy>העתקה</button></div></div>`;
  v.onclick = async e => { if (e.target.closest('[data-copy]')) { try { await navigator.clipboard.writeText(location.origin + location.pathname); toast('הקישור הועתק'); } catch { toast('לא ניתן להעתיק'); } } };
};

/* ================= updates & shortcuts ================= */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then(reg => {
    const ask = w => w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) toast('גרסה חדשה זמינה', () => location.reload(), 'רענון'); });
    if (reg.waiting && navigator.serviceWorker.controller) toast('גרסה חדשה זמינה', () => location.reload(), 'רענון');
    reg.addEventListener('updatefound', () => ask(reg.installing));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
}
{ const a = new URLSearchParams(location.search).get('a');
  if (a) { history.replaceState(null, '', location.pathname + location.hash); setTimeout(() => a === 'spray' ? openSpray() : a === 'fault' ? openFault() : 0, 300); } }

/* ================= go ================= */
function afterLogin() {
  Auth.state = 'ok';
  Sync.start().then(() => {
    Push.refresh();
    if (Auth.member && me() && !workerOpts().includes(me())) DB.put('workers', {name: me()}, true);
    Auth.refreshList();
  });
  if (needCheck() && route() !== 'check') location.hash = 'check';
  render(true);
}
render(true);
Auth.boot().then(ok => ok ? afterLogin() : render(true));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (Auth.state === 'pending') Auth.boot().then(ok => ok ? afterLogin() : render());
  else if (!Auth.need()) { Auth.refreshList(); if (needCheck() && route() !== 'check') location.hash = 'check'; }
});

}
