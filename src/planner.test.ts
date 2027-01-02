process.env.TZ = 'Europe/London'
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { readCalendar } from './calendar.ts'
import { columns, dayOf, fromHere, goals, place, range, reminders, shift, since, steps, tasks, web, weekOf, whole, write, type Task } from './model.ts'
import { due, lastWorkday, type Row as Money } from './money.ts'
import { answer, handle, moment, type Db } from '../supabase/functions/mcp/index.ts'
import { emptyState, leftToSpend, limitFor, type State } from '../../ledger-2027/src/engine.ts'
import { budgetLines } from '../../ledger-2027/src/figures.ts'
import { fromRecords, toRecords } from '../../ledger-2027/src/sync.ts'
import { eventId, fromEvent, handle as gcal, happenings, type GEvent } from '../supabase/functions/gcal/index.ts'
import { readEvents } from './google.ts'
import { seal, sign, to64 } from '../supabase/functions/remind/index.ts'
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
  save(whole(l.items, 's'))
  eq(on('2027-01-04', '2027-03-31'), [])
})
test('reminders: what is coming up, in local time, with done and silenced things left out', () => {
  const item = (t: Task): [string, Item] => [t.id, { id: t.id, kind: 'task', data: (({ id: _, ...d }) => d)(t), deleted: false, at: 1 }]
  const at = { start: 600, len: 60 }, items = Object.fromEntries([task('now', at), task('gone', { start: 480, len: 60 }), task('done', { ...at, done: '2027-01-06' }), task('quiet', { ...at, remind: -1 }), task('untimed'),
    task('early', { ...at, date: '2027-01-07', remind: 1440, start: 660 }), task('far', { ...at, date: '2027-03-01' }), task('summer', { ...at, date: '2027-01-20', remind: 30 }), task('weekly', { ...at, date: '2027-01-08', repeat: [4] })].map(item))
  const list = reminders(items, new Date('2027-01-06T09:00:00Z'))
  eq(list.map(r => `${r.tag} ${new Date(r.at).toISOString().slice(5, 16)} ${r.body}`), ['now 01-06T10:00 Now, until 11:00', 'early 01-06T11:00 Tomorrow at 11:00', 'weekly:2027-01-08 01-08T10:00 Now, until 11:00', 'weekly:2027-01-15 01-15T10:00 Now, until 11:00', 'summer 01-20T09:30 At 10:00', 'weekly:2027-01-22 01-22T10:00 Now, until 11:00', 'weekly:2027-01-29 01-29T10:00 Now, until 11:00'])
  eq(new Date(reminders(Object.fromEntries([item(task('bst', { ...at, date: '2027-07-06' }))]), new Date('2027-07-06T00:00:00Z'))[0].at).toISOString(), '2027-07-06T09:00:00.000Z')
})
test('reminders: messages are sealed and signed the standard way', async () => {
  // The worked example in RFC 8291.
  const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64url')), pub = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', b = bytes(pub)
  const jwk = { kty: 'EC', crv: 'P-256', x: to64(b.slice(1, 33)), y: to64(b.slice(33)) }, ec = { name: 'ECDH', namedCurve: 'P-256' }
  const pair = { publicKey: await crypto.subtle.importKey('jwk', jwk, ec, true, []), privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, ec, true, ['deriveBits']) }
  const out = await seal('When I grow up, I want to be a watermelon', 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg', pair, bytes('DGv6ra1nlYgDCS1FRnbzlw'))
  assert.equal(to64(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair
  const [, head, body, sig] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=/.exec(await sign('https://fcm.googleapis.com/fcm/send/x', await crypto.subtle.exportKey('jwk', keys.privateKey), 'https://a.example', 0))!
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, keys.publicKey, bytes(sig), Buffer.from(`${head}.${body}`)))
  eq(JSON.parse(Buffer.from(body, 'base64url').toString()), { aud: 'https://fcm.googleapis.com', exp: 43200, sub: 'https://a.example' })
})
test('links: https can be left out, anything else is refused', () => {
  eq(['youtube.com/watch?v=1', ' https://a.example/b ', 'http://a.example', '', 'course', 'javascript:alert(1)', 'a b.com'].map(v => web(v)), ['https://youtube.com/watch?v=1', 'https://a.example/b', 'http://a.example/', undefined, undefined, undefined, undefined])
})
test('hours: overlaps sit side by side, times stay inside the day', () => {
  const c = columns([{ start: 0, len: 60 }, { start: 30, len: 60 }, { start: 60, len: 30 }, { start: 90, len: 30 }])
  eq(c.map(x => [x.col, x.of]), [[0, 2], [1, 2], [0, 2], [0, 1]])
  const short = [{ start: 0, len: 15 }, { start: 15, len: 15 }, { start: 45, len: 15 }]
  eq([columns(short), columns(short, 22)].map(l => l.map(x => [x.col, x.of])), [[[0, 1], [0, 1], [0, 1]], [[0, 2], [1, 2], [0, 1]]])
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
  // Entries Headroom has made: October's pay was deleted, November's changed, and lunch doesn't repeat.
  const made: Money[] = [...rows.slice(0, 2), { kind: 'rec', id: 'p', data: { ...rows[3].data, through: '2026-12-01' } },
    { kind: 'tx', id: 'p:2026-11-30', data: { rec: 'p', note: 'Pay', date: '2026-11-27', amount: 200000, cat: 'salary' } }, { kind: 'tx', id: 'l', data: { note: 'Lunch', date: '2026-11-27', amount: 900, cat: 'eating' } }]
  eq(due(made, '2026-10-01', '2026-12-31').map(d => [d.date, d.amount]), [['2026-11-27', '£2,000'], ['2026-12-31', '£2,100.50']])
})

