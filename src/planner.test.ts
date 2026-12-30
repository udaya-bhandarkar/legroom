process.env.TZ = 'Europe/London'
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { readCalendar } from './calendar.ts'
import { columns, dayOf, fromHere, goals, place, range, since, steps, tasks, weekOf, write, type Task } from './model.ts'
import { due, lastWorkday, type Row as Money } from './money.ts'
import { change, empty, sync, take, type Item, type Local, type Row } from './sync.ts'

const eq: typeof assert.deepEqual = assert.deepEqual
const task = (id: string, o: Partial<Task> = {}): Task => ({ id, title: id, date: '2027-01-06', pos: 0, ...o })

test('a day: unfinished things carry over to today only, and stay for the day once ticked', () => {
  const ts = [task('a'), task('b', { start: 600, len: 60 }), task('old', { date: '2027-01-04' }), task('ticked', { date: '2027-01-04', done: '2027-01-06' }), task('gone', { date: '2027-01-04', done: '2027-01-05' })]
  const d = dayOf(ts, '2027-01-06', '2027-01-06')
  eq([d.todo, d.timed, d.carried].map(l => l.map(t => t.id)), [['a'], ['b'], ['old', 'ticked']])
  eq(dayOf(ts, '2027-01-07', '2027-01-06').carried, [])
  eq(dayOf(ts, '2027-01-04', '2027-01-06').todo.length, 3)
  eq(since('2027-01-04', '2027-01-06'), 'from Monday'); eq(since('2026-12-20', '2027-01-06'), 'from 20 Dec')
  eq([weekOf('2027-01-06')[0], weekOf('2027-01-10')[6]], ['2027-01-04', '2027-01-10'])
})
test('goals: steps take the goal colour, sort by day, and undated ones never land on a day', () => {
  const item = (id: string, kind: Item['kind'], data: object, deleted = false): Item => ({ id, kind, data: { title: id, pos: 0, ...data }, deleted, at: 1 })
  const items = Object.fromEntries([item('g', 'goal', { group: 'run' }), item('old', 'goal', { group: 'es' }, true), item('over', 'goal', { group: 'me', done: '2027-01-01', pos: -1 }),
    item('some', 'task', { date: '', goal: 'g' }), item('late', 'task', { date: '2027-01-10', goal: 'g', group: 'work' }), item('soon', 'task', { date: '2027-01-04', goal: 'g' }), item('lost', 'task', { date: '2027-01-06', goal: 'old', group: 'es' })].map(i => [i.id, i]))
  const ts = tasks(items)
  eq(goals(items).map(g => g.id), ['g', 'over'])
  eq(steps(ts, 'g').map(t => [t.id, t.group]), [['soon', 'run'], ['late', 'run'], ['some', 'run']])
  eq(ts.find(t => t.id === 'lost')!.goal, undefined)
  const d = dayOf(ts, '2027-01-06', '2027-01-06')
  eq([d.todo, d.carried].map(l => l.map(t => t.id)), [['lost'], ['soon']])
})
test('repeats: days come from the series, and one day or all later ones can change', () => {
  let l: Local = empty()
  const save = (list: Omit<Item, 'at'>[]) => { l = change(l, list) }
  const on = (from = '2027-01-04', to = '2027-01-24') => tasks(l.items, from, to).sort((a, b) => a.date < b.date ? -1 : 1).map(t => `${t.date.slice(5)} ${t.title}${t.done ? ' done' : ''}`)
  // Tuesdays and Fridays, from Tuesday 5 January, with the first one done.
  save(write(task('s', { date: '2027-01-05', title: 'A', repeat: [1, 4], done: '2027-01-05' })))
  eq(on(), ['01-05 A done', '01-08 A', '01-12 A', '01-15 A', '01-19 A', '01-22 A'])
  eq(on('2027-01-15', '2027-01-15'), ['01-05 A done', '01-15 A'])
  // Move one, skip one, finish a later one early.
  const day = (d: string) => tasks(l.items, d, d).find(t => t.id === `s:${d}`)!
  save(write({ ...day('2027-01-08'), date: '2027-01-09' }))
  save(write(day('2027-01-15')).map(i => ({ ...i, deleted: true })))
  save(write({ ...day('2027-01-22'), done: '2027-01-12' }))
  eq(on(), ['01-05 A done', '01-09 A', '01-12 A', '01-19 A', '01-22 A done'])
  eq(dayOf(tasks(l.items, '2027-01-04', '2027-01-20'), '2027-01-20', '2027-01-20').carried, [])
  // From the 12th on it is B. Nothing earlier changes, the skipped day stays skipped, the finished one stays.
  save(fromHere(l.items, 's:2027-01-12', { ...day('2027-01-12'), id: 'n', of: undefined, title: 'B', repeat: [1, 4] }))
  eq(on('2027-01-04', '2027-01-31'), ['01-05 A done', '01-09 A', '01-12 B', '01-19 B', '01-22 A done', '01-26 B', '01-29 B'])
  save(fromHere(l.items, 'n:2027-01-26', null))
  eq(on('2027-01-04', '2027-03-31').length, 5)
  save(fromHere(l.items, 'n:2027-01-12', null))
  eq(on('2027-01-04', '2027-03-31'), ['01-05 A done', '01-09 A', '01-22 A done'])
})
test('hours: overlaps sit side by side, times stay inside the day', () => {
  const c = columns([{ start: 0, len: 60 }, { start: 30, len: 60 }, { start: 60, len: 30 }, { start: 90, len: 30 }])
  eq(c.map(x => [x.col, x.of]), [[0, 2], [1, 2], [0, 2], [0, 1]])
  eq([place(-20, 60), place(1439, 60), place(607, 60)], [0, 1380, 600])
  eq([range([]), range([{ start: 390, len: 30 }, { start: 1380, len: 60 }])], [[8, 22], [6, 24]])
})
test('money: Headroom dates and amounts', () => {
  eq([lastWorkday(2027 * 12), lastWorkday(2027 * 12 + 4), lastWorkday(2024 * 12 + 2)], ['2027-01-29', '2027-05-28', '2024-03-28'])
  const rows: Money[] = [
    { kind: 'settings', id: 'main', data: { currency: 'GBP' } }, { kind: 'cat', id: 'salary', data: { kind: 'income' } },
    { kind: 'rec', id: 'b', data: { name: 'Broadband', amount: 3200, cat: 'utilities', freq: 'monthly', start: '2026-10-31' } },
    { kind: 'rec', id: 'p', data: { name: 'Pay', amount: 210050, cat: 'salary', freq: 'monthly', last: true, start: '2026-10-01' } },
    { kind: 'rec', id: 'w', data: { name: 'Ended', amount: 100, cat: 'other', freq: 'weekly', start: '2027-01-01', end: '2027-01-20' } }]
  eq(due(rows, '2027-02-25', '2027-02-28').map(d => [d.name, d.date, d.amount, d.pay]), [['Pay', '2027-02-26', '£2,100.50', true], ['Broadband', '2027-02-28', '£32', false]])
  eq(due([], '2027-01-01', '2027-02-01'), [])
})

