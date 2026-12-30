import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { columns, dayOf, place, range, since, weekOf, type Task } from './model.ts'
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
    create publication supabase_realtime; insert into auth.users values ('${A}'), ('${B}');`)
  await db.exec(readFileSync(new URL('../supabase/migrations/20261230200000_planner.sql', import.meta.url), 'utf8'))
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
