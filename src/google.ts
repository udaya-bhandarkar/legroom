// The person's own Google events, as the gcal function hands them over, split into what happens on each day.
import type { Calendar, Meeting } from './calendar.ts'
import { idx, iso, localToday } from './model.ts'

/** The setting that shows the connected Google calendar. Ones added by link have ids of their own. */
export const GOOGLE_CAL = 'cal:google'
/** `start` and `end` are dates for something lasting all day (the end is the day after), and full times otherwise. */
export type Happening = { id: string; title: string; start: string; end: string; where?: string }
type Wall = (t: number) => { date: string; minute: number }
const here: Wall = t => { const d = new Date(t); return { date: localToday(d), minute: d.getHours() * 60 + d.getMinutes() } }

export function readEvents(list: Happening[], wall: Wall = here): Calendar {
  const days = new Map<string, Meeting[]>()
  for (const e of list) {
    const allDay = e.start.length === 10
    const a = allDay ? { date: e.start, minute: 0 } : wall(Date.parse(e.start)), b = allDay ? { date: e.end, minute: 0 } : wall(Date.parse(e.end))
    // A year is the most one thing is spread over.
    for (let i = idx(a.date); i <= Math.min(idx(b.date), idx(a.date) + 366); i++) {
      const date = iso(i), start = date === a.date ? a.minute : 0, end = date === b.date ? b.minute : 1440
      if (end <= start && a.date !== b.date) continue
      const m: Meeting = { id: `${e.id} ${date}`, title: e.title, date, ...allDay ? {} : { start, len: Math.max(15, end - start) }, ...e.where ? { where: e.where } : {} }
      days.set(date, [...days.get(date) ?? [], m])
    }
  }
  return { name: 'Google Calendar', on: date => days.get(date) ?? [] }
}
