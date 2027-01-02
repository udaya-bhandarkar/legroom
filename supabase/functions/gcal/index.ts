// Keeps Legroom and a "Legroom" calendar in the person's Google account the same, and reads their main calendar.
// Any more Google accounts they connect are only read.
// Turn "Verify JWT" off: the database calls this every five minutes, and everything else is checked here instead.
// Needs one secret, GOOGLE_CLIENT_SECRET, from the same Google Cloud client that signs people in.
import { GOOGLE_CAL, type Happening } from '../../../src/google.ts'
import { clock, isTimed, reminders, shift, tasks, write, type Reminder, type Task } from '../../../src/model.ts'
import { take, empty, type Item, type Items, type Row } from '../../../src/sync.ts'
import { moment, wall, ZONE } from '../../../src/uk.ts'

// ---------- keeping the two the same ----------
/** What both sides hold. Without `start` it lasts all day. */
export type Plain = { title: string; date: string; start?: number; len?: number; note: string }
export type Link = { item: string; event: string; mine: Plain; theirs: Plain }
type When = { date?: string; dateTime?: string }
export type GEvent = { id: string; status?: string; summary?: string; description?: string; location?: string; start: When; end: When; updated?: string; recurringEventId?: string }
export type Store = {
  items(): Promise<Items>
  links(): Promise<Link[]>
  save(changes: Item[], list: Reminder[]): Promise<unknown>
  link(set: Link[], drop: string[]): Promise<unknown>
}
/** The Legroom calendar. `get` gives nothing for an event that has been deleted. */
export type Google = {
  list(from: number, to: number): Promise<GEvent[]>
  get(id: string): Promise<GEvent | null>
  /** Makes an event, or puts back a deleted one with the same id. */
  make(id: string, body: object): Promise<GEvent>
  change(id: string, body: object): Promise<GEvent>
  remove(id: string): Promise<unknown>
}

/** Days kept in step: a week back and a year on. Things that repeat are only worked out 30 days ahead, like reminders. */
const BACK = 7, AHEAD = 365, REPEATS = 30
/** The most changes sent to Google in one go, to stay inside the function's time. The next run carries on. */
const MOST = 150

