// Signs in with the same account as Headroom, keeps devices in step, and reads Headroom's bills.
import { useSyncExternalStore } from 'react'
import { createClient, type User } from '@supabase/supabase-js'
import { readCalendar, type Calendar } from './calendar.ts'
import { GOOGLE_CAL, isGoogle, readEvents, type Happening } from './google.ts'
import { cals, localToday, reminders, shift, type Cal } from './model.ts'
import type { Row as MoneyRow } from './money.ts'
import { disk, hooks, save } from './store.ts'
import { empty, sync, type Api, type Item, type Row } from './sync.ts'

// Claude sends people here to ask if it may connect. Kept aside, because signing in with Google first would lose it.
const ASK = 'planner-connect', asked = new URLSearchParams(location.search).get('authorization_id')
if (asked) { sessionStorage.setItem(ASK, asked); history.replaceState(null, '', '/') }
const reply = new URLSearchParams(location.hash.slice(1)), back = reply.has('id_token') || reply.has('error')
if (back) history.replaceState(null, '', location.pathname)
// Back from letting Legroom use Google Calendar. Taken out of the address before the sign-in below can mistake it for its own.
const PASS = 'planner-gcal', here = new URLSearchParams(location.search), passed = here.has('state') && here.get('state') === localStorage.getItem(PASS)
let pass = passed ? here.get('code') : null
/** The account box opens on coming back, to say how it went. */
export const backFromGoogle = passed
if (passed) { localStorage.removeItem(PASS); history.replaceState(null, '', '/') }
const sb = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_KEY, { auth: { flowType: 'pkce' } })
/** Goes to Google and comes straight back here, so its page names this site and not the storage behind it. The token that
 *  comes back only works with the secret kept in this browser. Both addresses must be listed for this client in Google Cloud. */
