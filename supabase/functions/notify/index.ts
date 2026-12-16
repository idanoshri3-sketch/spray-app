// Supabase Edge Function "notify": evening reminder to each pilot who works tomorrow.
// Called every hour by pg_cron. Sends at the hour set in the app (default 19:00 Israel time),
// and again until midnight only if that pilot's day changed.
// Body: {} (scheduled) | {now: true} (send now to everyone working tomorrow) | {test: "worker name"}
//       | {action: 'reset', user_id, password} (manager resets a user's password)
// Manual calls need the logged-in user's token (Authorization header) and an approved member.
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const APP = 'https://idanoshri3-sketch.github.io/spray-app/';
const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
webpush.setVapidDetails(APP, Deno.env.get('VAPID_PUBLIC_KEY')!, Deno.env.get('VAPID_PRIVATE_KEY')!);
const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, apikey, authorization'};

const TZ = 'Asia/Jerusalem';
export function local(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'})
    .formatToParts(d).map(x => [x.type, x.value]));
  return {date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour};
}
const addDay = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// deno-lint-ignore no-explicit-any
type Rec = Record<string, any>;
const T = {
  he: {title: 'העבודה של מחר', update: 'עדכון לעבודה של מחר', test: 'בדיקת התראות', ok: 'ההתראות עובדות ✓', none: 'אין לך יום ריסוס מחר',
       fields: 'חלקות', du: 'ד׳', drones: 'רחפנים', remotes: 'שלטים', vehicle: 'רכב', air: 'סגירה אווירית', rem: 'תזכורות', hand: 'מהמטיס הקודם', more: 'ועוד',
       days: ['א׳','ב׳','ג׳','ד׳','ה׳','ו׳','ש׳'], dayW: 'יום'},
  en: {title: "Tomorrow's work", update: "Update: tomorrow's work", test: 'Notification test', ok: 'Notifications work ✓', none: 'No spray day for you tomorrow',
       fields: 'Plots', du: 'du', drones: 'Drones', remotes: 'Remotes', vehicle: 'Vehicle', air: 'Airspace closure', rem: 'reminders', hand: 'From the last pilot', more: 'more',
       days: ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'], dayW: ''},
};

// Message for one worker on date D. Pure function so it can be tested without a server.
export function buildBody(worker: string, D: string, data: {sprays: Rec[], fields: Rec, airspace: Rec[], reminders: Rec[], closes?: Rec[]}, lang: 'he' | 'en') {
  const t = T[lang];
  const mine = data.sprays.filter(s => s.date === D && s.status !== 'בוטל' && !s.deleted && (s.workers || []).includes(worker))
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  if (!mine.length) return '';
  const wd = new Date(D + 'T12:00:00Z').getUTCDay(), [y, m, d] = D.split('-');
  const lines = [`${t.dayW ? t.dayW + ' ' : ''}${t.days[wd]} ${+d}.${+m}`];
  for (const s of mine) {
    const fs = (s.fieldIds || []).map((id: string) => data.fields[id]).filter((f: Rec) => f && !f.deleted);
    const dun = s.dunam !== '' && s.dunam != null ? +s.dunam : fs.reduce((a: number, f: Rec) => a + (f.area || 0), 0);
    lines.push([s.time, s.grower].filter(Boolean).join(' · ') || '—');
    if (fs.length) lines.push(`${t.fields}: ${fs.slice(0, 8).map((f: Rec) => f.name).join(', ')}${fs.length > 8 ? ` ${t.more} ${fs.length - 8}` : ''}${dun ? ` (${Math.round(dun)} ${t.du})` : ''}`);
    else if (s.areasNote || dun) lines.push([s.areasNote, dun ? `${Math.round(dun)} ${t.du}` : ''].filter(Boolean).join(' · '));
    const eq = [[t.drones, s.drones], [t.remotes, s.remotes], [t.vehicle, s.vehicles]].filter(([, v]) => v?.length).map(([l, v]) => `${l}: ${v.join(', ')}`);
    if (eq.length) lines.push(eq.join(' · '));
  }
  for (const a of data.airspace.filter(a => !a.deleted && a.from <= D && (a.to || a.from) >= D))
    lines.push(`⚠ ${t.air}: ${a.title}${a.start || a.end ? ` ${a.start || ''}–${a.end || ''}` : ''}`);
  const r = data.reminders.filter(r => !r.deleted && r.status !== 'בוצעה' && r.date <= D && (!r.who || r.who === 'כולם' || r.who === worker)).length;
  if (r) lines.push(`📌 ${r} ${t.rem}`);
  // Latest handover note from another pilot in the 4 days before D (same rule as the app's Today card).
  const h = (data.closes || []).filter(c => !c.deleted && c.handover && c.date < D && c.date >= addDay(D, -4) && c.worker !== worker)
    .sort((a, b) => (b.date + (b.updated_at || '')).localeCompare(a.date + (a.updated_at || '')))[0];
  if (h) { const x = String(h.handover).replace(/\s+/g, ' ').trim(); lines.push(`💬 ${t.hand}${h.worker ? ` (${h.worker})` : ''}: ${x.length > 140 ? x.slice(0, 140) + '…' : x}`); }
  void y;
  return lines.join('\n');
}

// Evening check of TODAY for one worker: day not closed and/or plots not done. '' when all is finished.
const TO = {he: {title: 'היום לא הושלם', notClosed: 'עוד לא נסגר היום', open: 'חלקות לא סומנו כבוצעו'},
            en: {title: "Today isn't finished", notClosed: 'The day is not closed yet', open: 'plots not marked done'}};
export function buildOpen(worker: string, T0: string, data: {sprays: Rec[], fields: Rec, closes: Rec[]}, lang: 'he' | 'en') {
  const t = TO[lang], day = data.sprays.filter(s => s.date === T0 && s.status !== 'בוטל' && !s.deleted && (s.workers || []).includes(worker));
  if (!day.length) return '';
  const later = data.sprays.filter(s => s.date > T0 && s.status !== 'בוטל' && !s.deleted);
  const closed = data.closes.some(c => !c.deleted && c.worker === worker && c.date === T0);
  const ids = [...new Set(day.flatMap(s => s.fieldIds || []))];
  const open = ids.map(id => data.fields[id]).filter((f: Rec) => f && !f.deleted && f.status !== 'בוצע' && !later.some(s => (s.fieldIds || []).includes(f.id)));
  const L: string[] = [];
  if (!closed) L.push(t.notClosed);
  if (open.length) L.push(`${open.length} ${t.open}: ${open.slice(0, 6).map((f: Rec) => f.name).join(', ')}${open.length > 6 ? '…' : ''}`);
  return L.join('\n');
}

async function load(kinds: string[]) {
  const out: Rec[] = [];
  for (let from = 0; ; from += 1000) {
    const {data, error} = await sb.from('items').select('kind,data').in('kind', kinds).range(from, from + 999);
    if (error) throw error;
    out.push(...data); if (data.length < 1000) break;
  }
  return out;
}
const put = (kind: string, rec: Rec) => sb.from('items').upsert({id: `${kind}:${rec.id}`, kind, data: rec, updated_at: rec.updated_at});

Deno.serve(async req => {
  try { return await handle(req); } catch (e) {
    const m = e instanceof Error ? e.message : JSON.stringify(e);
    console.error(m); return Response.json({error: m}, {status: 500, headers: cors});
  }
});
async function handle(req: Request) {
  if (req.method === 'OPTIONS') return new Response('ok', {headers: cors});
  let body: Rec = {}; try { body = await req.json(); } catch { /* scheduled call */ }
  if (body.test || body.now || body.action) { // manual calls: approved app users only
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
    const {data: u} = await sb.auth.getUser(jwt);
    const {data: m} = u?.user ? await sb.from('members').select('approved,role').eq('id', u.user.id).maybeSingle() : {data: null};
    if (!m?.approved) return Response.json({error: 'not allowed'}, {status: 403, headers: cors});
    if (body.action === 'reset') {
      if (m.role !== 'manager') return Response.json({error: 'managers only'}, {status: 403, headers: cors});
      if (String(body.password || '').length < 6) return Response.json({error: 'password too short'}, {status: 400, headers: cors});
      const {error} = await sb.auth.admin.updateUserById(String(body.user_id), {password: String(body.password)});
      return Response.json(error ? {error: error.message} : {ok: true}, {status: error ? 400 : 200, headers: cors});
    }
  }
  const now = local(), D = addDay(now.date, 1);
  const rows = await load(['sprays', 'push', 'airspace', 'reminders', 'config', 'pushlog', 'closes']);
  const by = (k: string) => rows.filter(r => r.kind === k).map(r => r.data).filter(d => !d.deleted);
  const hour = +(by('config').find(c => c.id === 'push')?.hour ?? 19);
  if (!body.now && !body.test && now.hour < hour) return Response.json({skipped: 'before ' + hour, now}, {headers: cors});
  const allSp = by('sprays'), sprays = allSp.filter(s => s.date === D), todaySp = allSp.filter(s => s.date === now.date);
  const ids = [...new Set([...sprays, ...todaySp].flatMap(s => s.fieldIds || []))];
  const fields: Rec = {};
  for (let i = 0; i < ids.length; i += 200) {
    const {data} = await sb.from('items').select('data').in('id', ids.slice(i, i + 200).map(x => 'fields:' + x));
    for (const r of data || []) fields[r.data.id] = r.data;
  }
  const data = {sprays, fields, airspace: by('airspace'), reminders: by('reminders'), closes: by('closes')};
  const log: Rec = by('pushlog').find(l => l.id === D) || {id: D, date: D, sent: {}, created_at: new Date().toISOString()};
  const subs = by('push');
  const workers = body.test ? [String(body.test)] : [...new Set(sprays.flatMap(s => s.workers || []))];
  const result: Rec = {date: D, sent: [], same: [], noDevice: []};
  for (const w of workers) {
    const mySubs = subs.filter(s => s.worker === w);
    if (!mySubs.length) { result.noDevice.push(w); continue; }
    for (const lang of ['he', 'en'] as const) {
      const group = mySubs.filter(s => (s.lang === 'en' ? 'en' : 'he') === lang); if (!group.length) continue;
      const t = T[lang], text = buildBody(w, D, data, lang), key = w + '|' + lang;
      let title = t.title;
      if (body.test) title = t.test;
      else if (!text) continue;
      else if (log.sent[key] === text && !body.now) { result.same.push(w); continue; }
      else if (log.sent[key]) title = t.update;
      const msg = body.test ? (text ? t.ok + '\n\n' + text : `${t.ok}\n${t.none}`) : text;
      for (const s of group) {
        try {
          await webpush.sendNotification(s.sub, JSON.stringify({title, body: msg, url: APP + '#home', tag: 'tomorrow-' + D}), {TTL: 12 * 3600});
          result.sent.push(w);
        } catch (e) {
          const code = (e as Rec).statusCode;
          if (code === 404 || code === 410) await put('push', {...s, deleted: true, updated_at: new Date().toISOString()});
          else result.error = String((e as Rec).body || e);
        }
      }
      if (!body.test) log.sent[key] = text;
    }
  }
  if (!body.test) { log.updated_at = new Date().toISOString(); await put('pushlog', log); }
  // once per evening: tell each of today's pilots if the day is not finished
  if (!body.test && !body.now) {
    const olog: Rec = by('pushlog').find(l => l.id === 'open-' + now.date) || {id: 'open-' + now.date, date: now.date, sent: {}, created_at: new Date().toISOString()};
    const od = {sprays: allSp, fields, closes: by('closes')}; result.open = [];
    for (const w of [...new Set(todaySp.flatMap(s => s.workers || []))]) {
      if (olog.sent[w]) continue;
      const mySubs = subs.filter(s => s.worker === w); let any = false;
      for (const s of mySubs) {
        const lang = s.lang === 'en' ? 'en' : 'he', text = buildOpen(w, now.date, od, lang); if (!text) continue;
        try { await webpush.sendNotification(s.sub, JSON.stringify({title: TO[lang].title, body: text, url: APP + '#home', tag: 'open-' + now.date}), {TTL: 6 * 3600}); any = true; }
        catch (e) { const code = (e as Rec).statusCode; if (code === 404 || code === 410) await put('push', {...s, deleted: true, updated_at: new Date().toISOString()}); }
      }
      if (any) { olog.sent[w] = 1; result.open.push(w); }
    }
    if (result.open.length) { olog.updated_at = new Date().toISOString(); await put('pushlog', olog); }
  }
  return Response.json(result, {headers: cors});
}