const fromTask = (t: Task): Plain => ({ title: t.title, date: t.date, ...isTimed(t) ? { start: t.start, len: t.len } : {}, note: t.note ?? '' })
/** Google's own editor turns notes into a web page. */
const plainText = (s: string) => !/<\/?(br|p|b|i|u|a|ul|ol|li|span|div|html-blob)\b[^>]*>/i.test(s) ? s
  : s.replace(/<(br|\/p|\/li|\/div)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim()
export function fromEvent(e: GEvent): Plain {
  const rest = { title: e.summary?.trim().slice(0, 500) || '(No title)', note: plainText(e.description ?? '').slice(0, 2000) }
  if (e.start.date) return { ...rest, date: e.start.date }
  const s = Date.parse(e.start.dateTime!), { date, minute: start } = wall(s)
  // A planner entry stays inside its day.
  return { ...rest, date, start, len: Math.min(1440 - start, Math.round((Date.parse(e.end.dateTime!) - s) / 6e4) || 15) }
}
const times = ({ date, start, len }: Plain) => {
  if (start === undefined) return { start: { date, dateTime: null, timeZone: null }, end: { date: shift(date, 1), dateTime: null, timeZone: null } }
  const at = (m: number) => ({ date: null, dateTime: `${shift(date, Math.floor(m / 1440))}T${clock(m % 1440).padStart(5, '0')}:00`, timeZone: ZONE })
  return { start: at(start), end: at(start + len!) }
}
/** The parts that change on their own, so a new title here and a new time there are both kept. */
const PARTS = [
  { same: (a: Plain, b: Plain) => a.title === b.title, copy: (a: Plain, b: Plain): Plain => ({ ...a, title: b.title }), body: (p: Plain) => ({ summary: p.title }) },
  { same: (a: Plain, b: Plain) => a.date === b.date && a.start === b.start && a.len === b.len, copy: (a: Plain, b: Plain): Plain => ({ title: a.title, note: a.note, date: b.date, ...b.start === undefined ? {} : { start: b.start, len: b.len } }), body: times },
  { same: (a: Plain, b: Plain) => a.note === b.note, copy: (a: Plain, b: Plain): Plain => ({ ...a, note: b.note }), body: (p: Plain) => ({ description: p.note }) },
]
/** Always the same for the same thing, so a sync that is cut short never makes a second copy. */
export const eventId = async (item: string) => `legroom${[...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(item)))].slice(0, 20).map(b => b.toString(16).padStart(2, '0')).join('')}`
const find = (items: Items, id: string) => { const d = /:(\d{4}-\d\d-\d\d)$/.exec(id)?.[1] ?? ''; return tasks(items, d, d).find(t => t.id === id) }

/** Brings both sides together. `more` is set when there was too much for one go. */
export async function reconcile(store: Store, google: Google, now = Date.now()): Promise<{ sent: number; got: number; more: boolean }> {
  const today = wall(now).date, from = shift(today, -BACK), to = shift(today, AHEAD), items = await store.items(), links = await store.links()
  const near = new Map(tasks(items, from, shift(today, REPEATS)).filter(t => t.date >= from && t.date <= to).map(t => [t.id, t]))
  const events = new Map((await google.list(moment(from, 0), moment(shift(to, 1), 0))).map(e => [e.id, e]))
  const changed: Item[] = [], set: Link[] = [], drop: string[] = [], far = (p: Plain) => p.date < from || p.date > to
  let sent = 0, more = false, pos = Math.max(0, ...Object.values(items).map(i => Number(i.data.pos) || 0))
  /** Dated by when it changed in Google, so anything done here in the meantime still wins. */
  const pull = (t: Task, at = 0, deleted = false) => { for (const c of write(t)) changed.push({ ...c, deleted, at: Math.max(at, (items[c.id]?.at ?? 0) + 1) }) }
  const room = () => sent < MOST || !(more = true)

  try {
    for (const l of links) {
      let t = near.get(l.item), e: GEvent | null | undefined = events.get(l.event)
      events.delete(l.event)
      if (!t && !e && far(l.mine) && far(l.theirs)) continue
      t ??= find(items, l.item)
      e ??= await google.get(l.event)
      if (!t?.date) {
        if (e) { if (!room()) continue; await google.remove(l.event); sent++ }
        drop.push(l.item); continue
      }
      if (!e) { pull(t, 0, true); drop.push(l.item); near.delete(l.item); continue }
      const mine = fromTask(t), theirs = fromEvent(e), at = Date.parse(e.updated ?? '') || 0
      let next = mine, body = {}
      for (const p of PARTS) {
        const here = !p.same(mine, l.mine), there = !p.same(theirs, l.theirs)
        if (!here && !there || p.same(mine, theirs)) continue
        if (there && (!here || at > (items[t.id]?.at ?? items[t.of ?? '']?.at ?? 0))) next = p.copy(next, theirs)
        else body = { ...body, ...p.body(mine) }
      }
      if (Object.keys(body).length) { if (!room()) continue; e = await google.change(l.event, body); sent++ }
      if (next !== mine) pull({ ...t, title: next.title, date: next.date, start: next.start, len: next.len, note: next.note || undefined }, at)
      const agreed = { ...l, mine: next, theirs: fromEvent(e) }
      if (PARTS.some(p => !p.same(agreed.mine, l.mine) || !p.same(agreed.theirs, l.theirs))) set.push(agreed)
    }

    const known = new Set(links.map(l => l.item))
    // Only things with a time go to Google, as the list for the day has no place there.
    for (const t of near.values()) if (isTimed(t) && t.date >= today && !known.has(t.id)) {
      if (!room()) break
      const mine = fromTask(t), id = await eventId(t.id)
      const e = await google.make(id, { summary: mine.title, description: mine.note, ...times(mine), extendedProperties: { private: { legroom: t.id } }, reminders: { useDefault: false } })
      sent++; events.delete(id); set.push({ item: t.id, event: id, mine, theirs: fromEvent(e) })
    }

    // Whatever is left was made in Google.
    for (const e of events.values()) {
      const p = fromEvent(e)
      if (e.id.startsWith('legroom') || p.date < today || e.recurringEventId && p.date > shift(today, REPEATS)) continue
      const id = e.id.length < 90 ? `g${e.id}` : `g${await eventId(e.id)}`
      pull({ id, title: p.title, date: p.date, start: p.start, len: p.len, note: p.note || undefined, pos: ++pos }, Date.parse(e.updated ?? ''))
      set.push({ item: id, event: e.id, mine: p, theirs: p })
    }
  } finally {
    // What was done is remembered even if something went wrong half way.
    if (changed.length) {
      const after = { ...items, ...Object.fromEntries(changed.map(c => [c.id, c])) }
      for (let i = 0; i < changed.length; i += 200) await store.save(changed.slice(i, i + 200), reminders(after, new Date(now), today, moment))
    }
    if (set.length || drop.length) await store.link(set, drop)
  }
  return { sent, got: changed.length, more }
}

// ---------- talking to Google ----------
type Trouble = 'signin' | 'calendar' | 'setup' | 'other'
class Stuck extends Error { why: Trouble; constructor(why: Trouble, m: string) { super(m); this.why = why } }
/** Public, and the same as in src/cloud.ts. */
const CLIENT = '746298057930-0377aqp5f4pq5bj2k4f0rbr5q1ik3jho.apps.googleusercontent.com'
const SCOPES = ['https://www.googleapis.com/auth/calendar.app.created', 'https://www.googleapis.com/auth/calendar.events.owned.readonly']
type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export function googleFor(token: string, get: Fetch = fetch) {
  const api = async (method: string, path: string, body?: object) => {
    for (let go = 0; ; go++) {
      const r = await get(`https://www.googleapis.com/calendar/v3/${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
      if (r.ok) return { status: r.status, data: r.status === 204 ? null : await r.json() }
      const said = await r.text()
      if ([404, 409, 410].includes(r.status)) return { status: r.status, data: null }
      if (go < 3 && (r.status === 429 || r.status >= 500 || r.status === 403 && /rateLimitExceeded/i.test(said))) { await new Promise(f => setTimeout(f, 500 * 2 ** go)); continue }
      throw new Stuck(r.status === 401 ? 'signin' : /accessNotConfigured|SERVICE_DISABLED/.test(said) ? 'setup' : 'other', `Google ${method} ${r.status} ${said.slice(0, 300)}`)
    }
  }
  const events = async (calendar: string, from: number, to: number) => {
    const out: GEvent[] = []
    for (let page = ''; ;) {
      const q = new URLSearchParams({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: 'true', maxResults: '2500', ...page ? { pageToken: page } : {} })
      const { status, data } = await api('GET', `calendars/${encodeURIComponent(calendar)}/events?${q}`)
      // Never to be read as "every event was deleted".
      if (!data) throw new Stuck('calendar', `The calendar is gone (${status})`)
      out.push(...data.items ?? [])
      if (!(page = data.nextPageToken)) return out
    }
  }
  return {
    events,
    exists: async (calendar: string) => !!(await api('GET', `calendars/${encodeURIComponent(calendar)}`)).data,
    create: async () => (await api('POST', 'calendars', { summary: 'Legroom', description: 'Kept the same as the Legroom planner. Changes here show there too.', timeZone: ZONE })).data.id as string,
    legroom: (calendar: string): Google => {
      const at = (id = '') => `calendars/${encodeURIComponent(calendar)}/events${id && `/${encodeURIComponent(id)}`}`
      const must = ({ status, data }: { status: number; data: GEvent | null }) => data ?? (() => { throw new Stuck('other', `Google refused an event (${status})`) })()
      return {
        list: (from, to) => events(calendar, from, to),
        get: async id => { const { data } = await api('GET', at(id)); return data?.status === 'cancelled' ? null : data },
        make: async (id, body) => { const r = await api('POST', at(), { id, ...body }); return r.status === 409 ? must(await api('PUT', at(id), { ...body, status: 'confirmed' })) : must(r) },
        change: async (id, body) => must(await api('PATCH', at(id), body)),
        remove: id => api('DELETE', at(id)),
      }
    },
  }
}

/** Whose key this is. It comes straight from Google, so there is no signature to check. */
const emailIn = (token = '') => { try { return String(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))).email ?? '').toLowerCase() } catch { return '' } }

/** The person's own events, without ones they turned down. */
export const happenings = (list: (GEvent & { attendees?: { self?: boolean; responseStatus?: string }[] })[]): Happening[] => list.filter(e => e.status !== 'cancelled' && !e.attendees?.some(a => a.self && a.responseStatus === 'declined'))
  .map(e => ({ id: e.id, title: e.summary || 'Busy', start: e.start.date ?? e.start.dateTime!, end: e.end.date ?? e.end.dateTime!, ...e.location ? { where: e.location } : {} }))

// ---------- the function ----------
type Env = { url: string; anon: string; service: string; secret: string | undefined }
type Person = { user_id: string; refresh: string; calendar: string }
type More = { id: string; email: string; refresh: string }
/** The most further accounts one person can have. */
const ACCOUNTS = 10
/** Answers one request. `later` keeps work going after the answer has been sent. */
export async function handle(req: Request, { url, anon, service, secret }: Env, later: (p: Promise<unknown>) => void, get: Fetch = fetch): Promise<Response> {
  const json = (body: object, status = 200) => Response.json(body, { status, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'cache-control': 'no-store' } })
  if (req.method === 'OPTIONS') return json({})
  const db = async (method: string, path: string, body?: object, more = {}) => {
    const r = await get(`${url}/rest/v1/${path}`, { method, headers: { apikey: service, ...service.startsWith('sb_') ? {} : { authorization: `Bearer ${service}` }, 'content-type': 'application/json', ...more }, body: body && JSON.stringify(body) })
    if (!r.ok) throw Error(`${path.split('?')[0]} ${r.status} ${await r.text()}`)
    const t = await r.text(); return t ? JSON.parse(t) : null
  }
  const ask = async (form: Record<string, string>) => {
    if (!secret) throw new Stuck('setup', 'GOOGLE_CLIENT_SECRET is not set')
    const r = await get('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: CLIENT, client_secret: secret, ...form }) }), data = await r.json().catch(() => ({}))
    if (!r.ok) throw new Stuck(data.error === 'invalid_grant' ? 'signin' : data.error === 'invalid_client' ? 'setup' : 'other', `Google sign-in ${r.status} ${data.error}`)
    return data as { access_token: string; refresh_token?: string; scope?: string; id_token?: string }
  }
  const open = async (refresh: string) => googleFor((await ask({ grant_type: 'refresh_token', refresh_token: refresh })).access_token, get)
  const row = (me: string) => `planner_google?user_id=eq.${me}`
  const pages = async <T,>(path: (from: number) => string, size: number) => { const out: T[] = []; for (;;) { const p = await db('GET', path(out.length)) as T[]; out.push(...p); if (p.length < size) return out } }

  const sync = async ({ user_id: me, refresh, calendar }: Person) => {
    let trouble: Trouble | null = null, done = { sent: 0, got: 0, more: false }
    try {
      const google = await open(refresh)
      done = await reconcile({
        items: async () => {
          let l = empty()
          for (;;) {
            const rows: Row[] = await db('GET', `planner_items?select=id,kind,data,deleted,at,rev&user_id=eq.${me}&rev=gt.${l.cursor}&order=rev&limit=500`)
            if (!rows.length) return l.items
            l = { ...take(l, rows), cursor: rows[rows.length - 1].rev }
          }
        },
        links: () => pages<Link>(n => `planner_google_links?select=item,event,mine,theirs&user_id=eq.${me}&order=item&limit=500&offset=${n}`, 500),
        save: (changes, list) => db('POST', 'rpc/planner_google_save', { who: me, changes, list }),
        link: async (set, drop) => {
          for (let i = 0; i < drop.length; i += 50) await db('DELETE', `planner_google_links?user_id=eq.${me}&item=in.(${drop.slice(i, i + 50).map(d => encodeURIComponent(JSON.stringify(d))).join(',')})`)
          if (set.length) await db('POST', 'planner_google_links', set.map(l => ({ user_id: me, ...l })), { prefer: 'resolution=merge-duplicates' })
        },
      }, google.legroom(calendar))
    } catch (e) { console.error('Sync', e); trouble = e instanceof Stuck ? e.why : 'other' }
    await db('PATCH', row(me), { busy: null, trouble, ...trouble ? {} : { synced: new Date().toISOString() } })
    return { ...done, trouble }
  }

  const a = await req.json().catch(() => ({})) as Record<string, unknown>
  try {
    // Anyone may ask for this: all it does is what is already due.
    if (a.action === 'all') {
      const due = await db('POST', 'rpc/planner_google_claim', {}) as Person[]
      later((async () => { for (const p of due) await sync(p).catch(e => console.error(e)) })())
      return json({})
    }
    const who = await get(`${url}/auth/v1/user`, { headers: { apikey: anon, authorization: req.headers.get('authorization') ?? '' } })
    if (!who.ok) return json({ error: 'Sign in first' }, who.status >= 500 ? 503 : 401)
    const me = (await who.json()).id as string, [kept] = await db('GET', `${row(me)}&select=refresh,calendar,synced,trouble,email`) as { email: string; refresh: string | null; calendar: string | null; synced: string | null; trouble: Trouble | null }[]
    const more = await db('GET', `planner_google_more?user_id=eq.${me}&select=id,email,refresh&order=email`) as More[]
    if (a.action === 'connect') {
      const t = await ask({ grant_type: 'authorization_code', code: String(a.code), redirect_uri: String(a.redirect) })
      const [make, read] = SCOPES.map(s => t.scope?.split(' ').includes(s)), email = emailIn(t.id_token), had = more.find(m => m.email === email)
      if (!t.refresh_token || !read) return json({ on: false, trouble: 'boxes' })
      // The first account holds the Legroom calendar. Another one is only read.
      if (kept?.refresh && email && email !== kept.email && (kept.email || !make)) {
        if (!had && more.length >= ACCOUNTS) return json({ on: false, trouble: 'many' })
        const [{ id }] = await db('POST', 'planner_google_more?on_conflict=user_id,email', { user_id: me, email, refresh: t.refresh_token }, { prefer: 'resolution=merge-duplicates,return=representation' }) as More[]
        return json({ on: true, cal: `${GOOGLE_CAL}:${id}`, email })
      }
      if (!make) return json({ on: false, email, trouble: kept?.refresh ? 'same' : 'boxes' })
      const google = googleFor(t.access_token, get)
      let calendar = kept?.email && email && kept.email !== email ? null : kept?.calendar
      if (!calendar || !await google.exists(calendar)) {
        calendar = await google.create()
        await db('DELETE', `planner_google_links?user_id=eq.${me}`)
      }
      await db('POST', 'planner_google', { user_id: me, refresh: t.refresh_token, calendar, email, trouble: null, busy: null, tried: null }, { prefer: 'resolution=merge-duplicates' })
      later(db('POST', 'rpc/planner_google_claim', { who: me }).then(([p]: Person[]) => p && sync(p)))
      // An account that was only read until now is not needed twice.
      if (had) await db('DELETE', `planner_google_more?user_id=eq.${me}&id=eq.${had.id}`)
      return json({ on: true, cal: GOOGLE_CAL, email, ...had ? { instead: `${GOOGLE_CAL}:${had.id}` } : {} })
    }
    const day = (v: unknown) => typeof v === 'string' && /^20\d\d-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v)) ? v : '', from = day(a.from), to = day(a.to)
    if (a.action === 'events' && (!from || to < from || to > shift(from, 200))) return json({ error: 'Ask for up to 200 days' }, 400)
    const events = async (refresh: string) => happenings(await (await open(refresh)).events('primary', moment(from, 0), moment(shift(to, 1), 0)))
    // Every account at once, for Claude. One that can't be read doesn't hide the others.
    if (a.action === 'events' && a.cal === 'all') {
      const list = [...kept?.refresh ? [{ email: kept.email, refresh: kept.refresh }] : [], ...more]
      return json({ on: !!list.length, accounts: await Promise.all(list.map(async ({ email, refresh }) => ({ email, events: await events(refresh).catch(e => { console.error('events', e); return null }) }))) })
    }
    // Without `cal`, it is about the account that holds the Legroom calendar.
    const other = typeof a.cal === 'string' && a.cal !== GOOGLE_CAL, one = other ? more.find(m => `${GOOGLE_CAL}:${m.id}` === a.cal) : kept
    if (!one?.refresh) return json({ on: false })
    if (a.action === 'off') {
      await (other ? db('DELETE', `planner_google_more?user_id=eq.${me}&id=eq.${(one as More).id}`) : db('PATCH', row(me), { refresh: null, trouble: null }))
      await get('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: one.refresh }) }).catch(() => {})
      return json({ on: false })
    }
    if (a.action === 'events') return json({ on: true, trouble: other ? null : kept.trouble, events: await events(one.refresh) })
    if (a.action === 'sync') {
      const [p] = await db('POST', 'rpc/planner_google_claim', { who: me }) as Person[]
      return json(p ? { on: true, ...await sync(p) } : { on: true, busy: true })
    }
    return json({ on: true, synced: kept.synced, trouble: kept.trouble })
  } catch (e) {
    console.error(a.action, e)
    return json({ error: 'That did not work', trouble: e instanceof Stuck ? e.why : 'other' }, 502)
  }
}

const deno = (globalThis as unknown as { Deno?: { env: { get(k: string): string | undefined }; serve(f: (r: Request) => Promise<Response>): void }; EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } })
if (deno.Deno) {
  const env = (k: string) => deno.Deno!.env.get(k)
  deno.Deno.serve(req => handle(req, { url: env('SUPABASE_URL')!, anon: env('SUPABASE_ANON_KEY')!, service: env('SUPABASE_SERVICE_ROLE_KEY') ?? Object.values(JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '{}'))[0] as string, secret: env('GOOGLE_CLIENT_SECRET') },
    p => { const quiet = p.catch(e => console.error(e)); deno.EdgeRuntime?.waitUntil(quiet) }))
}
