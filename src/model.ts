// What a day is made of. Dates are ISO strings in the person's own time zone; times are minutes after midnight.
import type { Item, Items } from './sync.ts'

/** A goal's steps are tasks too, so they show up on their day. Only a step may have no date (''). */
export type Task = { id: string; title: string; date: string; pos: number; start?: number; len?: number; done?: string; group?: string; note?: string; goal?: string }
export type Timed = Task & { start: number; len: number }
/** A linked calendar. Its private link stays on the server. */
export type Cal = { id: string; name: string; group: string; on: boolean }
export type Habit = { id: string; title: string; pos: number }
export type Goal = { id: string; title: string; pos: number; group: string; date?: string; done?: string }
/** One dinner a day, so its id is its date. */
export type Meal = { id: string; title: string; date: string }
export type Shop = { id: string; title: string; pos: number; date?: string; done?: string }

/** Colour classes. */
export const GROUPS = [['work', 'Work'], ['me', 'Personal'], ['es', 'Study'], ['meal', 'Meals'], ['run', 'Fitness'], ['room', 'Home']] as const
export const SNAP = 15

const DAY = 864e5
export const idx = (d: string) => Math.round(Date.parse(d) / DAY)
export const iso = (i: number) => new Date(i * DAY).toISOString().slice(0, 10)
export const shift = (d: string, n: number) => iso(idx(d) + n)
export const localToday = (n = new Date()) => `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
/** Monday is 0. */
export const weekday = (d: string) => (idx(d) + 3) % 7
export const weekOf = (d: string) => Array.from({ length: 7 }, (_, i) => shift(d, i - weekday(d)))
export const say = (d: string, o: Intl.DateTimeFormatOptions) => new Date(idx(d) * DAY).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o })
/** "from Monday" for the last week, then the date. */
export const since = (d: string, today: string) => `from ${idx(today) - idx(d) < 7 ? say(d, { weekday: 'long' }) : say(d, { day: 'numeric', month: 'short' })}`

export const clock = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`
/** For <input type=time>. */
export const field = (m?: number) => m === undefined ? '' : clock(m % 1440).padStart(5, '0')
export const minutes = (v: string) => /^\d\d:\d\d$/.test(v) ? +v.slice(0, 2) * 60 + +v.slice(3) : undefined

const all = <T,>(items: Items, kind: Item['kind']) => Object.values(items).filter(i => i.kind === kind && !i.deleted).map(i => ({ ...i.data, id: i.id }) as T)
const byPos = (a: { pos: number; id: string }, b: { pos: number; id: string }) => a.pos - b.pos || (a.id < b.id ? -1 : 1)
/** Finished goals go last. */
export const goals = (items: Items) => all<Goal>(items, 'goal').sort((a, b) => +!!a.done - +!!b.done || byPos(a, b))
/** A step takes its goal's colour. One whose goal is gone is an ordinary task. */
export const tasks = (items: Items) => {
  const of = new Map(goals(items).map(g => [g.id, g.group]))
  return all<Task>(items, 'task').map(t => t.goal && of.has(t.goal) ? { ...t, group: of.get(t.goal) } : { ...t, goal: undefined }).sort(byPos)
}
/** A goal's steps, soonest first, with undated ones at the end. */
export const steps = (ts: Task[], goal: string) => ts.filter(t => t.goal === goal).sort((a, b) => (a.date || '9') < (b.date || '9') ? -1 : (a.date || '9') > (b.date || '9') ? 1 : (a.start ?? -1) - (b.start ?? -1) || byPos(a, b))
export const habits = (items: Items) => all<Habit>(items, 'habit').sort(byPos)
export const cals = (items: Items) => all<Cal>(items, 'settings').filter(c => c.id.startsWith('cal:'))
export const tickId = (habit: string, date: string) => `${habit}:${date}`

export const mealId = (date: string) => `meal:${date}`
export const mealOn = (items: Items, date: string) => { const i = items[mealId(date)]; return i && !i.deleted ? { ...i.data, id: i.id } as Meal : undefined }

const shopFor = (d: string, today: string) => {
  const n = idx(d) - idx(today)
  if (n <= 0) return 'For today'
  if (weekday(d) > 4 && weekday(today) < 5 && weekOf(d)[0] === weekOf(today)[0]) return 'For the weekend'
  return `For ${say(d, n < 7 ? { weekday: 'long' } : { weekday: 'long', day: 'numeric', month: 'long' })}`
}
/** The shopping list by when it is needed. Things not bought in time stay under today; bought ones go the day after. */
export function shopping(items: Items, today: string) {
  const groups = new Map<string, Shop[]>(), when = (s: Shop) => !s.date ? '9' : s.date < today ? today : s.date
  for (const s of all<Shop>(items, 'shop').filter(s => !s.done || s.done === today).sort((a, b) => when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : byPos(a, b))) {
    const g = s.date ? shopFor(s.date, today) : 'Any day'
    groups.set(g, [...groups.get(g) ?? [], s])
  }
  return [...groups]
}

export const isTimed = (t: Task): t is Timed => t.start !== undefined && t.len !== undefined
/** `carried` is everything unfinished from earlier days. It shows on today only, and stays there for the day once ticked. */
export function dayOf(ts: Task[], date: string, today: string) {
  const own = ts.filter(t => t.date === date)
  return {
    todo: own.filter(t => !isTimed(t)),
    timed: own.filter(isTimed).sort((a, b) => a.start - b.start || b.len - a.len),
    carried: date === today ? ts.filter(t => t.date && t.date < today && (!t.done || t.done === today)).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : byPos(a, b)) : [],
  }
}

/** Places things that overlap side by side. */
export function columns<T extends { start: number; len: number }>(list: T[]): { t: T; col: number; of: number }[] {
  const out: { t: T; col: number; of: number }[] = []
  let group: typeof out = [], ends: number[] = []
  const close = () => { for (const g of group) g.of = ends.length; out.push(...group); group = []; ends = [] }
  for (const t of list) {
    if (group.length && ends.every(e => e <= t.start)) close()
    let col = ends.findIndex(e => e <= t.start)
    if (col < 0) col = ends.length
    ends[col] = t.start + t.len
    group.push({ t, col, of: 1 })
  }
  close()
  return out
}
/** Whole hours to show: 8 to 22, stretched to fit anything earlier or later. */
export const range = (list: { start: number; len: number }[]): [number, number] =>
  [Math.min(8, ...list.map(t => Math.floor(t.start / 60))), Math.max(22, ...list.map(t => Math.ceil((t.start + t.len) / 60)))]
/** Keeps a time inside the day, on the quarter hour. */
export const place = (start: number, len: number) => Math.max(0, Math.min(1440 - len, Math.round(start / SNAP) * SNAP))