const A = '00000000-0000-0000-0000-00000000000a', B = '00000000-0000-0000-0000-00000000000b'
let db: PGlite
before(async () => {
  db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create schema auth; grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated; alter default privileges in schema public grant all on functions to anon, authenticated;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
    create publication supabase_realtime; create schema extensions;
    create function extensions.http_set_curlopt(text, text) returns boolean language sql as 'select true';
    create function extensions.http_get(url text) returns table (status integer, content text) language sql as $$ select case when url like '%gone%' then 404 else 200 end, 'BEGIN:VCALENDAR ' || url $$;
    insert into auth.users values ('${A}'), ('${B}');`)
  await db.exec(readFileSync(new URL('../supabase/migrations/20261230200000_planner.sql', import.meta.url), 'utf8'))
  // Supabase's web-fetching extension isn't in the local Postgres, so the stand-ins above take its place.
  await db.exec(readFileSync(new URL('../supabase/migrations/20261230230000_planner_calendars.sql', import.meta.url), 'utf8').replace(/^create extension.*$/m, ''))
})
const as = <T,>(uid: string, sql: string, args: unknown[] = []) => db.transaction(async t => {
  await t.exec(`set local role ${uid ? 'authenticated' : 'anon'}; set local request.uid = '${uid}'`)
  return (await t.query<T>(sql, args)).rows
})
const nums = (r: Row[]) => r.map(x => ({ ...x, at: Number(x.at), rev: Number(x.rev) }))
function device(uid: string) {
  const d = {
    l: empty() as Local, during: undefined as (() => void) | undefined,
    pull: async (after: number, n: number) => nums(await as<Row>(uid, 'select id, kind, data, deleted, at, rev from planner_items where rev > $1 order by rev limit $2', [after, n])),
    push: async (c: Item[]) => { const r = nums(await as<Row>(uid, 'select * from planner_push($1::jsonb)', [JSON.stringify(c)])); d.during?.(); d.during = undefined; return r },
    read: () => d.l, update: (f: (l: Local) => Local) => { d.l = f(d.l) },
    set: (id: string, title: string, at = Date.now(), deleted = false) => { d.l = change(d.l, [{ id, kind: 'task', data: { title }, deleted }], at) },
    sync: () => sync(d, d),
  }
  return d
}
test('sync: devices agree, the newest change wins, and nothing made mid-send is lost', async () => {
  const a = device(A), b = device(A), t = Date.now() - 60000
  a.set('x', 'one', t); await a.sync(); await b.sync()
  assert.equal(b.l.items.x.data.title, 'one')
  a.set('x', 'older', t + 1000); b.set('x', 'newer', t + 2000)
  await b.sync(); await a.sync(); await b.sync()
  eq([a.l.items.x.data.title, b.l.items.x.data.title, a.l.unsent, b.l.unsent], ['newer', 'newer', [], []])
  a.set('x', 'sent', t + 3000); a.during = () => a.set('x', 'typed since', t + 4000)
  await a.sync(); await b.sync()
  assert.equal(b.l.items.x.data.title, 'typed since')
  b.set('x', '', t + 5000, true); await b.sync(); await a.sync()
  assert.equal(a.l.items.x.deleted, true)
})
test('sync: a fast clock cannot win for ever, and many changes page through', async () => {
  const a = device(A), b = device(A)
  a.set('fast', 'future', Date.now() + 9e8); await a.sync(); await b.sync()
  b.set('fast', 'now'); await b.sync(); await a.sync()
  assert.equal(a.l.items.fast.data.title, 'now')
  for (let i = 0; i < 1100; i++) a.set(`n${i}`, 'n')
  await a.sync(); await b.sync()
  eq([a.l.unsent.length, Object.keys(b.l.items).filter(k => /^n\d/.test(k)).length], [0, 1100])
  assert.equal(take(a.l, []).unsent.length, 0)
})
test('privacy: people see only their own planner and cannot write to the table directly', async () => {
  eq(await as(B, 'select * from planner_items'), [])
  for (const u of [A, B]) for (const q of ['delete from planner_items', 'update planner_items set deleted = true', `insert into planner_items values ('${A}','z','task','{}',false,1,1)`]) await assert.rejects(as(u, q), /permission denied/)
  await assert.rejects(as('', 'select * from planner_items'), /permission denied/); await assert.rejects(as('', `select * from planner_push('[]')`), /permission denied/)
  const b = device(B); b.set('x', 'mine'); await b.sync()
  eq((await as<{ data: { title: string } }>(B, 'select data from planner_items')).map(r => r.data.title), ['mine'])
  await assert.rejects(as(A, `select * from planner_push('[{"id":"q","kind":"nope","data":{},"at":1}]')`), /check constraint/)
})

test('calendars: links are private, only Google addresses are accepted, and each person has their own', async () => {
  const link = 'https://calendar.google.com/calendar/ical/me%40gmail.com/private-0a1b2c/basic.ics'
  const add = (u: string, id: string, l: string) => as(u, 'select planner_add_calendar($1, $2)', [id, l]), get = (u: string, id: string) => as<{ t: string }>(u, 'select planner_calendar($1) as t', [id]).then(r => r[0].t)
  await add(A, 'c', link); assert.equal(await get(A, 'c'), `BEGIN:VCALENDAR ${link}`); assert.equal(await get(B, 'c'), null)
  for (const l of ['http://localhost/basic.ics', 'https://calendar.google.com.evil.com/calendar/ical/a/public/basic.ics', 'https://calendar.google.com/calendar/ical/a/../../x/public/basic.ics', `${link}?x=1`, `${link}\nx`, '']) await assert.rejects(add(A, 'x', l), /Not a Google calendar link/)
  await add(A, 'g', 'https://calendar.google.com/calendar/ical/gone/public/basic.ics'); await assert.rejects(get(A, 'g'), /did not return/)
  for (const u of [A, B]) await assert.rejects(as(u, 'select * from planner_calendars'), /permission denied/)
  await assert.rejects(get('', 'c'), /permission denied/); await assert.rejects(add('', 'c', link), /permission denied/)
  await as(B, `select planner_remove_calendar('c')`); assert.ok(await get(A, 'c'))
  await as(A, `select planner_remove_calendar('c')`); assert.equal(await get(A, 'c'), null)
})
test('calendar files: time zones, repeats, changed and cancelled dates, all-day and overnight', () => {
  const ev = (...l: string[]) => ['BEGIN:VEVENT', ...l, 'END:VEVENT']
  const c = readCalendar(['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Work',
    'BEGIN:VTIMEZONE', 'TZID:America/New_York', 'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT', 'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD', 'END:VTIMEZONE',
    ...ev('UID:ny', 'SUMMARY:New York', 'DTSTART;TZID=America/New_York:20270106T090000', 'DTEND;TZID=America/New_York:20270106T100000'),
    ...ev('UID:summer', 'SUMMARY:Summer', 'DTSTART:20270701T090000Z', 'DTEND:20270701T093000Z'),
    ...ev('UID:w', 'SUMMARY:Weekly', 'DTSTART:20260107T100000Z', 'DTEND:20260107T110000Z', 'RRULE:FREQ=WEEKLY', 'EXDATE:20270113T100000Z'),
    ...ev('UID:w', 'SUMMARY:Weekly moved', 'RECURRENCE-ID:20270120T100000Z', 'DTSTART:20270121T150000Z', 'DTEND:20270121T160000Z'),
    ...ev('UID:x', 'SUMMARY:Off', 'STATUS:CANCELLED', 'DTSTART:20270106T100000Z', 'DTEND:20270106T110000Z'),
    ...ev('UID:h', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20270130', 'DTEND;VALUE=DATE:20270202'),
    ...ev('UID:n', 'SUMMARY:Night', 'DTSTART:20270115T230000Z', 'DTEND:20270116T010000Z'),
    ...ev('UID:m', 'SUMMARY:To midnight', 'DTSTART:20270118T220000Z', 'DTEND:20270119T000000Z'),
    'END:VCALENDAR'].join('\r\n'))
  const on = (d: string) => c.on(d).map(e => [e.title, e.start, e.len])
  assert.equal(c.name, 'Work')
  eq(on('2027-01-06'), [['New York', 840, 60], ['Weekly', 600, 60]])
  eq(on('2027-07-01'), [['Summer', 600, 30]])
  eq([on('2027-01-13'), on('2027-01-20')], [[], []]); eq(on('2027-01-21'), [['Weekly moved', 900, 60]]); eq(on('2027-01-27'), [['Weekly', 600, 60]])
  eq(['2027-01-29', '2027-01-30', '2027-02-01', '2027-02-02'].map(d => on(d).length), [0, 1, 1, 0])
  eq([on('2027-01-15'), on('2027-01-16')], [[['Night', 1380, 60]], [['Night', 0, 60]]])
  eq([on('2027-01-18'), on('2027-01-19')], [[['To midnight', 1320, 120]], []])
})
