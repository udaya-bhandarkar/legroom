// What a day is made of. Dates are ISO strings in the person's own time zone; times are minutes after midnight.
import type { Item, Items } from './sync.ts'

/** One with `repeat` (weekdays, Monday is 0) is a series starting on `date`. It is never shown itself: its days are, each with the id
 *  "series:date" and `of` set. Changing one day saves it under that id, and a deleted one is a day skipped. */
/** A goal's steps are tasks too, so they show up on their day. Only a step may have no date (''). A `session` is a time set aside to learn, not a topic. */
export type Task = { id: string; title: string; date: string; pos: number; start?: number; len?: number; done?: string; group?: string; note?: string; goal?: string; session?: boolean; repeat?: number[]; until?: string; of?: string; remind?: number }
export type Timed = Task & { start: number; len: number }
/** A linked calendar. Its private link stays on the server. */
export type Cal = { id: string; name: string; group: string; on: boolean }
export type Habit = { id: string; title: string; pos: number }
/** Something being learned is a goal with `study` set. */
export type Goal = { id: string; title: string; pos: number; group: string; date?: string; done?: string; study?: boolean }
/** A line about what was learned on a day. */
export type Note = { id: string; title: string; date: string; pos: number }

/** Colour classes. */
export const GROUPS = [['work', 'Work'], ['me', 'Personal'], ['es', 'Learning'], ['run', 'Fitness'], ['room', 'Home']] as const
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
export const tasks = (items: Items, from = '', to = ''): Task[] => {
  const of = new Map(goals(items).map(g => [g.id, g.group]))
  return saved(items).flatMap(t => !t.repeat ? [t] : daysOf(t, from, to).filter(d => !items[`${t.id}:${d}`]).map(d => dayIn(t, d)))
    .map(t => t.goal && of.has(t.goal) ? { ...t, group: of.get(t.goal) } : { ...t, goal: undefined }).sort(byPos)
}
/** Tasks as they are stored: series, not their days. */
export const saved = (items: Items) => all<Task>(items, 'task')
const daysOf = (t: Task, from: string, to: string) => {
  const a = from > t.date ? from : t.date, b = t.until && t.until < to ? t.until : to, out: string[] = []
  for (let d = a; d <= b; d = shift(d, 1)) if (t.repeat!.includes(weekday(d))) out.push(d)
  return out
}
const dayIn = ({ repeat: _, until: _u, ...t }: Task, date: string): Task => ({ ...t, id: `${t.id}:${date}`, date, of: t.id })

type Change = Omit<Item, 'at'>
const row = ({ id, ...data }: Task, deleted = false): Change => ({ id, kind: 'task', data, deleted })
/** Saves a task. If it repeats, being done belongs to its first day only. */
export const write = (t: Task): Change[] => {
  if (!t.repeat?.length) return [row({ ...t, repeat: undefined, until: undefined })]
  const series = { ...t, done: undefined, of: undefined }
  return [row(series), ...t.done && t.repeat.includes(weekday(t.date)) ? [row({ ...dayIn(series, t.date), done: t.done })] : []]
}
/** Changes a series from one of its days on, or ends it there. Earlier days and finished ones stay as they are. */
export function fromHere(items: Items, id: string, next: Task | null): Change[] {
  const cut = id.length - 11, series = { ...items[id.slice(0, cut)].data, id: id.slice(0, cut) } as Task, date = id.slice(cut + 1)
  const later = Object.values(items).filter(i => i.kind === 'task' && i.data.of === series.id && i.id.slice(cut + 1) >= date)
  return [
    row(date <= series.date ? series : { ...series, until: shift(date, -1) }, date <= series.date),
    ...later.filter(i => !i.deleted && (!i.data.done || i.id === id)).map(i => ({ id: i.id, kind: i.kind, data: i.data, deleted: true })),
    ...next ? write({ ...next, date, until: series.until }) : [],
    ...next?.repeat?.length ? later.filter(i => i.id !== id && (i.deleted || i.data.done)).map(i => row(dayIn(next, i.id.slice(cut + 1)), true)) : [],
  ]
}
/** A goal's steps, soonest first, with undated ones at the end. */
export const steps = (ts: Task[], goal: string) => ts.filter(t => t.goal === goal).sort((a, b) => (a.date || '9') < (b.date || '9') ? -1 : (a.date || '9') > (b.date || '9') ? 1 : (a.start ?? -1) - (b.start ?? -1) || byPos(a, b))
/** The next topic to learn: from one skill, or from all of them in order. */
export const nextTopic = (items: Items, skill?: string) => goals(items).filter(g => g.study && !g.done && (!skill || g.id === skill))
  .flatMap(g => saved(items).filter(t => t.goal === g.id && !t.session && !t.repeat && !t.done).sort(byPos))[0]
/** What was learned, newest day first: lines written, and topics ticked off with the skill they belong to. Topics outlive a deleted skill. */
export function learned(items: Items): { date: string; notes: Note[]; topics: (Task & { skill: string })[] }[] {
  const days = new Map<string, { date: string; notes: Note[]; topics: (Task & { skill: string })[] }>()
  const on = (date: string) => { if (!days.has(date)) days.set(date, { date, notes: [], topics: [] }); return days.get(date)! }
  for (const n of all<Note>(items, 'topic').sort(byPos)) on(n.date).notes.push(n)
  for (const t of saved(items).sort(byPos)) { const g = t.goal ? items[t.goal]?.data : undefined; if (t.done && !t.session && g?.study) on(t.done).topics.push({ ...t, skill: g.title as string }) }
  return [...days.values()].sort((a, b) => a.date < b.date ? 1 : -1)
}
export const habits = (items: Items) => all<Habit>(items, 'habit').sort(byPos)
export const cals = (items: Items) => all<Cal>(items, 'settings').filter(c => c.id.startsWith('cal:'))
export const tickId = (habit: string, date: string) => `${habit}:${date}`

export const isTimed = (t: Task): t is Timed => t.start !== undefined && t.len !== undefined
/** `carried` is everything unfinished from earlier days, except things that repeat. It shows on today only, and stays there for the day once ticked. */
export function dayOf(ts: Task[], date: string, today: string) {
  const own = ts.filter(t => t.date === date)
  return {
    todo: own.filter(t => !isTimed(t)),
    timed: own.filter(isTimed).sort((a, b) => a.start - b.start || b.len - a.len),
    carried: date === today ? ts.filter(t => t.date && !t.of && t.date < today && (!t.done || t.done === today)).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : byPos(a, b)) : [],
  }
}

/** How long before a timed thing to be reminded, in minutes. Unset is at the start. */
export const REMIND = [[0, 'At the start'], [5, '5 minutes before'], [10, '10 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [1440, 'The day before'], [-1, 'Never']] as const
export type Reminder = { tag: string; at: number; title: string; body: string }
/** Reminders for the next 30 days, soonest first. */
export function reminders(items: Items, now = new Date()): Reminder[] {
  const today = localToday(now)
  return tasks(items, today, shift(today, 31)).filter(isTimed).flatMap(t => {
    const before = t.remind ?? 0, [y, m, d] = t.date.split('-').map(Number), at = new Date(y, m - 1, d, 0, t.start).getTime() - before * 6e4
    if (t.done || before < 0 || at <= now.getTime() || at > now.getTime() + 30 * DAY) return []
    return [{ tag: t.id, at, title: t.title, body: before === 0 ? `Now, until ${clock((t.start + t.len) % 1440)}` : before === 1440 ? `Tomorrow at ${clock(t.start)}` : `At ${clock(t.start)}` }]
  }).sort((a, b) => a.at - b.at).slice(0, 300)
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