const A = '00000000-0000-0000-0000-00000000000a', B = '00000000-0000-0000-0000-00000000000b'
let db: PGlite
before(async () => {
  db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated; alter default privileges in schema public grant all on functions to anon, authenticated;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.uid', true), ''), nullif(current_setting('request.jwt.claim.sub', true), ''))::uuid $$;
    create publication supabase_realtime; create schema extensions;
    create function extensions.http_set_curlopt(text, text) returns boolean language sql as 'select true';
    create function extensions.http_get(url text) returns table (status integer, content text) language sql as $$ select case when url like '%gone%' then 404 else 200 end, 'BEGIN:VCALENDAR ' || url $$;
    create table public.calls (url text); create function extensions.http_post(url text, body text, type text) returns void language sql as $$ insert into public.calls values (url) $$;
    create schema cron; create table cron.job_run_details (end_time timestamptz); create function cron.schedule(text, text, text) returns bigint language sql as 'select 1::bigint';
    insert into auth.users values ('${A}'), ('${B}');`)
  await db.exec(readFileSync(new URL('../supabase/migrations/20261230200000_planner.sql', import.meta.url), 'utf8'))
  await db.exec(readFileSync(new URL('./headroom.test.sql', import.meta.url), 'utf8'))
  // Supabase's web-fetching extension isn't in the local Postgres, so the stand-ins above take its place.
  await db.exec(readFileSync(new URL('../supabase/migrations/20261230230000_planner_calendars.sql', import.meta.url), 'utf8').replace(/^create extension.*$/m, ''))
  await db.exec(readFileSync(new URL('../supabase/migrations/20261231000000_planner_reminders.sql', import.meta.url), 'utf8').replace(/^create extension.*$/m, ''))
  for (const f of ['20270101220000_planner_google', '20270102010000_planner_google_more']) await db.exec(readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), 'utf8'))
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
test('reminders: kept privately, sent once when due, only to that person', async () => {
  const p = 'p'.repeat(87), k = 'k'.repeat(22), url = (x: string) => `https://fcm.googleapis.com/fcm/send/${x}`
  const device = (u: string, e: string) => as(u, 'select planner_device($1, $2, $3)', [e, p, k]), remind = (u: string, l: object[]) => as(u, 'select planner_remind($1)', [JSON.stringify(l)])
  await device(A, url('a')); await device(A, url('a')); await device(B, url('b'))
  for (const e of ['http://fcm.googleapis.com/x', 'https://evil.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://evil.com/.push.apple.com/']) await assert.rejects(device(A, e), /check constraint/)
  const soon = Date.now() + 6e4, r = (tag: string, at = soon) => ({ tag, at, title: tag, body: '' })
  await remind(A, [r('old')]); await remind(A, [r('x'), r('y', soon + 6e5), r('late', 1)]); await remind(B, [r('z')])
  for (const q of ['select * from planner_devices', 'select * from planner_reminders', 'select * from planner_push_key', 'select * from planner_due()', `select planner_gone('x')`, 'select planner_ring()']) for (const u of [A, '']) await assert.rejects(as(u, q), /permission denied/)
  await assert.rejects(remind('', []), /permission denied/)
  await db.exec('select planner_ring()'); eq((await db.query('select * from calls')).rows, [])
  await db.exec(`update planner_reminders set at = at - interval '2 minutes'; select planner_ring()`); eq((await db.query('select * from calls')).rows.length, 1)
  const due = async () => (await db.query<{ tag: string; endpoint: string }>('select * from planner_due()')).rows.map(d => [d.tag, d.endpoint.slice(-1)]).sort()
  eq(await due(), [['x', 'a'], ['z', 'b']]); eq(await due(), [])
  // A device handed to someone else stops ringing for the first person.
  await device(B, url('a')); await remind(A, [r('x')]); await db.exec(`update planner_reminders set at = now()`); eq(await due(), [])
})

// ---------- Google Calendar ----------
/** A stand-in for Google, the sign-in check and the storage's web address, over the real database rules. */
const G = { events: new Map<string, GEvent & Record<string, any>>(), main: [] as GEvent[], calendar: '', made: 0, writes: 0, dead: false, scope: '', fail: 0, email: '', revoked: [] as string[], gone: '', more: {} as Record<string, GEvent[]> }
const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/calendar.events.owned.readonly'
const service = <T,>(sql: string, args: unknown[] = []) => db.transaction(async t => { await t.exec('set local role service_role'); return (await t.query<T>(sql, args)).rows })
const merge = (e: any, b: any) => { const out = { ...e, ...b, updated: new Date().toISOString() }; for (const k of ['start', 'end']) if (b[k]) out[k] = Object.fromEntries(Object.entries({ ...e[k], ...b[k] }).filter(([, v]) => v !== null)); return out }
async function web2(at: string, { method = 'GET', body, headers = {} }: RequestInit = {}): Promise<Response> {
  const u = new URL(at), q = u.searchParams, json = (x: unknown, status = 200) => status === 204 ? new Response(null, { status }) : Response.json(x, { status }), eqs = (k: string) => q.get(k)?.slice(3)
  const data = typeof body === 'string' ? JSON.parse(body) : undefined
  if (u.pathname === '/auth/v1/user') { const id = (headers as any).authorization.slice(7); return id ? json({ id }) : json({}, 401) }
  if (u.host === 'oauth2.googleapis.com') {
    const f = body as URLSearchParams, key = f.get('refresh_token') ?? ''
    if (u.pathname === '/revoke') { G.revoked.push(f.get('token')!); return json({}) }
    if (G.dead || key && key === G.gone) return json({ error: 'invalid_grant' }, 400)
    return json({ access_token: key || 'x', ...f.get('code') ? { refresh_token: `r${G.email}`, scope: G.scope, ...G.email ? { id_token: `h.${Buffer.from(JSON.stringify({ email: G.email })).toString('base64url')}.s` } : {} } : {} })
  }
  if (u.host === 'www.googleapis.com') {
    const [, cal, , id] = u.pathname.split('/calendar/v3/')[1].split('/').map(decodeURIComponent)
    if (method !== 'GET') { G.writes++; if (G.fail && !--G.fail) return json({}, 400) }
    if (!cal) { G.calendar = `cal${++G.made}`; G.events.clear(); return json({ id: G.calendar }) }
    if (cal === 'primary') return json({ items: G.more[(headers as any).authorization.slice(7)] ?? G.main })
    if (cal !== G.calendar) return json({}, 404)
    if (!u.pathname.includes('/events')) return json({ id: cal })
    const had = G.events.get(id ?? data?.id)
    if (method === 'POST') { if (had) return json({}, 409); G.events.set(data.id, merge({ status: 'confirmed' }, data)); return json(G.events.get(data.id)) }
    if (!id) return json({ items: [...G.events.values()].filter(e => e.status !== 'cancelled' && Date.parse(e.start.dateTime ?? e.start.date!) < Date.parse(q.get('timeMax')!) && Date.parse(e.end.dateTime ?? e.end.date!) > Date.parse(q.get('timeMin')!)) })
    if (!had) return json({}, 404)
    if (method === 'DELETE') { if (had.status === 'cancelled') return json({}, 410); had.status = 'cancelled'; return json(null, 204) }
    if (method !== 'GET') G.events.set(id, merge(had, data))
    return json(G.events.get(id))
  }
  const path = u.pathname.split('/rest/v1/')[1], me = eqs('user_id')
  if (path === 'rpc/planner_google_claim') return json(await service('select * from planner_google_claim($1)', [data.who ?? null]))
  if (path === 'rpc/planner_google_save') { await service('select planner_google_save($1, $2::jsonb, $3::jsonb)', [data.who, JSON.stringify(data.changes), JSON.stringify(data.list)]); return json(null, 204) }
  if (path === 'planner_items') return json(nums(await service<Row>('select id, kind, data, deleted, at, rev from planner_items where user_id = $1 and rev > $2 order by rev limit 500', [me, q.get('rev')!.slice(3)])))
  if (path === 'planner_google_links' && method === 'GET') return json(await service('select item, event, mine, theirs from planner_google_links where user_id = $1 order by item limit 500 offset $2', [me, q.get('offset')]))
  if (path === 'planner_google_links' && method === 'DELETE') { await service('delete from planner_google_links where user_id = $1 and ($2::jsonb is null or $2::jsonb ? item)', [me, q.has('item') ? `[${q.get('item')!.slice(4, -1)}]` : null]); return json(null, 204) }
  if (path === 'planner_google_links') { for (const l of data) await service('insert into planner_google_links values ($1,$2,$3,$4,$5) on conflict (user_id, item) do update set event = excluded.event, mine = excluded.mine, theirs = excluded.theirs', [l.user_id, l.item, l.event, l.mine, l.theirs]); return json(null, 204) }
  if (path === 'planner_google' && method === 'GET') return json(await service('select * from planner_google where user_id = $1', [me]))
  if (path.startsWith('planner_google_more')) {
    if (method === 'GET') return json(await service('select id, email, refresh from planner_google_more where user_id = $1 order by email', [me]))
    if (method === 'DELETE') { await service('delete from planner_google_more where user_id = $1 and id = $2', [me, eqs('id')]); return json(null, 204) }
    eq([q.get('on_conflict'), (headers as any).prefer], ['user_id,email', 'resolution=merge-duplicates,return=representation'])
    return json(await service('insert into planner_google_more (user_id, email, refresh) values ($1,$2,$3) on conflict (user_id, email) do update set refresh = excluded.refresh returning *', [data.user_id, data.email, data.refresh]), 201)
  }
  const keys = Object.keys(data), set = keys.map((k, i) => `${k} = $${i + 1}`).join(', '), values = keys.map(k => data[k])
  await (method === 'PATCH' ? service(`update planner_google set ${set} where user_id = '${me}'`, values) : service(`insert into planner_google (${keys}) values (${keys.map((_, i) => `$${i + 1}`)}) on conflict (user_id) do update set ${set}`, values))
  return json(null, 204)
}
const google = async (uid: string, body: object) => {
  const going: Promise<unknown>[] = []
  const r = await gcal(new Request('https://x.example', { method: 'POST', headers: { authorization: `Bearer ${uid}` }, body: JSON.stringify(body) }), { url: 'https://db.example', anon: 'a', service: 's', secret: 'z' }, p => { going.push(p) }, web2)
  await Promise.all(going); return r.json()
}
const gtime = (date: string, t: string) => ({ dateTime: `${date}T${t}:00`, timeZone: 'Europe/London' })

