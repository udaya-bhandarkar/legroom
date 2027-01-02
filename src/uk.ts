// Dates and times in the UK, wherever this runs. For the functions on the server, whose own clock is on UTC.
import { idx } from './model.ts'

export const ZONE = 'Europe/London'
export const wall = (t: number) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t).map(x => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, minute: +p.hour * 60 + +p.minute }
}
export const moment = (date: string, minute: number) => {
  const plain = idx(date) * 864e5 + minute * 6e4, w = wall(plain)
  return plain - (idx(w.date) * 864e5 + w.minute * 6e4 - plain)
}
