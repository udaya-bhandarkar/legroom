// Reads the main calendar in each Google account a person connects, so its events show in Legroom. Nothing is ever sent to Google Calendar.
// Turn "Verify JWT" off: who is asking is checked here instead.
// Needs one secret, GOOGLE_CLIENT_SECRET, from the same Google Cloud client that signs people in.
import { GOOGLE_CAL, type Happening } from '../../../src/google.ts'
import { shift } from '../../../src/model.ts'
import { moment } from '../../../src/uk.ts'

type When = { date?: string; dateTime?: string }
export type GEvent = { id: string; status?: string; summary?: string; location?: string; start: When; end: When; attendees?: { self?: boolean; responseStatus?: string }[] }
type Trouble = 'signin' | 'setup' | 'other'
class Stuck extends Error { why: Trouble; constructor(why: Trouble, m: string) { super(m); this.why = why } }
/** Public, and the same as in src/cloud.ts. */
const CLIENT = '746298057930-0377aqp5f4pq5bj2k4f0rbr5q1ik3jho.apps.googleusercontent.com'
const SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned.readonly'
type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/** Everything in an account's main calendar between two times. */
async function read(token: string, from: number, to: number, get: Fetch) {
  const out: GEvent[] = []
  for (let page = '', go = 0; ;) {
    const q = new URLSearchParams({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: 'true', maxResults: '2500', ...page ? { pageToken: page } : {} })
    const r = await get(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`, { headers: { authorization: `Bearer ${token}` } })
    if (!r.ok) {
      const said = await r.text()
      if (go < 3 && (r.status === 429 || r.status >= 500 || r.status === 403 && /rateLimitExceeded/i.test(said))) { await new Promise(f => setTimeout(f, 500 * 2 ** go++)); continue }
      throw new Stuck(r.status === 401 ? 'signin' : /accessNotConfigured|SERVICE_DISABLED/.test(said) ? 'setup' : 'other', `Google ${r.status} ${said.slice(0, 300)}`)
    }
    const data = await r.json()
    out.push(...data.items ?? [])
    if (!(page = data.nextPageToken)) return out
  }
}
/** Whose key this is. It comes straight from Google, so there is no signature to check. */
const emailIn = (token = '') => { try { return String(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))).email ?? '').toLowerCase() } catch { return '' } }
/** The person's own events, without ones they turned down. */
export const happenings = (list: GEvent[]): Happening[] => list.filter(e => e.status !== 'cancelled' && !e.attendees?.some(a => a.self && a.responseStatus === 'declined'))
  .map(e => ({ id: e.id, title: e.summary || 'Busy', start: e.start.date ?? e.start.dateTime!, end: e.end.date ?? e.end.dateTime!, ...e.location ? { where: e.location } : {} }))

// ---------- the function ----------
type Env = { url: string; anon: string; service: string; secret: string | undefined }
/** `cal` is the id of the setting that shows it in Legroom. */
type Account = { cal: string; email: string; refresh: string }
/** The most accounts one person can have. */
const MOST = 10
export async function handle(req: Request, { url, anon, service, secret }: Env, get: Fetch = fetch): Promise<Response> {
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

  const a = await req.json().catch(() => ({})) as Record<string, unknown>
  try {
    const who = await get(`${url}/auth/v1/user`, { headers: { apikey: anon, authorization: req.headers.get('authorization') ?? '' } })
    if (!who.ok) return json({ error: 'Sign in first' }, who.status >= 500 ? 503 : 401)
    const me = (await who.json()).id as string, mine = `planner_google_accounts?user_id=eq.${me}`
    const accounts = await db('GET', `${mine}&select=cal,email,refresh&order=email`) as Account[]
    if (a.action === 'connect') {
      const t = await ask({ grant_type: 'authorization_code', code: String(a.code), redirect_uri: String(a.redirect) }), email = emailIn(t.id_token)
      if (!t.refresh_token || !t.scope?.split(' ').includes(SCOPE)) return json({ on: false, trouble: 'boxes' })
      if (!email) return json({ on: false, trouble: 'other' })
      if (accounts.length >= MOST && !accounts.some(x => x.email === email)) return json({ on: false, trouble: 'many' })
      // Connecting the same account again only renews its key.
      const [{ cal }] = await db('POST', 'planner_google_accounts?on_conflict=user_id,email', { user_id: me, email, refresh: t.refresh_token }, { prefer: 'resolution=merge-duplicates,return=representation' }) as Account[]
      return json({ on: true, cal, email })
    }
    const day = (v: unknown) => typeof v === 'string' && /^20\d\d-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v)) ? v : '', from = day(a.from), to = day(a.to)
    if (a.action === 'events' && (!from || to < from || to > shift(from, 200))) return json({ error: 'Ask for up to 200 days' }, 400)
    const events = async ({ refresh }: Account) => happenings(await read((await ask({ grant_type: 'refresh_token', refresh_token: refresh })).access_token, moment(from, 0), moment(shift(to, 1), 0), get))
    // Every account at once, for Claude. One that can't be read doesn't hide the others.
    if (a.action === 'events' && a.cal === 'all') return json({ on: !!accounts.length, accounts: await Promise.all(accounts.map(async x => ({ email: x.email, events: await events(x).catch(e => { console.error('events', e); return null }) }))) })
    const one = accounts.find(x => x.cal === (a.cal ?? GOOGLE_CAL))
    if (!one) return json({ on: false })
    if (a.action === 'events') return json({ on: true, events: await events(one) })
    if (a.action === 'off') {
      await db('DELETE', `${mine}&cal=eq.${encodeURIComponent(one.cal)}`)
      await get('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: one.refresh }) }).catch(() => {})
      return json({ on: false })
    }
    return json({ on: true })
  } catch (e) {
    console.error(a.action, e)
    return json({ error: 'That did not work', trouble: e instanceof Stuck ? e.why : 'other' }, 502)
  }
}

const { Deno: deno } = globalThis as unknown as { Deno?: { env: { get(k: string): string | undefined }; serve(f: (r: Request) => Promise<Response>): void } }
if (deno) {
  const env = (k: string) => deno.env.get(k)
  deno.serve(req => handle(req, { url: env('SUPABASE_URL')!, anon: env('SUPABASE_ANON_KEY')!, service: env('SUPABASE_SERVICE_ROLE_KEY') ?? Object.values(JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '{}'))[0] as string, secret: env('GOOGLE_CLIENT_SECRET') }))
}
