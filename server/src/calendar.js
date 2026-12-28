// Calendar sources that need no Microsoft admin consent:
//  1. macOS Calendar store (EventKit): any Exchange/Outlook/Google account added in System Settings > Internet Accounts
//  2. An Outlook "publish calendar" ICS link (Outlook web > Settings > Calendar > Shared calendars > Publish)
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { OM_AUDIO } from './config.js';
import { db } from './db.js';
import { job } from './jobs.js';

const require = createRequire(import.meta.url);
const ical = require('node-ical');

const JOIN_RE = /(https:\/\/(?:teams\.microsoft\.com\/l\/meetup-join|teams\.live\.com\/meet|[\w.-]*zoom\.us\/(?:j|my|w)\/|meet\.google\.com\/|app\.slack\.com\/huddle|[\w.-]*webex\.com\/)(?:[^\s"<>)\]]*[^\s"<>)\].,;:!?'])?)/i;
export const findJoinUrl = (...texts) => texts.map((t) => (t || '').match(JOIN_RE)?.[1]).find(Boolean) || '';

// EKParticipantType: 0 unknown, 1 person, 2 room, 3 resource, 4 group
const normAttendee = (a) => ({ name: text(a.name), email: text(a.email).toLowerCase(), status: a.status, room: a.type === 2 || a.type === 3 });

export function eventKit(days) {
  return new Promise((resolve) => {
    execFile(OM_AUDIO, ['calendar', String(days)], { timeout: 60000, maxBuffer: 64 << 20 }, (err, out) => {
      if (err) return resolve({ granted: false, events: [], error: err.message });
      try { resolve(JSON.parse(out)); } catch { resolve({ granted: false, events: [] }); }
    });
  });
}

async function ics(url, days) {
  return icsEvents(await ical.async.fromURL(url), days);
}

// node-ical data -> events in [now - 1 day, now + days], recurring ones expanded
export function icsEvents(data, days, now = Date.now()) {
  const from = now - 86400e3, to = now + days * 86400e3;
  const out = [];
  for (const base of Object.values(data)) {
    if (base.type !== 'VEVENT') continue;
    const dur = new Date(base.end) - new Date(base.start);
    const starts = base.rrule ? base.rrule.between(new Date(from), new Date(to), true) : [new Date(base.start)];
    for (let s of starts) {
      const key = s.toISOString();
      if (base.rrule && base.exdate?.[key]) continue;  // cancelled occurrence
      const e = (base.rrule && base.recurrences?.[key]) || base;  // moved/edited occurrence
      if (e !== base) s = new Date(e.start);
      if (s < from || s > to) continue;
      const end = e !== base ? new Date(e.end) : new Date(+s + dur);
      const atts = [].concat(e.attendee || base.attendee || []).map((a) => ({ name: a.params?.CN || '', email: String(a.val || '').replace(/^mailto:/i, ''), type: a.params?.CUTYPE === 'ROOM' ? 2 : 1 }));
      out.push({ id: `${base.uid}:${key}`, title: e.summary || '', start: s.toISOString(), end: end.toISOString(),
        allDay: e.datetype === 'date', location: e.location || base.location || '', notes: e.description || base.description || '', url: e.url || base.url || '',
        organizer: (e.organizer || base.organizer)?.params?.CN || '', attendees: atts, account: 'ICS' });
    }
  }
  return out;
}

// 3. Outlook through Claude's Microsoft 365 connector (already approved in many tenants).
//    Read-only; ~$0.01 per sync with Haiku.
function outlookViaClaude(days) {
  const until = new Date(Date.now() + days * 86400e3).toISOString().slice(0, 10);
  const prompt = `Use outlook_calendar_search to list ALL my calendar events from yesterday until ${until} (page through results if needed).
Return ONLY a JSON array, no prose: [{"id","title","start","end","allDay","location","organizer","attendees":[{"name","email","room":bool}],"join_url","notes"}].
start/end as ISO 8601 with offset. notes = first 300 chars of the body. join_url = Teams/Zoom link if present.`;
  return new Promise((resolve, reject) => {
    execFile('claude', ['-p', prompt, '--model', 'haiku', '--output-format', 'json', '--max-turns', '12', '--no-session-persistence',
      '--disable-slash-commands', '--setting-sources', '', '--system-prompt', 'You fetch calendar data with the provided tool and output JSON only.',
      '--allowedTools', 'mcp__claude_ai_Microsoft_365__outlook_calendar_search'], { timeout: 300000, maxBuffer: 32 << 20 }, (err, out) => {
      // claude's JSON result holds the real reason (spend limit, not signed in); err.message is mostly the echoed command
      let why = '';
      try { why = JSON.parse(out).result; } catch {}
      if (err) return reject(new Error(`Outlook via Claude: ${why || err.message.slice(0, 200)}`));
      try {
        const r = JSON.parse(out).result;
        const arr = JSON.parse((r.match(/\[[\s\S]*\]/) || ['[]'])[0]);
        resolve(arr.map((e) => ({ ...e, id: e.id || `${e.title}|${e.start}`, url: e.join_url || '',
          allDay: e.allDay || Date.parse(e.end) - Date.parse(e.start) >= 23 * 3600e3,
          attendees: (e.attendees || []).map((a) => ({ ...a, type: a.room ? 2 : 1 })), account: 'Outlook' })));
      } catch (e) { reject(new Error(`Outlook via Claude: bad response`)); }
    });
  });
}

// persisted so an app restart doesn't re-run the slow Outlook sync
const lastOutlookAt = () => Number(db.prepare("SELECT value FROM settings WHERE key = 'outlook:last'").get()?.value || 0);
const keepOutlook = (events) => {
  for (const e of db.prepare("SELECT * FROM events WHERE source = 'outlook'").all()) events.push({ ...parseEvent(e), allDay: !!e.all_day, url: e.join_url, source: 'outlook' });
};
// Claude sometimes returns { name, email } or { displayName } where a string belongs
const text = (v) => (v == null ? '' : typeof v === 'object' ? String(v.name || v.displayName || v.email || v.address || '') : String(v));

export async function syncCalendar(settings, days = 21, { force = false } = {}) {
  const events = [];
  const status = { eventkit: false, ics: false, outlook: false, errors: [] };
  const ek = await eventKit(days);
  if (ek.granted) { status.eventkit = true; events.push(...ek.events.filter((e) => !settings.hiddenCalendars?.includes(`${e.account}/${e.calendar}`)).map((e) => ({ ...e, source: 'eventkit' }))); }
  else if (ek.error) status.errors.push(`Calendar access: ${ek.error}`);
  if (settings.outlookViaClaude && (force || Date.now() - lastOutlookAt() > 55 * 60e3)) {
    try {
      events.push(...(await job('outlook', 'Syncing Outlook', () => outlookViaClaude(Math.min(days, 14)))).map((e) => ({ ...e, source: 'outlook' })));
      status.outlook = true;
      db.prepare("INSERT INTO settings(key, value) VALUES('outlook:last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(Date.now()));
    } catch (e) { status.errors.push(e.message); keepOutlook(events); }  // a failed refresh must not wipe what we have
  } else if (settings.outlookViaClaude) { status.outlook = true; keepOutlook(events); }
  if (settings.icsUrl) {
    try { events.push(...(await ics(settings.icsUrl, days)).map((e) => ({ ...e, source: 'ics' }))); status.ics = true; }
    catch (e) { status.errors.push(`ICS: ${e.message}`); }
  }
  const up = db.prepare(`INSERT INTO events(id, title, start, end, all_day, location, join_url, attendees, notes, organizer, account, source)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, start=excluded.start, end=excluded.end,
    all_day=excluded.all_day, location=excluded.location, join_url=excluded.join_url, attendees=excluded.attendees,
    notes=excluded.notes, organizer=excluded.organizer, account=excluded.account, source=excluded.source`);
  const seen = new Set();
  for (const e of events) {
    if (/^(canceled|cancelled|בוטל)[:\s]/i.test(e.title || '')) continue;
    e.start = new Date(e.start).toISOString();  // store UTC so string comparison sorts correctly
    e.end = new Date(e.end).toISOString();
    const key = `${e.title}|${e.start}`;  // same meeting from both sources
    if (seen.has(key)) continue;
    seen.add(key);
    for (const k of ['id', 'title', 'location', 'url', 'notes', 'organizer', 'account']) e[k] = text(e[k]);
    up.run(e.id, e.title, e.start, e.end, e.allDay ? 1 : 0, e.location, findJoinUrl(e.url, e.location, e.notes),
      JSON.stringify((e.attendees || []).map(normAttendee)), e.notes.slice(0, 4000), e.organizer, e.account, e.source);
  }
  if (events.length || ek.granted) {  // granted with nothing left = every calendar hidden: clear them
    const from = new Date(Date.now() - 86400e3).toISOString();
    const ids = [...events.map((e) => e.id)];
    db.prepare(`DELETE FROM events WHERE start >= ? AND id NOT IN (${ids.map(() => '?').join(',')})`).run(from, ...ids);
  }
  return { ...status, count: seen.size };
}

export const parseEvent = (e) => e && { ...e, all_day: !!e.all_day, attendees: JSON.parse(e.attendees || '[]') };

export function listEvents(fromIso, toIso) {
  return db.prepare('SELECT * FROM events WHERE end >= ? AND start <= ? AND all_day = 0 ORDER BY start').all(fromIso, toIso).map(parseEvent);
}

// The calendar event happening now (with a little slack), used to name a recording.
export function currentEvent(at = new Date()) {
  const from = new Date(+at - 10 * 60e3).toISOString(), to = new Date(+at + 10 * 60e3).toISOString();
  const evs = db.prepare('SELECT * FROM events WHERE start <= ? AND end >= ? AND all_day = 0 ORDER BY start DESC').all(to, from).map(parseEvent);
  // personal blocks ("Get dressed", focus time) have no other people and no call link: not a meeting
  const real = evs.filter((e) => e.join_url || (e.attendees || []).filter((a) => !a.room).length > 1);
  return real.find((e) => e.join_url) || real[0] || null;
}
