// Bills and paydays from Headroom, read only. The date rules match Headroom's engine.ts.
import { idx, iso } from './model.ts'

type Rec = { name: string; amount: number; cat: string; freq: string; last?: true; start: string; end?: string; through?: string }
export type Row = { kind: string; id: string; data: Record<string, unknown> }
export type Due = { id: string; name: string; date: string; amount: string; pay: boolean }

const DAYS: Record<string, number> = { weekly: 7, fortnightly: 14, fourweekly: 28 }, MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, yearly: 12 }
const monthOf = (d: string) => +d.slice(0, 4) * 12 + +d.slice(5, 7) - 1
const first = (m: number) => Date.UTC(Math.floor(m / 12), m % 12, 1) / 864e5

function easter(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7, n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114
  return Date.UTC(y, Math.floor(n / 31) - 1, n % 31 + 1) / 864e5
}
/** The last Monday to Friday of a month that isn't a bank holiday in England. */
export function lastWorkday(m: number) {
  const sunday = easter(Math.floor(m / 12)), day = (i: number) => (i + 4) % 7
  let i = first(m + 1) - 1
  while (day(i) % 6 === 0 || i === sunday - 2 || i === sunday + 1 || day(i) === 1 && (m % 12 === 4 || m % 12 === 7) && i + 7 >= first(m + 1)) i--
  return iso(i)
}
function dates(r: Rec, from: string, to: string): string[] {
  const out: string[] = [], last = r.end && r.end < to ? r.end : to
  if (DAYS[r.freq]) { for (let i = idx(r.start); i <= idx(last); i += DAYS[r.freq]) out.push(iso(i)) }
  else if (MONTHS[r.freq]) for (let m = monthOf(r.start); m <= monthOf(last); m += MONTHS[r.freq])
    out.push(r.last ? lastWorkday(m) : iso(first(m) + Math.min(+r.start.slice(8), first(m + 1) - first(m)) - 1))
  return out.filter(d => d >= r.start && d >= from && d <= last)
}
/** What falls due from one date to another, soonest first. Up to `through`, Headroom has already made the entries, so those are
 *  shown as they stand: one that was deleted there is gone here, and one that was changed shows the change. */
export function due(rows: Row[], from: string, to: string): Due[] {
  const currency = String(rows.find(r => r.kind === 'settings')?.data.currency ?? 'GBP')
  const f = new Intl.NumberFormat('en-GB', { style: 'currency', currency }), unit = 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2)
  const income = new Set(rows.filter(r => r.kind === 'cat' && r.data.kind === 'income').map(r => r.id))
  const one = (id: string, name: string, date: string, amount: number, cat: string): Due => ({ id, name, date, amount: f.format(amount / unit).replace(/\.0+$/, ''), pay: income.has(cat) })
  return rows.flatMap(({ kind, id, data }) => {
    if (kind === 'tx') { const t = data as { rec?: string; note: string; date: string; amount: number; cat: string }; return t.rec && t.date >= from && t.date <= to ? [one(id, t.note, t.date, t.amount, t.cat)] : [] }
    if (kind !== 'rec') return []
    const r = data as unknown as Rec
    return dates(r, from, to).filter(d => d > (r.through ?? '')).map(d => one(`${id}:${d}`, r.name, d, r.amount, r.cat))
  }).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
}
