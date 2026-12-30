// Turns a calendar file into what happens on each day, in this device's time zone.
import ICAL from 'ical.js'
import { iso, idx, localToday, shift } from './model.ts'

/** `start` and `len` are minutes; without them it lasts all day. */
export type Meeting = { id: string; title: string; date: string; start?: number; len?: number; where?: string }
export type Calendar = { name: string; on: (date: string) => Meeting[] }

const DAY = 864e5
export function readCalendar(text: string): Calendar {
  const root = new ICAL.Component(ICAL.parse(text))
  for (const z of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(z)
  const list = root.getAllSubcomponents('vevent').map(c => new ICAL.Event(c, { strictExceptions: true, exceptions: [] }))
  // A changed occurrence stands on its own, and its original slot in the series is skipped.
  const changed = new Set(list.filter(e => e.isRecurrenceException()).map(e => `${e.uid} ${e.recurrenceId.toJSDate().getTime()}`))
  const live = list.filter(e => String(e.component.getFirstPropertyValue('status')).toUpperCase() !== 'CANCELLED' && e.startDate)

  /** Everything touching the days from `from` to `to`, split by day. */
  function between(from: string, to: string): Map<string, Meeting[]> {
    const out = new Map<string, Meeting[]>()
    // A day's slack on each side covers time zones.
    const lo = Date.parse(from) - DAY, hi = Date.parse(to) + 2 * DAY
    const put = (e: ICAL.Event, a: ICAL.Time, b: ICAL.Time) => {
      const add = (date: string, rest: object = {}) => {
        if (date < from || date > to) return
        const v: Meeting = { id: `${e.uid} ${a} ${date}`, title: e.summary || 'Busy', date, ...rest, ...(e.location ? { where: e.location } : {}) }
        out.set(date, [...out.get(date) ?? [], v])
      }
      if (a.isDate) {
        const first = a.toString(), last = b.toString() > first ? shift(b.toString(), -1) : first
        for (let d = first < from ? from : first; d <= last && d <= to; d = shift(d, 1)) add(d)
        return
      }
      const s = a.toJSDate(), f = b.toJSDate(), mins = (d: Date) => d.getHours() * 60 + d.getMinutes(), d1 = localToday(s), d2 = localToday(f)
      for (let i = Math.max(idx(d1), idx(from)); i <= Math.min(idx(d2), idx(to)); i++) {
        const d = iso(i), start = d === d1 ? mins(s) : 0, end = d === d2 ? mins(f) : 1440
        if (end > start || d1 === d2) add(d, { start, len: Math.max(15, end - start) })
      }
    }
    for (const e of live) {
      if (!e.isRecurring() || e.isRecurrenceException()) {
        if (e.startDate.toJSDate().getTime() < hi && e.endDate.toJSDate().getTime() >= lo) put(e, e.startDate, e.endDate)
        continue
      }
      const it = e.iterator()
      for (let t = it.next(); t && t.toJSDate().getTime() < hi; t = it.next()) {
        if (changed.has(`${e.uid} ${t.toJSDate().getTime()}`)) continue
        const o = e.getOccurrenceDetails(t)
        if (o.endDate.toJSDate().getTime() >= lo) put(e, o.startDate, o.endDate)
      }
    }
    return out
  }
  const months = new Map<string, Map<string, Meeting[]>>()
  return {
    name: String(root.getFirstPropertyValue('x-wr-calname') ?? 'Calendar'),
    on(date) {
      const m = date.slice(0, 7)
      if (!months.has(m)) months.set(m, between(`${m}-01`, iso(Date.UTC(+m.slice(0, 4), +m.slice(5), 0) / DAY)))
      return months.get(m)!.get(date) ?? []
    },
  }
}