test('google: both sides stay the same, whichever one changes', async () => {
  await db.exec('delete from planner_items'); Object.assign(G, { scope: SCOPE })
  const d = device(A), day = UK(3), put = (t: Task) => { d.l = change(d.l, write(t)) }, show = (e: GEvent) => { const p = fromEvent(e); return [p.title, p.date, p.start, p.len, p.note] }
  const live = () => [...G.events.values()].filter(e => e.status !== 'cancelled'), event = async (id: string) => G.events.get(await eventId(id))!
  const go = async () => { await d.sync(); const r = await google(A, { action: 'sync' }); await d.sync(); return r }
  const mine = (id: string) => tasks(d.l.items, UK(0), UK(30)).find(t => t.id === id)
  const edit = (e: GEvent, o: object) => G.events.set(e.id, { ...e, ...o, updated: new Date(Date.now() + 1000).toISOString() })

  put({ id: 'gym', title: 'Gym', date: day, pos: 1, start: 1140, len: 60, note: 'Bring a < b', group: 'run', remind: 10 }); put({ id: 'milk', title: 'Milk', date: day, pos: 2 }); put({ id: 'late', title: 'Late', date: day, pos: 3, start: 1380, len: 60 })
  await d.sync(); eq(await google(A, { action: 'sync' }), { on: false })
  eq((await google(A, { action: 'connect', code: 'c', redirect: 'x' })).on, true)
  // Only what has a time goes.
  eq(live().map(show).sort(), [['Gym', day, 1140, 60, 'Bring a < b'], ['Late', day, 1380, 60, '']])
  const writes = G.writes; eq(await go(), { on: true, sent: 0, got: 0, more: false, trouble: null }); assert.equal(G.writes, writes)

  // Here to there, and there to here. What Google doesn't hold is kept.
  put({ ...mine('gym')!, start: 1200 }); await go(); eq(show(await event('gym')), ['Gym', day, 1200, 60, 'Bring a < b'])
  edit(await event('gym'), { summary: 'Gym with Sam', start: gtime(UK(4), '07:00'), end: gtime(UK(4), '08:30') }); await go()
  const gym = mine('gym')!; eq([gym.title, gym.date, gym.start, gym.len, gym.note, gym.group, gym.remind], ['Gym with Sam', UK(4), 420, 90, 'Bring a < b', 'run', 10])
  eq((await db.query<{ title: string; at: Date }>(`select title, at from planner_reminders where title like 'Gym%'`)).rows.map(r => r.at.getTime()), [moment(UK(4), 410)])
  // A new title there and a new time here are both kept. For the same part, the newest wins.
  edit(await event('gym'), { summary: 'Swim' }); put({ ...gym, start: 480 }); await go()
  eq([mine('gym')!.title, mine('gym')!.start, show(await event('gym')).slice(0, 3)], ['Swim', 480, ['Swim', UK(4), 480]])
  G.events.set((await event('gym')).id, { ...await event('gym'), summary: 'Old', updated: '2020-01-01T00:00:00Z' }); put({ ...mine('gym')!, title: 'New' }); await go()
  eq([mine('gym')!.title, (await event('gym')).summary], ['New', 'New'])

  // Made there, all day and repeating ones too.
  const made = { status: 'confirmed', updated: new Date().toISOString() }
  G.events.set('abc', { ...made, id: 'abc', summary: 'Dentist', description: 'Ring<br>first &amp; ask', start: gtime(day, '10:00'), end: gtime(day, '10:30') }); G.events.set('day', { ...made, id: 'day', summary: 'Trip', start: { date: day }, end: { date: UK(4) } })
  for (const n of [5, 60]) G.events.set(`r_${n}`, { ...made, id: `r_${n}`, recurringEventId: 'r', summary: 'Class', start: gtime(UK(n), '10:00'), end: gtime(UK(n), '11:00') })
  await go(); const t = mine('gabc')!; eq([t.title, t.date, t.start, t.len, t.note], ['Dentist', day, 600, 30, 'Ring\nfirst & ask']); eq([mine('gday')!.start, !!mine('gr_5'), !!d.l.items.gr_60], [undefined, true, false])
  eq((await go()).sent, 0)

  // Deleted on either side, and brought back.
  put({ ...mine('late')!, title: 'Late' }); d.l = change(d.l, [{ ...d.l.items.late, deleted: true }]); (await event('gym')).status = 'cancelled'; await go()
  eq([(await event('late')).status, mine('gym')], ['cancelled', undefined])
  d.l = change(d.l, [{ ...d.l.items.late, deleted: false }]); await go(); eq([(await event('late')).status, mine('late')!.start], ['confirmed', 1380])
  // Losing its time makes it last all day. A day far ahead is still followed.
  put({ ...mine('late')!, start: undefined, len: undefined }); await go(); eq((await event('late')).start, { date: day })
  await service('delete from planner_google_links where user_id = $1', [B]); eq(await as(B, 'select * from planner_items').then(r => r.length), 0)
})
test('google: one day of something that repeats can move there, and a sync cut short makes no copies', async () => {
  await db.exec('delete from planner_items; delete from planner_google; delete from planner_google_links'); G.events.clear()
  const d = device(A), live = () => [...G.events.values()].filter(e => e.status !== 'cancelled'), on = (n: number) => tasks(d.l.items, UK(n), UK(n)).filter(t => t.date === UK(n))
  d.l = change(d.l, write({ id: 's', title: 'Run', date: UK(0), pos: 1, start: 420, len: 30, repeat: [0, 1, 2, 3, 4, 5, 6] })); await d.sync()
  G.fail = 10; await google(A, { action: 'connect', code: 'c', redirect: 'x' })
  eq([live().length, (await google(A, { action: 'status' })).trouble], [8, 'other'])
  await google(A, { action: 'sync' }); eq([live().length, (await google(A, { action: 'status' })).trouble], [31, null])
  const e = G.events.get(await eventId(`s:${UK(2)}`))!, x = G.events.get(await eventId(`s:${UK(3)}`))!
  Object.assign(e, { start: gtime(UK(2), '09:00'), end: gtime(UK(2), '09:30'), updated: new Date().toISOString() }); x.status = 'cancelled'
  await google(A, { action: 'sync' }); await d.sync()
  eq([1, 2, 3, 4].map(n => on(n).map(t => t.start)), [[420], [540], [], [420]])
  eq([live().length, (await google(A, { action: 'sync' })).sent], [30, 0])
})
test('google: trouble never deletes anything, and the keys stay private', async () => {
  const count = async () => (await db.query('select 1 from planner_items where not deleted')).rows.length, n = await count(), was = G.calendar, writes = G.writes
  G.calendar = 'gone'; eq((await google(A, { action: 'sync' })).trouble, 'calendar'); eq([await count(), G.writes], [n, writes])
  G.calendar = was; G.dead = true; eq((await google(A, { action: 'sync' })).trouble, 'signin'); assert.equal((await google(A, { action: 'events', from: UK(0), to: UK(1) })).trouble, 'signin')
  // Nobody is asked again and again after Google says no.
  await db.exec(`update planner_google set tried = null`); await google('', { action: 'all' }); eq((await db.query('select tried from planner_google')).rows, [{ tried: null }])
  G.dead = false; eq((await google('', { action: 'sync' })).error, 'Sign in first')
  for (const u of [A, B, '']) for (const q of ['select * from planner_google', 'select * from planner_google_more', 'select * from planner_google_links', 'select * from planner_google_claim()', `select planner_google_save('${A}', '[]', '[]')`, 'select planner_google_ring()']) await assert.rejects(as(u, q), /permission denied/)
  G.scope = SCOPE.split(' ')[0]; eq(await google(B, { action: 'connect', code: 'c', redirect: 'x' }), { on: false, trouble: 'boxes' }); G.scope = SCOPE
  // Connecting again carries on with the same calendar. Nothing is sent twice.
  const made = G.made; eq(await google(A, { action: 'off' }), { on: false }); eq((await google(A, { action: 'connect', code: 'c', redirect: 'x' })).on, true); eq([G.made, G.writes], [made, writes])
  // Everyone due is done once, and then not again for a while.
  await db.exec(`update planner_google set synced = null, tried = null`); await google('', { action: 'all' }); assert.ok((await google(A, { action: 'status' })).synced)
  eq((await service('select * from planner_google_claim()')).length, 0)
})
test('google: the main calendar shows, over midnight and all day, without what was turned down', async () => {
  const ev = (id: string, start: object, end: object, more = {}) => ({ id, summary: id, start, end, ...more })
  G.main = [ev('a', { dateTime: '2027-07-01T09:00:00Z' }, { dateTime: '2027-07-01T10:00:00Z' }, { location: 'Leeds' }), ev('n', { dateTime: '2027-01-15T23:00:00Z' }, { dateTime: '2027-01-16T01:00:00Z' }), ev('h', { date: '2027-01-30' }, { date: '2027-02-01' }), ev('no', { date: '2027-01-30' }, { date: '2027-01-31' }, { attendees: [{ self: true, responseStatus: 'declined' }] })]
  const c = readEvents(happenings(G.main)), on = (d: string) => c.on(d).map(m => [m.title, m.start, m.len])
  eq(['2027-07-01', '2027-01-15', '2027-01-16', '2027-01-30', '2027-01-31', '2027-02-01'].map(on), [[['a', 600, 60]], [['n', 1380, 60]], [['n', 0, 60]], [['h', undefined, undefined]], [['h', undefined, undefined]], []])
  const see = (await claude(A).use('planner_see', { from: '2027-07-01' })).text; assert.match(see, /10:00 to 11:00 a, at Leeds \(Google Calendar\)/); assert.match((await claude(B).use('planner_see', {})).text, /isn't connected/)
  assert.match((await claude(A).use('planner_sync', {})).text, /^Synced with Google Calendar/); assert.match((await claude(B).use('planner_sync', {})).text, /isn't connected/)
  await db.exec('delete from planner_items; delete from planner_google; delete from planner_google_links')
})
test('google: more accounts are only read, and each one stands on its own', async () => {
  const [both, read] = [SCOPE, SCOPE.split(' ')[1]], join = async (email: string, scope: string, uid = A) => { G.email = email; G.scope = scope; return google(uid, { action: 'connect', code: 'c', redirect: 'x' }) }
  const ev = (id: string, h: number) => ({ id, summary: id, start: { dateTime: `2027-07-01T0${h}:00:00Z` }, end: { dateTime: `2027-07-01T0${h + 1}:00:00Z` } }), days = { from: '2027-07-01', to: '2027-07-01' }, made = G.made
  G.more = { 'rone@x.example': [ev('first', 7), ev('shared', 8)], 'rtwo@x.example': [ev('shared', 8), ev('second', 6)] }
  eq(await join('one@x.example', read), { on: false, email: 'one@x.example', trouble: 'boxes' })
  eq(await join('one@x.example', both), { on: true, cal: 'cal:google', email: 'one@x.example' })
  const two = await join('Two@x.example'.toLowerCase(), read), titles = async (cal?: string) => (await google(A, { action: 'events', cal, ...days })).events?.map((e: any) => e.title); assert.match(two.cal, /^cal:google:.{36}$/)
  // Connecting again keeps its place, and the first account can't be weakened by choosing it again for reading only.
  eq((await join('two@x.example', read)).cal, two.cal); eq((await join('one@x.example', read)).trouble, 'same')
  eq([await titles(), await titles('cal:google'), await titles(two.cal)], [['first', 'shared'], ['first', 'shared'], ['shared', 'second']])
  eq(G.made, made + 1); eq((await google(A, { action: 'sync' })).trouble, null)
  // Somebody else can't read or remove it.
  eq([await google(B, { action: 'events', cal: two.cal, ...days }), await google(B, { action: 'off', cal: two.cal })], [{ on: false }, { on: false }])
  const see = async () => (await claude(A).use('planner_see', { from: '2027-07-01' })).text
  const all = await see(); eq(all.match(/shared/g)!.length, 1); assert.match(all, /second \(Google Calendar, two@x\.example\)[^]*first \(Google Calendar, one@x\.example\)/)
  G.gone = 'rtwo@x.example'; const some = await see(); assert.match(some, /first/); assert.match(some, /Events from two@x\.example are missing/); eq((await google(A, { action: 'events', cal: two.cal, ...days })).trouble, 'signin'); G.gone = ''
  // Once the first is removed the second is still read, and can take its place with a calendar of its own.
  G.revoked = []; eq(await google(A, { action: 'off', cal: 'cal:google' }), { on: false }); eq(G.revoked, ['rone@x.example']); eq([await titles(), await titles(two.cal)], [undefined, ['shared', 'second']])
  eq(await join('two@x.example', both), { on: true, cal: 'cal:google', email: 'two@x.example', instead: two.cal }); eq([G.made, await titles(two.cal), await titles()], [made + 2, undefined, ['shared', 'second']])
  const one = await join('one@x.example', read); eq(await google(A, { action: 'off', cal: one.cal }), { on: false }); eq(await titles(one.cal), undefined); assert.ok(await titles())
  for (let i = 0; i < 10; i++) eq((await join(`n${i}@x.example`, read)).on, true)
  eq((await join('n10@x.example', read)).trouble, 'many'); eq((await join('n9@x.example', read)).on, true)
  G.email = ''; G.scope = SCOPE; G.more = {}; await db.exec('delete from planner_items; delete from planner_google; delete from planner_google_links; delete from planner_google_more')
})

const NOW = Date.now(), UK = (n: number) => new Date(NOW + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Europe/London' })
/** Claude, talking to a real copy of the planner's database as one person. */
function claude(uid: string, money?: Awaited<ReturnType<Db['money']>>, now?: string) {
  const spent: unknown[] = []
  const link: Db = {
    google: async ask => google(uid, ask),
    planner: async after => nums(await as<Row>(uid, 'select id, kind, data, deleted, at, rev from planner_items where rev > $1 order by rev limit 500', [after])),
    push: c => as(uid, 'select * from planner_push($1::jsonb)', [JSON.stringify(c)]), remind: l => as(uid, 'select planner_remind($1::jsonb)', [JSON.stringify(l)]),
    money: async (from, to) => (money ?? []).filter(r => ['settings', 'cat', 'rec'].includes(r.kind) || r.kind === 'tx' && String(r.data.date) >= from && String(r.data.date) <= to), saving: async after => money ? after ? [] : money.filter(r => ['settings', 'goal', 'save'].includes(r.kind)).map(r => ({ ...r, rev: 1 })) : (await as<Money & { rev: number }>(uid, `select kind, id, data, rev from records where not deleted and kind in ('settings', 'goal', 'save') and rev > $1 order by rev limit 2`, [after])).map(r => ({ ...r, rev: Number(r.rev) })),
    ledger: async after => (await as<Money & { rev: number }>(uid, 'select kind, id, data, rev from records where not deleted and rev > $1 order by rev limit 5', [after])).map(r => ({ ...r, rev: Number(r.rev) })),
    spend: async c => { spent.push(...c); if (!money) await as(uid, 'select * from push($1::jsonb)', [JSON.stringify(c)]) },
  }
  const use = async (name: string, args: object) => { const r = await answer({ id: 1, method: 'tools/call', params: { name, arguments: args } }, link, now ? Date.parse(`${now}T12:00Z`) : undefined) as any; return { text: r.result.content[0].text as string, bad: !!r.result.isError } }
  return { use, spent, id: async (title: string, args = {}) => new RegExp(`${title}.*\\{id: ([^}]+)\\}`).exec((await use('planner_see', args)).text)?.[1] ?? '' }
}
test('claude: what it adds, changes and removes reaches the person\'s devices, and nobody else\'s', async () => {
  await db.exec('delete from planner_items; delete from planner_reminders')
  const c = claude(A), d = device(A), other = device(B), day = UK(1)
  const list = async () => { await d.sync(); return tasks(d.l.items, day, shift(day, 13)) }
  const made = await c.use('planner_add', { items: [{ title: 'SQL joins', date: day, start: '19:00', end: '20:30', kind: 'Upskilling', remind: 10 }, { title: 'Buy milk' }, { title: 'Walk', type: 'habit' }, { title: 'Run 10k', type: 'goal', date: UK(90) }] })
  assert.ok(!made.bad, made.text)
  const sql = (await list()).find(t => t.title === 'SQL joins')!
  eq([sql.date, sql.start, sql.len, sql.group, sql.remind], [day, 1140, 90, 'es', 10])
  eq((await db.query<{ title: string; at: Date }>('select title, at from planner_reminders')).rows.map(r => [r.title, r.at.getTime()]), [['SQL joins', moment(day, 1130)]])
  await other.sync(); eq(Object.keys(other.l.items).some(k => k === sql.id), false)
  assert.ok((await claude(B).use('planner_change', { id: sql.id, done: true })).bad)
  await c.use('planner_change', { id: sql.id, done: true, start: '18:00' })
  const after = (await list()).find(t => t.id === sql.id)!; eq([after.done, after.start, after.len, after.remind], [UK(0), 1080, 90, 10])
  assert.equal((await db.query('select 1 from planner_reminders')).rows.length, 0)
  const walk = await c.id('Walk'); await c.use('planner_change', { id: walk, done: true }); await d.sync(); assert.ok(d.l.items[`${walk}:${UK(0)}`])
  await c.use('planner_remove', { id: await c.id('Buy milk') }); assert.ok(!(await list()).some(t => t.title === 'Buy milk'))
})
test('claude: repeating things change for one day, or from a day on', async () => {
  const c = claude(A), d = device(A), day = UK(1), span = { from: day, to: shift(day, 13) }, every = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  const read = async () => { await d.sync(); return tasks(d.l.items, day, shift(day, 13)).filter(t => t.of) .sort((a, b) => a.date < b.date ? -1 : 1) }
  await c.use('planner_add', { items: [{ title: 'Stretch', date: day, start: '07:00', repeat: every }] })
  let on = await read(); assert.equal(on.length, 14); assert.ok((await c.use('planner_see', span)).text.includes(on[3].id))
  await c.use('planner_change', { id: on[3].id, start: '08:00' }); await c.use('planner_remove', { id: on[4].id })
  on = await read(); eq([on.length, on[2].start, on[3].start], [13, 420, 480])
  await c.use('planner_change', { id: `${on[0].of}:${shift(day, 7)}`, later: true, title: 'Yoga' })
  on = await read(); eq([on.filter(t => t.title === 'Stretch').length, on.filter(t => t.title === 'Yoga').length], [6, 7])
  await c.use('planner_remove', { id: on.find(t => t.title === 'Yoga')!.id, later: true }); eq((await read()).length, 6)
})
test('claude: mistakes are explained and nothing is saved', async () => {
  const c = claude(A), count = async () => (await db.query('select 1 from planner_items')).rows.length, before = await count()
  for (const x of [{ date: '2027-02-30' }, { date: 'tomorrow' }, { start: '25:00' }, { start: '10:70' }, { start: '10:00', end: '09:00' }, { end: '10:00' }, { kind: 'Chores' }, { repeat: ['Monday'] }, { remind: 7 }, { goal: 'x' }, { title: '' }])
    assert.ok((await c.use('planner_add', { items: [{ title: 'Fine' }, { title: 'x', ...x }] })).bad, JSON.stringify(x))
  assert.ok((await c.use('planner_change', { id: 'nope', done: true })).bad); assert.ok((await c.use('planner_add', { tasks: [] })).bad)
  assert.equal(await count(), before)
})
test('claude: money goes in as pence under a real category', async () => {
  const rows = [{ kind: 'settings', id: 'main', data: { currency: 'GBP', opening: 0, start: '2026-01-01' } }, { kind: 'cat', id: 'groceries', data: { name: 'Groceries', kind: 'expense', limits: Array(12).fill(0), pos: 0 } }, { kind: 'cat', id: 'salary', data: { name: 'Salary', kind: 'income', limits: Array(12).fill(0), pos: 1 } },
    { kind: 'tx', id: '1', data: { date: UK(0), amount: 1250, cat: 'groceries', note: 'Tesco' } }]
  const c = claude(A, rows), r = await c.use('money_add', { entries: [{ amount: 19.99, category: 'groceries', note: 'Lidl' }, { amount: 5, category: 'Groceries', date: UK(-2) }] })
  assert.ok(!r.bad, r.text); eq(c.spent.map((x: any) => x.data), [{ date: UK(0), amount: 1999, cat: 'groceries', note: 'Lidl' }, { date: UK(-2), amount: 500, cat: 'groceries', note: 'Groceries' }])
  for (const x of [{ amount: 0 }, { amount: -5 }, { amount: 1.234 }, { amount: '5' }, { category: 'Food' }, { date: UK(1) }]) assert.ok((await c.use('money_add', { entries: [{ amount: 1, category: 'Groceries', ...x }] })).bad, JSON.stringify(x))
  assert.equal(c.spent.length, 2); assert.match((await c.use('money_see', {})).text, /Groceries: £12\.50[^]*Tesco £12\.50/)
  // Entries from before the start are listed but not counted.
  const late = await claude(A, [{ ...rows[0], data: { ...rows[0].data, opening: 5000, start: UK(1) } }, ...rows.slice(1)]).use('money_see', {})
  assert.match(late.text, new RegExp(`Tracking starts on ${UK(1)}\\.`)); assert.doesNotMatch(late.text, /balance/); if (UK(1).slice(0, 7) === UK(0).slice(0, 7)) assert.match(late.text, /Nothing yet[^]*not counted/)
})
test('claude: left to spend is Headroom\'s own number', async () => {
  const cat = (id: string, name: string, kind: string, pos: number) => ({ kind: 'cat', id, data: { name, kind, limits: Array(12).fill(0), pos } }), tx = (id: string, date: string, amount: number, cat: string) => ({ kind: 'tx', id, data: { date, amount, cat, note: id } })
  const rows: Money[] = [{ kind: 'settings', id: 'main', data: { currency: 'GBP', opening: 100000, start: '2027-01-01' } }, cat('groceries', 'Groceries', 'expense', 0), cat('salary', 'Salary', 'income', 1),
    { kind: 'rec', id: 'pay', data: { name: 'Salary', amount: 250000, cat: 'salary', freq: 'monthly', last: true, start: '2026-12-01', through: '2026-12-31' } },
    { kind: 'goal', id: 'g', data: { name: 'Trip', target: 720000, initial: 0, start: '2026-12-31', due: '2027-12-31', plan: [{ from: '2027-01', to: '2027-12', amount: 60000 }] } }]
  const left = async (now: string, more: Money[] = [], args = {}) => { const { text, bad } = await claude(A, [...rows, ...more], now).use('money_see', args); assert.ok(!bad, text); return /Left to spend: (\S+)/.exec(text)![1] }, spent = tx('Tesco', '2027-01-01', 5000, 'groceries')
  assert.equal(await left('2027-01-01'), '£1,900.00'); assert.equal(await left('2026-12-31'), '£1,900.00'); assert.equal(await left('2027-01-01', [spent]), '£1,850.00')
  assert.equal(await left('2027-01-05', [spent, { kind: 'save', id: 'v', data: { goal: 'g', date: '2027-01-02', amount: 60000 } }]), '£1,850.00')
  // On payday, before and after Headroom has recorded it, and typed by hand as well.
  assert.equal(await left('2027-01-31', [spent]), '£1,850.00'); assert.equal(await left('2027-01-31', [spent, tx('Real pay', '2027-01-28', 251000, 'salary')]), '£1,860.00')
  assert.equal(await left('2027-02-01', [spent]), '£1,900.00'); assert.equal(await left('2027-02-01', [spent], { month: '2027-01' }), '£1,850.00')
})
test('claude: budget categories change as they would in Headroom, and stay with their owner', async () => {
  await db.exec('delete from records')
  const FEB = 2027 * 12 + 1, MAR = FEB + 1, limits = (n: number) => Array(12).fill(n), tx = (id: string, date: string, amount: number, cat: string) => ({ id, date, amount, cat, note: id })
  const start: State = { ...emptyState('GBP', '2027-01-01'), recs: [{ id: 'tv', name: 'TV', amount: 1000, cat: 'subs', freq: 'monthly', start: '2027-01-05', through: '2027-03-01' }],
    tx: [tx('feb', '2027-02-03', 7000, 'groceries'), tx('mar', '2027-03-03', 5000, 'groceries'), tx('film', '2027-03-04', 1500, 'fun'), ...Array.from({ length: 620 }, (_, i) => tx(`g${i}`, '2027-02-01', 1, 'gifts')), tx('pay', '2027-02-26', 200000, 'salary')],
    goals: [{ id: 'g', name: 'Trip', target: 5000, initial: 0, start: '2027-01-01', due: '2027-12-31', saves: [{ id: 'v', date: '2027-02-02', amount: 100 }] }] }
  start.cats = start.cats.map(c => c.id === 'groceries' ? { ...c, limits: limits(20000), once: { '2027-03': 25000 } } : c.id === 'fun' ? { ...c, limits: limits(3000), rollover: true } : c)
  const push = async (u: string, s: State) => { const all = [...toRecords(s).values()].map(r => ({ ...r, deleted: false, base: null })); for (let i = 0; i < all.length; i += 500) await as(u, 'select count(*) from push($1::jsonb)', [JSON.stringify(all.slice(i, i + 500))]) }
  await push(A, start); await push(B, start)
  const rows = (u = A) => as<Money & { rev: number }>(u, 'select kind, id, data, rev from records where not deleted order by rev'), app = async (u = A) => fromRecords(new Map((await rows(u)).map(r => [`${r.kind}/${r.id}`, r])))!
  const c = claude(A, undefined, '2027-03-10'), id = async (name: string) => (await app()).cats.find(x => x.name === name)!.id, cat = async (name: string) => (await app()).cats.find(x => x.name === name)!, line = async (id: string) => budgetLines(await app(), MAR, '2027-03-10').find(l => l.c.id === id)!
  const ok = async (tool: string, args: object) => { const r = await c.use(tool, args); assert.ok(!r.bad, r.text); return r.text }, no = async (tool: string, args: object, why: RegExp) => { const n = c.spent.length, r = await c.use(tool, args); assert.ok(r.bad, r.text); assert.match(r.text, why); assert.equal(c.spent.length, n) }

  // Seeing: this month's limit, what was carried over, the bill due but not yet recorded, and the total.
  const seen = await ok('budget_see', {})
  assert.match(seen, /March 2027/); assert.match(seen, /- Groceries: spending, limit £250\.00 a month, spent £50\.00, £200\.00 left \{id: groceries\}/)
  assert.match(seen, /- Fun: spending, limit £30\.00 a month, spent £15\.00, £75\.00 left with £60\.00 carried over/); assert.match(seen, /- Subscriptions: spending, no limit, spent £10\.00 \{/)
  assert.match(seen, /- Salary: income, received £0\.00 \{id: salary\}/); assert.match(seen, /Total of all limits: £280\.00 a month\. Spent: £75\.00\.$/); assert.equal(c.spent.length, 0)

  // Changing: only what is given, from this month on.
  assert.match(await ok('budget_change', { id: 'groceries', limit: 300 }), /limit £300\.00[^]*March 2027 on/)
  const g = await cat('Groceries'); eq([limitFor(g, FEB), limitFor(g, MAR), limitFor(g, MAR + 1), limitFor(g, MAR + 24)], [20000, 30000, 30000, 30000]); assert.equal((await line('groceries')).limit, 30000)
  await ok('budget_change', { id: 'groceries', name: ' Food ' }); eq(await cat('Food'), { ...g, name: 'Food' })
  await ok('budget_change', { id: 'groceries', limit: null }); eq([limitFor(await cat('Food'), FEB), limitFor(await cat('Food'), MAR)], [20000, 0]); assert.match(await ok('budget_see', {}), /Food: spending, no limit/)
  await ok('budget_change', { id: 'groceries', limit: 200 }); await ok('budget_change', { id: 'groceries', name: 'FOOD' }); assert.match(await ok('budget_change', { id: 'groceries', limit: 200, name: 'FOOD' }), /Nothing needed/)
  await ok('budget_change', { id: 'salary', name: 'Wages' }); assert.equal((await app()).cats.find(x => x.id === 'fun')!.rollover, true)
  await no('budget_change', { id: 'groceries', name: ' fun' }, /already a category/); await no('budget_change', { id: 'groceries' }, /Give a name/); await no('budget_change', { id: 'nope', limit: 5 }, /No category/); await no('budget_change', { id: 'salary', limit: 5 }, /Only spending/)
  for (const limit of [-1, 1.234, '5']) await no('budget_change', { id: 'groceries', limit }, /limit must/)

  // Adding: before Other, with a limit that leaves earlier months alone.
  await ok('budget_add', { name: 'Pets', type: 'spending', limit: 40 }); await ok('budget_add', { name: 'Freelance', type: 'income' }); await ok('budget_add', { name: 'Garden', type: 'spending' })
  const pets = await cat('Pets'); eq([limitFor(pets, FEB), limitFor(pets, MAR), pets.kind, limitFor(await cat('Garden'), MAR)], [0, 4000, 'expense', 0])
  eq((await app()).cats.map(x => x.name).slice(-7), ['Gifts', 'Pets', 'Garden', 'Other', 'Wages', 'Freelance', 'Other income'])
  await no('budget_add', { name: 'pets ', type: 'income' }, /already a category/); await no('budget_add', { name: 'x', type: 'expense' }, /type must/); await no('budget_add', { name: '', type: 'income' }, /name must/); await no('budget_add', { name: 'x'.repeat(41), type: 'income' }, /name must/); await no('budget_add', { name: 'Tips', type: 'income', limit: 5 }, /Only spending/); await no('budget_add', { name: 'x', type: 'spending', rollover: true }, /not something/)

  // Removing: refused while in use, then everything moves, across more than one save, and nothing is lost.
  assert.match(await ok('budget_remove', { id: await id('Garden') }), /Removed category: Garden$/)
  await no('budget_remove', { id: 'gifts' }, /Gifts has 620 entries and 0 repeating bills or pay/); await no('budget_remove', { id: 'subs' }, /1 repeating bill or pay/)
  await no('budget_remove', { id: 'gifts', move_to: 'Gifts' }, /different/); await no('budget_remove', { id: 'gifts', move_to: 'Wages' }, /not both/); await no('budget_remove', { id: 'gifts', move_to: 'Nope' }, /No category/); await no('budget_remove', { id: 'other', move_to: 'Fun' }, /built in/); await no('budget_remove', { id: 'nope' }, /No category/)
  const was = await app(), left = leftToSpend(was, FEB, '2027-03-10')
  assert.match(await ok('budget_remove', { id: 'gifts', move_to: 'pets' }), /Moved to Pets: 620 entries/); await ok('budget_remove', { id: 'subs', move_to: 'fun' })
  const now = await app(), swap = (x: string) => x === 'gifts' ? pets.id : x === 'subs' ? 'fun' : x, sorted = (s: State) => s.tx.toSorted((a, b) => a.id < b.id ? -1 : 1)
  eq(sorted(now), sorted(was).map(t => ({ ...t, cat: swap(t.cat) }))); eq(now.recs, was.recs.map(r => ({ ...r, cat: 'fun' }))); eq([now.goals, now.start, leftToSpend(now, FEB, '2027-03-10')], [was.goals, was.start, left])
  assert.ok(!now.cats.some(x => ['gifts', 'subs'].includes(x.id)))

  // Someone else's budget is as it was, and none of this reaches it.
  eq((await app(B)).cats, start.cats); await claude(B, undefined, '2027-03-10').use('budget_change', { id: pets.id, name: 'Mine' }); assert.equal((await cat('Pets')).name, 'Pets')
  await db.exec('delete from records'); assert.ok((await c.use('budget_see', {})).bad)
})
test('claude: savings goals use Headroom\'s own rules, and stay with their owner', async () => {
  const push = (u: string, c: object[]) => as(u, 'select * from push($1::jsonb)', [JSON.stringify(c)]), settings = { kind: 'settings', id: 'main', data: { currency: 'GBP', opening: 0, start: UK(-60) }, base: null }
  assert.match((await claude(A).use('savings_see', {})).text, /not been set up/)
  await push(A, [settings]); await push(B, [settings])
  const a = claude(A), b = claude(B), read = async (kind: string) => (await as<{ data: any }>(A, 'select data from records where kind = $1 and not deleted order by rev', [kind])).map(r => r.data)
  assert.match((await a.use('savings_see', {})).text, /no savings goals/)
  const made = await a.use('savings_add', { name: ' Trip ', target: 1200.5, saved: 100, date: UK(200) }); assert.ok(!made.bad, made.text)
  eq(await read('goal'), [{ name: 'Trip', target: 120050, initial: 10000, start: UK(0), due: UK(200) }])
  await a.use('savings_add', { name: 'Laptop', target: 900, date: UK(90) })
  const seen = (await a.use('savings_see', {})).text, id = /Trip.*\{id: ([^}]+)\}/.exec(seen)![1]
  assert.match(seen, new RegExp(`Laptop: £0\\.00 saved of £900\\.00, by ${UK(90)} [^]*\\n- Trip: £100\\.00 saved of £1,200\\.50, by ${UK(200)} `))
  // Only what is given changes.
  await a.use('savings_change', { id, name: 'Japan' }); eq((await read('goal')).find(g => g.name === 'Japan'), { name: 'Japan', target: 120050, initial: 10000, start: UK(0), due: UK(200) })
  await a.use('savings_change', { id, target: 1500, date: UK(300) }); eq((await read('goal')).find(g => g.name === 'Japan'), { name: 'Japan', target: 150000, initial: 10000, start: UK(0), due: UK(300) })
  // A rise is a saving made today. A fall comes off the newest savings, then the start.
  await push(A, [{ kind: 'save', id: 'old', data: { goal: id, date: UK(-5), amount: 3000 }, base: null }])
  assert.match((await a.use('savings_change', { id, saved: 180 })).text, /£180\.00 saved[^]*£50\.00 was added/)
  eq((await read('save')).map(x => [x.goal, x.date, x.amount]), [[id, UK(-5), 3000], [id, UK(0), 5000]])
  await a.use('savings_change', { id, saved: 120 }); eq((await read('save')).map(x => [x.date, x.amount]), [[UK(-5), 2000]])
  assert.match((await a.use('savings_change', { id, saved: 40 })).text, /£40\.00 saved/); eq([await read('save'), (await read('goal')).find(g => g.name === 'Japan')!.initial], [[], 4000])
  assert.match((await a.use('savings_change', { id, saved: 40, name: 'Japan' })).text, /Nothing needed/)
  // A plan can be given, is kept when it isn't mentioned, and can be taken away.
  const mon = (n: number) => { const d = new Date(`${UK(0).slice(0, 7)}-01T00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7) }, japan = async () => (await read('goal')).find(g => g.name === 'Japan')
  const plan = [{ month: mon(0), amount: 60 }, { month: mon(2), amount: 700 }, { month: mon(3), amount: 700 }], kept = [{ from: mon(0), to: mon(0), amount: 6000 }, { from: mon(2), to: mon(3), amount: 70000 }]
  assert.match((await a.use('savings_change', { id, plan: plan.toReversed() })).text, /This month: £60\.00\.\n.*Reaches the target/); eq((await japan()).plan, kept)
  await a.use('savings_change', { id, target: 1510 }); eq((await japan()).plan, kept)
  assert.match((await a.use('savings_change', { id, saved: 60 })).text, /£40\.00 of £60\.00 left this month[^]*£10\.00 short of/)
  assert.match((await a.use('savings_see', {})).text, /Japan[^]*This month: £60\.00[^]*Plan: \d{4}-\d\d £60\.00; \d{4}-\d\d to \d{4}-\d\d £700\.00 a month[^]*To set aside in \w+ \d{4}: £285\.00 in all/)
  // A starting amount is part of what is saved. Turning savings into one leaves the total and the plan alone.
  await a.use('savings_change', { id, saved: 100 }); const before = await japan(), saved = (await read('save')).length
  assert.match((await a.use('savings_change', { id, starting: 90 })).text, /£100\.00 saved[^]*Starting amount: £90\.00/); eq(await japan(), { ...before, initial: 9000 }); eq((await read('save')).map(x => x.amount), [1000])
  assert.ok(saved); assert.match((await a.use('savings_change', { id, starting: 90 })).text, /Nothing needed/)
  for (const x of [{ starting: 101 }, { starting: 10 }, { starting: -1 }, { starting: '5' }, { starting: 50, saved: 40 }]) assert.ok((await a.use('savings_change', { id, ...x })).bad, JSON.stringify(x))
  await a.use('savings_change', { id, starting: 200, saved: 210 }); eq([(await japan()).initial, (await read('save')).map(x => x.amount)], [20000, [1000]])
  await a.use('savings_change', { id, starting: 40, saved: 60 }); eq([(await japan()).initial, (await read('save')).reduce((n, x) => n + x.amount, 0)], [4000, 2000])
  const same = a.spent.length; assert.match((await a.use('savings_change', { id, plan })).text, /Nothing needed/); assert.equal(a.spent.length, same)
  for (const plan of ['x', {}, [{}], [null], [{ month: mon(0) }], [{ month: mon(0), amount: 0 }], [{ month: mon(0), amount: '5' }], [{ month: mon(1), amount: 5 }, { month: mon(1), amount: 5 }], [{ month: '2027-13', amount: 5 }], [{ month: UK(0), amount: 5 }], [{ month: mon(0), amount: 5, note: 'x' }], Array.from({ length: 25 }, (_, i) => ({ month: mon(i), amount: 5 + i }))]) assert.ok((await a.use('savings_change', { id, plan })).bad, JSON.stringify(plan))
  for (const none of [null, []]) { await a.use('savings_change', { id, plan }); await a.use('savings_change', { id, plan: none }); assert.ok(!('plan' in await japan())) }
  // The longest plan still fits what the server accepts.
  const full = await a.use('savings_change', { id, plan: Array.from({ length: 24 }, (_, i) => ({ month: mon(i), amount: 99999999 - i })) }); assert.ok(!full.bad, full.text); assert.equal((await japan()).plan.length, 24); await a.use('savings_change', { id, plan: null })
  await a.use('savings_add', { name: 'Planned', target: 50, date: UK(200), plan: [{ month: mon(1), amount: 25 }, { month: mon(2), amount: 25 }] }); eq((await read('goal')).find(g => g.name === 'Planned').plan, [{ from: mon(1), to: mon(2), amount: 2500 }])
  await a.use('savings_change', { id, saved: 40, target: 1500 })
  const quiet = a.spent.length
  for (const x of [{}, { name: '' }, { name: 'x'.repeat(81) }, { target: 0 }, { target: '5' }, { target: null }, { saved: -1 }, { saved: 1.234 }, { date: UK(-1) }, { date: '2027-02-30' }, { colour: 'red' }]) assert.ok((await a.use('savings_change', { id, ...x })).bad, JSON.stringify(x))
  for (const x of [{ name: undefined }, { target: undefined }, { date: undefined }, { saved: -1 }, { date: UK(-1) }]) assert.ok((await a.use('savings_add', { name: 'x', target: 5, date: UK(9), ...x })).bad, JSON.stringify(x))
  assert.equal(a.spent.length, quiet)
  // The start date. Money saved before it counts as a starting amount, and the rest of the settings stay as they were.
  await a.use('savings_change', { id, saved: 60 }); const goals = await read('goal'), saves = await read('save'); assert.ok(saves.length)
  assert.match((await a.use('money_start', { date: UK(1) })).text, new RegExp(`Tracking starts on ${UK(1)}`)); eq(await read('settings'), [{ currency: 'GBP', opening: 0, start: UK(1) }])
  assert.match((await a.use('savings_see', {})).text, /£60\.00 saved[^]*Starting amount: £60\.00/); eq([await read('goal'), await read('save')], [goals, saves])
  await a.use('money_start', { date: UK(-60) })
  for (const x of [{}, { date: '2027-02-30' }, { balance: 5 }, { colour: 'red' }]) assert.ok((await a.use('money_start', x)).bad, JSON.stringify(x))
  // Someone else sees none of it, can't change it, and can't write to the table directly.
  assert.match((await b.use('savings_see', {})).text, /no savings goals/); assert.ok((await b.use('savings_change', { id, name: 'Mine' })).bad); assert.equal(b.spent.length, 0)
  await push(B, [{ kind: 'goal', id, data: { name: 'Theirs', target: 5, initial: 0, start: UK(0), due: UK(9) }, base: 1 }]); assert.ok((await read('goal')).some(g => g.name === 'Japan'))
  await assert.rejects(as(A, `update records set data = data`), /permission denied/); await assert.rejects(as('', 'select * from records'), /permission denied/)
})
test('claude: UK clock changes, and being sent to sign in', async () => {
  eq([moment('2027-01-10', 600), moment('2027-07-10', 600), moment('2027-03-28', 600)].map(t => new Date(t).toISOString()), ['2027-01-10T10:00:00.000Z', '2027-07-10T09:00:00.000Z', '2027-03-28T09:00:00.000Z'])
  const real = globalThis.fetch, url = 'https://p.supabase.co', ask = (init?: RequestInit, path = '') => handle(new Request(`http://inside/mcp${path}`, init), url, 'k')
  globalThis.fetch = async (_, o) => new Response('{}', { status: new Headers(o?.headers).get('authorization') === 'Bearer good' ? 200 : 403 })
  try {
    for (const authorization of ['', 'Bearer bad']) { const r = await ask({ method: 'POST', headers: { authorization }, body: '{}' }); assert.equal(r.status, 401); assert.match(r.headers.get('www-authenticate')!, /resource_metadata="https:\/\/legroom-planner\.vercel\.app\/mcp\/\.well-known\/oauth-protected-resource"/) }
    eq((await (await ask({}, '/.well-known/oauth-protected-resource')).json()).authorization_servers, ['https://p.supabase.co/auth/v1'])
    const post = (body: string) => ask({ method: 'POST', headers: { authorization: 'Bearer good' }, body })
    eq((await (await post('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}')).json()).result.protocolVersion, '2025-06-18')
    eq((await (await post('{"jsonrpc":"2.0","id":2,"method":"tools/list"}')).json()).result.tools.filter((t: any) => t.inputSchema.properties.plan).map((t: any) => t.name), ['savings_add', 'savings_change'])
    eq((await (await post('{"jsonrpc":"2.0","id":3,"method":"tools/list"}')).json()).result.tools.map((t: any) => t.name).filter((n: string) => n.startsWith('budget')), ['budget_see', 'budget_add', 'budget_change', 'budget_remove'])
    assert.equal((await post('{"jsonrpc":"2.0","method":"notifications/initialized"}')).status, 202); eq((await (await post('nonsense')).json()).error.code, -32600)
    assert.equal((await ask({ headers: { authorization: 'Bearer good' } })).status, 405)
  } finally { globalThis.fetch = real }
})