const GOOGLE = '746298057930-0377aqp5f4pq5bj2k4f0rbr5q1ik3jho.apps.googleusercontent.com', SECRET = 'planner-google'
async function toGoogle() {
  const secret = crypto.randomUUID() + crypto.randomUUID(), hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)))
  localStorage.setItem(SECRET, secret)
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: GOOGLE, redirect_uri: `${location.origin}/`, response_type: 'id_token', scope: 'openid email profile', nonce: [...hash].map(b => b.toString(16).padStart(2, '0')).join(''), prompt: 'select_account' })}`)
}
/** Finishes signing in. Resolves to whether it worked. */
async function fromGoogle(token: string | null) {
  const nonce = localStorage.getItem(SECRET)
  localStorage.removeItem(SECRET)
  if (!token || !nonce) return false
  const { error } = await sb.auth.signInWithIdToken({ provider: 'google', token, nonce })
  if (error) console.error('Sign-in', error)
  return !error
}
if (back) fromGoogle(reply.get('id_token')).catch(() => false).then(ok => { if (!ok) say({ note: "Sign-in didn't finish. Please try again." }) })

type Kind = 'off' | 'syncing' | 'synced' | 'offline' | 'problem' | 'other'
export type Cloud = { kind: Kind; email: string; note: string; money: MoneyRow[]; calendars: Record<string, Calendar>; calFail: string[]; google: string; ring: boolean }
const MONEY = 'planner-money'
const kept = (): MoneyRow[] => { try { return JSON.parse(localStorage.getItem(MONEY) ?? '[]') } catch { return [] } }
let now: Cloud = { kind: 'off', email: '', note: '', money: kept(), calendars: {}, calFail: [], google: passed && !pass ? 'Google Calendar was not connected.' : passed ? 'Connecting Google Calendar…' : '', ring: false }, user = '', busy = false, again = false, stop = () => {}, timer: ReturnType<typeof setTimeout> | undefined
const seers = new Set<() => void>()
const say = (n: Partial<Cloud>) => { now = { ...now, ...n }; seers.forEach(f => f()) }
export const useCloud = () => useSyncExternalStore(f => { seers.add(f); return () => { seers.delete(f) } }, () => now)

/** Talks to the server as one person, and refuses if someone else has signed in since. */
async function call<T>(me: string, f: () => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null; status: number }>): Promise<T> {
  const { data: { session } } = await sb.auth.getSession()
  if (session?.user.id !== me) throw Object.assign(Error('signed out'), { status: session ? 401 : 0 })
  const { data, error, status } = await f()
  if (error) throw Object.assign(Error(error.message), { status, code: error.code })
  return data as T
}
const apiFor = (me: string): Api => ({
  pull: (after, limit) => call<Row[]>(me, () => sb.from('planner_items').select('id,kind,data,deleted,at,rev').gt('rev', after).order('rev').limit(limit)),
  push: (changes: Item[]) => call<Row[]>(me, () => sb.rpc('planner_push', { changes })),
})
const alone = <T,>(f: () => Promise<T>) => navigator.locks.request('planner-sync', f) as Promise<T>

async function money(me: string) {
  const read = () => sb.from('records').select('kind,id,data').eq('deleted', false)
  // Repeating things, and the newest entries they have made.
  const rows = (await Promise.all([call<MoneyRow[]>(me, () => read().in('kind', ['rec', 'cat', 'settings'])),
    call<MoneyRow[]>(me, () => read().eq('kind', 'tx').not('data->>rec', 'is', null).order('data->>date', { ascending: false }).limit(1000))])).flat()
  localStorage.setItem(MONEY, JSON.stringify(rows)); say({ money: rows })
}

// Calendar files are kept in the browser's cache so they open offline too.
const file = (id: string) => `/calendar/${encodeURIComponent(id)}`
const saved = 'planner-calendars', fetched = new Map<string, number>()
const known = (id: string, text: string) => say({ calendars: { ...now.calendars, [id]: isGoogle(id) ? readEvents(JSON.parse(text)) : readCalendar(text) }, calFail: now.calFail.filter(x => x !== id) })
const opened = (async () => {
  if (!disk.read().user) return
  const store = await caches.open(saved)
  for (const c of cals(disk.read().items)) { const hit = await store.match(file(c.id)); if (hit) known(c.id, await hit.text()) }
})().catch(e => console.error('Saved calendars', e))
async function pullCalendar(me: string, id: string) {
  const text = isGoogle(id) ? await googleEvents(me, id) : await call<string | null>(me, () => sb.rpc('planner_calendar', { id }))
  if (!text) throw Error('No such calendar')
  known(id, text); fetched.set(id, Date.now())
  await (await caches.open(saved)).put(file(id), new Response(text)).catch(() => {})
}
/** Asks the function that looks after Google Calendar. */
async function gcal(me: string, body: object) {
  const { data: { session } } = await sb.auth.getSession()
  if (session?.user.id !== me) throw Error('signed out')
  const { data, error } = await sb.functions.invoke('gcal', { body })
  if (error) throw error
  return data as { on?: boolean; trouble?: string | null; events?: Happening[]; cal?: string; email?: string; instead?: string }
}
/** From five weeks ago to five months ahead. */
async function googleEvents(me: string, cal: string) {
  const today = localToday(), { events, trouble } = await gcal(me, { action: 'events', cal, from: shift(today, -35), to: shift(today, 150) })
  if (trouble === 'calendar') say({ google: 'The Legroom calendar was deleted in Google, so nothing is being sent there. To make a new one, remove Google Calendar here and connect it again.' })
  return events ? JSON.stringify(events) : null
}
/** Goes to Google to ask for the calendar, and comes back here. It can be a different Google account from the one signed in with.
 *  An account that is only read isn't asked for more than that. */
export function connectGoogle(only: 'read' | 'both') {
  const state = crypto.randomUUID()
  localStorage.setItem(PASS, state)
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: GOOGLE, redirect_uri: `${location.origin}/`, response_type: 'code', access_type: 'offline', prompt: 'select_account consent', state,
    scope: `openid email ${only === 'both' ? 'https://www.googleapis.com/auth/calendar.app.created ' : ''}https://www.googleapis.com/auth/calendar.events.owned.readonly` })}`)
}
/** Finishes connecting, once signed in. */
async function finishGoogle(me: string) {
  const code = pass
  if (!code) return
  pass = null
  const r = await gcal(me, { action: 'connect', code, redirect: `${location.origin}/` }).catch(e => { console.error('Google Calendar', e); return null })
  if (!r?.on) return say({ google: r?.trouble === 'boxes' ? 'Google Calendar needs every calendar box ticked on the Google page. Please try again.' : r?.trouble === 'same' ? `${r.email} is already connected. To add another account, choose a different one on the Google page.`
    : r?.trouble === 'many' ? 'That is the most Google accounts Legroom can have. Remove one first.' : "Google Calendar couldn't be connected. Please try again." })
  const id = r.cal ?? GOOGLE_CAL, name = r.email || 'Google Calendar', { items } = disk.read(), old = items[id] ?? items[r.instead ?? '']
  fetched.delete(id)
  save({ id, kind: 'settings', data: { group: 'me', ...old?.data, name, on: true }, deleted: false })
  if (r.instead && items[r.instead]) await unlist(r.instead, items[r.instead].data)
  say({ google: id !== GOOGLE_CAL ? `${name} is connected. Its events show beside your tasks. Your tasks stay in the first account.` : `${name} is connected. Things with a time show in a calendar called Legroom there, within a few minutes.` })
}
/** Google's copy is fetched again every ten minutes. */
async function calendars(me: string) {
  await opened
  for (const c of cals(disk.read().items)) if (c.on && Date.now() - (fetched.get(c.id) ?? 0) > 6e5) {
    fetched.set(c.id, Date.now())
    await pullCalendar(me, c.id).catch(e => { console.error('Calendar', e); say({ calFail: [...new Set([...now.calFail, c.id])] }) })
  }
}
/** Links a Google calendar. Returns what to tell the person if it couldn't. */
export async function addCalendar(link: string, group: string): Promise<string> {
  const me = user, id = `cal:${crypto.randomUUID()}`
  if (!me) return 'Sign in first.'
  try {
    await call(me, () => sb.rpc('planner_add_calendar', { id, link: link.trim() }))
    try { await pullCalendar(me, id) } catch (e) { await call(me, () => sb.rpc('planner_remove_calendar', { id })).catch(() => {}); throw e }
    save({ id, kind: 'settings', data: { name: now.calendars[id].name, group, on: true }, deleted: false })
    return ''
  } catch (e) {
    const { code } = e as { code?: string }
    return code === '22023' ? "That isn't a Google calendar link. It ends in basic.ics." : code === '54000' ? 'Ten calendars is the most.' : trouble(e).kind === 'offline' ? "Your account can't be reached. Try again later." : "Google didn't open that calendar. Check the link."
  }
}
export async function removeCalendar({ id, ...data }: Cal): Promise<string> {
  try { await (isGoogle(id) ? gcal(user, { action: 'off', cal: id }) : call(user, () => sb.rpc('planner_remove_calendar', { id }))) } catch { return "That couldn't be removed. Try again when you're online." }
  await unlist(id, data)
  return ''
}
async function unlist(id: string, data: Item['data']) {
  save({ id, kind: 'settings', data, deleted: true })
  await (await caches.open(saved)).delete(file(id)).catch(() => {})
}

