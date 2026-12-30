// Signs in with the same account as Headroom, keeps devices in step, and reads Headroom's bills.
import { useSyncExternalStore } from 'react'
import { createClient, type User } from '@supabase/supabase-js'
import { readCalendar, type Calendar } from './calendar.ts'
import { cals, reminders, type Cal } from './model.ts'
import type { Row as MoneyRow } from './money.ts'
import { disk, hooks, save } from './store.ts'
import { empty, sync, type Api, type Item, type Row } from './sync.ts'

const back = /[?#&](code|error)=/.test(location.href)
const sb = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_KEY, { auth: { flowType: 'pkce' } })
if (back) sb.auth.initialize().then(({ error }) => { history.replaceState(null, '', location.pathname); if (error) say({ note: "Sign-in didn't finish. Please try again." }) })

type Kind = 'off' | 'syncing' | 'synced' | 'offline' | 'problem' | 'other'
export type Cloud = { kind: Kind; email: string; note: string; money: MoneyRow[]; calendars: Record<string, Calendar>; calFail: string[]; ring: boolean }
const MONEY = 'planner-money'
const kept = (): MoneyRow[] => { try { return JSON.parse(localStorage.getItem(MONEY) ?? '[]') } catch { return [] } }
let now: Cloud = { kind: 'off', email: '', note: '', money: kept(), calendars: {}, calFail: [], ring: false }, user = '', busy = false, again = false, stop = () => {}, timer: ReturnType<typeof setTimeout> | undefined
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
  const rows = await call<MoneyRow[]>(me, () => sb.from('records').select('kind,id,data').in('kind', ['rec', 'cat', 'settings']).eq('deleted', false))
  localStorage.setItem(MONEY, JSON.stringify(rows)); say({ money: rows })
}

// Calendar files are kept in the browser's cache so they open offline too.
const file = (id: string) => `/calendar/${encodeURIComponent(id)}`
const saved = 'planner-calendars', fetched = new Map<string, number>()
const known = (id: string, text: string) => say({ calendars: { ...now.calendars, [id]: readCalendar(text) }, calFail: now.calFail.filter(x => x !== id) })
const opened = (async () => {
  if (!disk.read().user) return
  const store = await caches.open(saved)
  for (const c of cals(disk.read().items)) { const hit = await store.match(file(c.id)); if (hit) known(c.id, await hit.text()) }
})().catch(e => console.error('Saved calendars', e))
async function pullCalendar(me: string, id: string) {
  const text = await call<string | null>(me, () => sb.rpc('planner_calendar', { id }))
  if (!text) throw Error('No such calendar')
  known(id, text); fetched.set(id, Date.now())
  await (await caches.open(saved)).put(file(id), new Response(text)).catch(() => {})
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
  try { await call(user, () => sb.rpc('planner_remove_calendar', { id })) } catch { return "That couldn't be removed. Try again when you're online." }
  save({ id, kind: 'settings', data, deleted: true })
  await (await caches.open(saved)).delete(file(id)).catch(() => {})
  return ''
}

// Reminders reach this device even when Legroom is closed. The server only holds the ones coming up.
const subscribed = async () => (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription()
const tell = (me: string, s: PushSubscription) => { const { endpoint, keys } = s.toJSON(); return call(me, () => sb.rpc('planner_device', { endpoint, p256dh: keys!.p256dh, auth: keys!.auth })) }
/** Just after a browser opens, its message service can leave the first request unanswered, so this asks again. */
async function subscribe(applicationServerKey: string) {
  const { pushManager } = await navigator.serviceWorker.ready
  for (let left = 4; ; left--) {
    const s = await Promise.race([pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }), new Promise<null>(r => setTimeout(r, 8000, null))])
    if (s) return s
    if (left === 1) throw Error("The browser's message service didn't answer.")
  }
}
/** Turns reminders on here. Returns what to tell the person if it couldn't. */
export async function ringOn(): Promise<string> {
  const me = user
  if (!me) return 'Sign in first.'
  if (!('PushManager' in window)) return /iPhone|iPad/.test(navigator.userAgent) ? 'Add Legroom to your Home Screen first: tap Share, then Add to Home Screen. Then turn this on there.' : "This browser can't show reminders."
  if (await Notification.requestPermission() !== 'granted') return "Notifications are blocked for Legroom. Allow them in your browser's settings, then try again."
  try {
    const { data, error } = await sb.functions.invoke('remind', { body: {} })
    if (error) throw error
    await navigator.serviceWorker.register('./sw.js')
    await tell(me, await subscribe(data.key)); say({ ring: true }); return ''
  } catch (e) {
    console.error('Reminders', e)
    // Brave refuses with an AbortError until this setting is on. It is off to begin with.
    return 'brave' in navigator && (e as Error).name === 'AbortError' ? 'Brave is blocking this. Open brave://settings/privacy, turn on "Use Google services for push messaging", then quit and reopen Brave.' : `Reminders couldn't be turned on. ${(e as Error).message ?? ''}`
  }
}
export async function ringOff() {
  const s = await subscribed()
  if (s) { await call(user, () => sb.rpc('planner_forget_device', { endpoint: s.endpoint })).catch(() => {}); await s.unsubscribe() }
  say({ ring: false })
}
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
  try {
    do {
      again = false
      say({ kind: 'syncing', note: '' })
      const mine = await alone(async () => {
        const owner = disk.read().user
        if (owner && owner !== me) return false
        if (!owner) disk.update(l => ({ ...l, user: me }))
        await sync(apiFor(me), disk)
        return true
      })
      if (me === user) say(mine ? { kind: 'synced' } : { kind: 'other', note: 'The planner in this browser belongs to a different account.' })
    } while (again && me === user)
    // Bills are extra: if they can't be read, the last known ones stay.
    await money(me).catch(e => console.error('Headroom bills', e))
    if (disk.read().user === me) await remind(me).catch(e => console.error('Reminders', e))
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
  stop(); user = id
  say({ email: u?.email ?? '', kind: id ? 'syncing' : 'off' })
  if (!id) return
  subscribed().then(async s => { if (s) { await tell(id, s); say({ ring: true }) } }).catch(e => console.error('Reminders', e))
  const nudge = () => soon(150), wake = () => { if (document.visibilityState === 'visible') nudge() }, lost = () => say({ kind: 'offline' })
  const ch = sb.channel('planner').on('postgres_changes', { event: '*', schema: 'public', table: 'planner_items', filter: `user_id=eq.${id}` }, nudge).subscribe()
  const every = setInterval(wake, 60000)
  addEventListener('online', nudge); addEventListener('offline', lost); document.addEventListener('visibilitychange', wake)
  stop = () => { clearInterval(every); clearTimeout(timer); sb.removeChannel(ch); removeEventListener('online', nudge); removeEventListener('offline', lost); document.removeEventListener('visibilitychange', wake) }
  run()
}
// Deferred, because the auth client must not be called again from inside this callback.
sb.auth.onAuthStateChange((_, session) => { setTimeout(() => setUser(session?.user ?? null)) })

export async function signIn() {
  const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } })
  if (error) say({ note: "Google sign-in couldn't start. Please try again." })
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
      say({ money: [], calendars: {}, calFail: [], note: '' })
    })
  } catch { say({ note: "Not signed out, because your latest changes haven't reached your account yet." }) }
}