// Reminders reach this device even when Legroom is closed. The server only holds the ones coming up.
const RING = 'planner-ring', canRing = () => 'PushManager' in window && 'serviceWorker' in navigator
type Ring = { user: string; key: string; endpoint: string }
const wasRing = () => JSON.parse(localStorage.getItem(RING) ?? 'null') as Ring | null
const subscribed = async () => canRing() ? (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null
const forget = (me: string, endpoint: string) => call(me, () => sb.rpc('planner_forget_device', { endpoint })).catch(() => {})
/** Just after a browser opens, its message service can leave the first request unanswered, so this asks again. */
async function subscribe(applicationServerKey: string) {
  await navigator.serviceWorker.register('./sw.js')
  const { pushManager } = await navigator.serviceWorker.ready
  for (let left = 4; ; left--) {
    const s = await Promise.race([pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }), new Promise<null>(r => setTimeout(r, 8000, null))])
    if (s) return s
    if (left === 1) throw Error("The browser's message service didn't answer.")
  }
}
let told = ''
/** Keeps the server's record of this device right. Browsers replace or drop a registration without saying so, and the old one then stops working.
 *  One tab at a time, because two asking together leave one of them with a dead registration. */
const keepRing = (me: string, key?: string) => navigator.locks.request(RING, async () => {
  const was = wasRing(), again = key ?? (was?.user === me ? was.key : undefined)
  const s = Notification.permission !== 'granted' ? null : await subscribed() ?? (again ? await subscribe(again) : null)
  if (me !== user) return
  if (s && s.endpoint !== told) {
    const { endpoint, keys } = s.toJSON()
    await call(me, () => sb.rpc('planner_device', { endpoint, p256dh: keys!.p256dh, auth: keys!.auth }))
    if (was && was.endpoint !== s.endpoint) await forget(me, was.endpoint)
    told = s.endpoint
    const k = again ?? btoa(String.fromCharCode(...new Uint8Array(s.options.applicationServerKey!))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    localStorage.setItem(RING, JSON.stringify({ user: me, key: k, endpoint: s.endpoint } satisfies Ring))
  }
  if (!!s !== now.ring) say({ ring: !!s })
})
/** Turns reminders on here. Returns what to tell the person if it couldn't. */
export async function ringOn(): Promise<string> {
  const me = user
  if (!me) return 'Sign in first.'
  if (!canRing()) return /iPhone|iPad/.test(navigator.userAgent) ? 'Add Legroom to your Home Screen first: tap Share, then Add to Home Screen. Then turn this on there.' : "This browser can't show reminders."
  if (await Notification.requestPermission() !== 'granted') return "Notifications are blocked for Legroom. Click the icon to the left of the web address, allow notifications, then try again."
  try {
    const { data, error } = await sb.functions.invoke('remind', { body: {} })
    if (error) throw error
    await keepRing(me, data.key); return ''
  } catch (e) {
    console.error('Reminders', e)
    // Brave refuses with an AbortError until this setting is on. It is off to begin with.
    return 'brave' in navigator && (e as Error).name === 'AbortError' ? 'Brave is blocking this. Open brave://settings/privacy, turn on "Use Google services for push messaging", then quit and reopen Brave.' : `Reminders couldn't be turned on. ${(e as Error).message ?? ''}`
  }
}
export const ringOff = () => navigator.locks.request(RING, async () => {
  const s = await subscribed(), was = wasRing()
  localStorage.removeItem(RING); told = ''
  for (const e of new Set([s?.endpoint, was?.endpoint])) if (e) await forget(user, e)
  await s?.unsubscribe()
  say({ ring: false })
})
let left = ''
async function remind(me: string) {
  const list = reminders(disk.read().items), key = me + JSON.stringify(list)
  if (key === left) return
  await call(me, () => sb.rpc('planner_remind', { list })); left = key
}

function trouble(e: unknown): Partial<Cloud> {
  const { status, code, message } = e as { status?: number; code?: string; message?: string }
  if (!navigator.onLine || status === 0 || (status ?? 0) >= 500) return { kind: 'offline' }
  console.error('Sync failed', code, message)
  return { kind: 'problem', note: status === 401 ? 'Your sign-in has expired. Sign in again.' : code === '54000' ? 'Your planner has reached its size limit.' : "Your account couldn't be updated. Everything is still saved here." }
}
async function run() {
  if (!user) return
  if (busy) { again = true; return }
  busy = true
  const me = user
  let sent = false
  try {
    do {
      again = false
      say({ kind: 'syncing', note: '' })
      const mine = await alone(async () => {
        const owner = disk.read().user
        if (owner && owner !== me) return false
        if (!owner) disk.update(l => ({ ...l, user: me }))
        sent ||= disk.read().unsent.length > 0
        await sync(apiFor(me), disk)
        return true
      })
      if (me === user) say(mine ? { kind: 'synced' } : { kind: 'other', note: 'The planner in this browser belongs to a different account.' })
    } while (again && me === user)
    // Bills are extra: if they can't be read, the last known ones stay.
    await money(me).catch(e => console.error('Headroom bills', e))
    if (canRing()) keepRing(me).catch(e => console.error('Reminders', e))
    if (disk.read().user === me) await remind(me).catch(e => console.error('Reminders', e))
    await finishGoogle(me)
    // Google hears about changes made here straight away. Anything missed goes with the next sync, every five minutes.
    if (sent && cals(disk.read().items).some(c => c.id === GOOGLE_CAL)) gcal(me, { action: 'sync' }).catch(e => console.error('Google Calendar', e))
    await calendars(me)
  } catch (e) { if (me === user) say(trouble(e)) }
  busy = false
  if (user && me !== user) run()
}
const soon = (ms = 600) => { if (user) { clearTimeout(timer); timer = setTimeout(run, ms) } }
hooks.saved = () => soon()

function setUser(u: User | null) {
  const id = u?.id ?? ''
  if (id === user) return
  stop(); user = id; told = ''
  say({ email: u?.email ?? '', kind: id ? 'syncing' : 'off' })
  if (!id) return
  const nudge = () => soon(150), wake = () => { if (document.visibilityState === 'visible') nudge() }, lost = () => say({ kind: 'offline' })
  const ch = sb.channel('planner').on('postgres_changes', { event: '*', schema: 'public', table: 'planner_items', filter: `user_id=eq.${id}` }, nudge).subscribe()
  const every = setInterval(wake, 60000)
  addEventListener('online', nudge); addEventListener('offline', lost); document.addEventListener('visibilitychange', wake)
  stop = () => { clearInterval(every); clearTimeout(timer); sb.removeChannel(ch); removeEventListener('online', nudge); removeEventListener('offline', lost); document.removeEventListener('visibilitychange', wake) }
  run()
}
// Deferred, because the auth client must not be called again from inside this callback.
sb.auth.onAuthStateChange((_, session) => { setTimeout(() => setUser(session?.user ?? null)) })

export type Asker = { name: string; site: string }
export const asking = () => !!sessionStorage.getItem(ASK)
export const stopAsking = () => sessionStorage.removeItem(ASK)
/** Who wants to connect. Someone already let in goes straight back. */
export async function whoAsks(): Promise<Asker> {
  const { data, error } = await sb.auth.oauth.getAuthorizationDetails(sessionStorage.getItem(ASK)!)
  if (error) { stopAsking(); throw error }
  if (!('client' in data)) { stopAsking(); location.assign(data.redirect_url); return new Promise(() => {}) }
  return { name: data.client.name, site: new URL(data.redirect_uri).host }
}
/** Answers, then goes back to the one asking. */
export async function letIn(yes: boolean) {
  const id = sessionStorage.getItem(ASK)!, { error } = await (yes ? sb.auth.oauth.approveAuthorization(id) : sb.auth.oauth.denyAuthorization(id))
  if (error) throw error
  stopAsking()
}
export async function signIn() {
  await toGoogle().catch(() => say({ note: "Google sign-in couldn't start. Please try again." }))
}
/** Signs out and clears this browser, but only once everything here is safely in the account. */
export async function signOut() {
  const me = user
  try {
    await alone(async () => {
      const mine = disk.read().user === me
      if (mine) await sync(apiFor(me), disk)
      if (mine && disk.read().unsent.length) throw Error('unsent')
      await ringOff()
      await sb.auth.signOut({ scope: 'local' })
      setUser(null)
      if (mine) disk.update(empty)
      localStorage.removeItem(MONEY)
      await caches.delete(saved); fetched.clear()
      say({ money: [], calendars: {}, calFail: [], google: '', note: '' })
    })
  } catch { say({ note: "Not signed out, because your latest changes haven't reached your account yet." }) }
}
