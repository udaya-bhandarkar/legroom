import { useEffect, useRef, useState, type FormEvent, type MouseEvent as Click, type PointerEvent as Press, type ReactNode } from 'react'
import type { Meeting } from './calendar.ts'
import { addCalendar, asking, backFromGoogle, connectGoogle, letIn, removeCalendar, ringOff, ringOn, signIn, signOut, stopAsking, useCloud, whoAsks, type Asker } from './cloud.ts'
import { cals, clock, columns, dayOf, field, fromHere, goals, GROUPS, habits, idx, isTimed, localToday, minutes, place, range, REMIND, saved, say, shift, since, SNAP, steps, tasks, tickId, web, weekday, weekOf, whole, write, type Goal, type Habit, type Task, type Timed } from './model.ts'
import { GOOGLE_CAL, isGoogle, once } from './google.ts'
import { due } from './money.ts'
import { save, useFail, useLocal } from './store.ts'
import type { Items } from './sync.ts'

const TABS = [['Day', 'room'], ['Week', 'work'], ['Goals', 'run'], ['Habits', 'me']]
/** Height of an hour on each page. */
/** The shortest a thing is drawn on the hours, in pixels, so its name can be read. */
const LEAST = 16
const HOUR = { Day: 44, Week: 40, Goals: 44, Habits: 44 }
type Tab = keyof typeof HOUR
type Kind = 'task' | 'habit' | 'goal'
type Editing = { kind: Kind; id?: string; title: string; date: string; pos?: number; start?: number; len?: number; group?: string; note?: string; link?: string; done?: string; goal?: string; repeat?: number[]; of?: string; remind?: number }
type Drag = { t: Task; start: number; len: number; x: number; y: number; over: 'hours' | 'slot' | ''; date: string }

type Meet = Meeting & { cal: string; group: string }

const put = (kind: Kind, { id, ...data }: Task | Habit | Goal) => save({ id, kind, data, deleted: false })
const tick = (t: Task, today: string) => put('task', { ...t, done: t.done ? undefined : today })

const ticked = (items: Items, habit: string, date: string) => { const i = items[tickId(habit, date)]; return !!i && !i.deleted }
const tickHabit = (items: Items, habit: string, date: string) => save({ id: tickId(habit, date), kind: 'tick', data: { habit, date }, deleted: ticked(items, habit, date) })

/** The time now, kept fresh so the red line moves and the day turns over at midnight. */
function useNow() {
  const [now, set] = useState(() => new Date())
  useEffect(() => {
    const f = () => set(new Date()), every = setInterval(f, 15000)
    document.addEventListener('visibilitychange', f)
    return () => { clearInterval(every); document.removeEventListener('visibilitychange', f) }
  }, [])
  return now
}

export function App() {
  const now = useNow(), today = localToday(now), minute = now.getHours() * 60 + now.getMinutes()
  const { items } = useLocal(), cloud = useCloud(), fail = useFail()
  const [picked, setPicked] = useState(''), [view, setView] = useState<'list' | 'hours'>('list')
  const [editing, setEditing] = useState<Editing | null>(null), [account, setAccount] = useState(backFromGoogle), [connect, setConnect] = useState(asking), [meet, setMeet] = useState<Meet | null>(null)
  const [undo, setUndo] = useState<{ text: string; back: () => void } | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null), [goal, setGoal] = useState('')
  const [tab, setTab] = useState(() => (TABS.map(([t]) => t).find(t => location.hash === `#${t.toLowerCase()}`) ?? 'Day') as Tab), PX = HOUR[tab]

  const date = picked || today, go = (d: string) => setPicked(d === today ? '' : d)
  // Things that repeat are worked out for the weeks on show, and this week and next for Goals.
  const [a, b] = [weekOf(date), weekOf(today)], all = tasks(items, a[0] < b[0] ? a[0] : b[0], a[6] > shift(b[6], 7) ? a[6] : shift(b[6], 7)), hs = habits(items), gs = goals(items), shownCals = cals(items).filter(c => c.on)
  const plan = (d: string) => {
    const meets: Meet[] = once(shownCals.flatMap(c => (cloud.calendars[c.id]?.on(d) ?? []).map(e => ({ ...e, cal: c.name, group: c.group }))))
    return { d, ...dayOf(all, d, today), booked: meets.filter((m): m is Meet & { start: number; len: number } => m.start !== undefined), allDay: meets.filter(m => m.start === undefined) }
  }
  type Plan = ReturnType<typeof plan>
  const day = plan(date), { todo, carried } = day, days = tab === 'Week' ? weekOf(date).map(plan) : [day]
  const [lo, hi] = range(days.flatMap(p => [...p.timed, ...p.booked]))
  const money = tab === 'Week' ? due(cloud.money, days[0].d, days[6].d) : due(cloud.money, date, shift(date, 2))
  const show = (t: Tab, d = date) => { setTab(t); go(d); history.replaceState(null, '', t === 'Day' ? location.pathname : `#${t.toLowerCase()}`) }

  useEffect(() => { if (undo) { const t = setTimeout(() => setUndo(null), 6000); return () => clearTimeout(t) } }, [undo])
  useEffect(() => { document.title = date === today || tab !== 'Day' ? 'Legroom' : `${say(date, { weekday: 'short', day: 'numeric', month: 'short' })} – Legroom` }, [date, today, tab])

  const add = (kind: Kind, title: string, group?: string) => {
    const pos = Math.max(0, ...(kind === 'task' ? all : hs).map(x => x.pos)) + 1, id = crypto.randomUUID()
    put(kind, kind === 'task' ? { id, title, date, pos, group } : { id, title, pos })
  }
  const edit = (t: Task) => setEditing({ kind: 'task', ...t })

  /** Drags something onto the hours of a day, along them, out to a day's list, or by its bottom edge. Touch keeps its scrolling. */
  function press(e: Press, t: Task, size = false) {
    const cols = [...document.querySelectorAll<HTMLElement>('[data-hours]')], from = e.currentTarget as HTMLElement
    if (e.pointerType === 'touch' || e.button || !cols[0]?.offsetParent) return
    e.stopPropagation()
    const x0 = e.clientX, y0 = e.clientY, len = t.len ?? 60, home = from.closest('[data-slot]')
    const at = (y: number) => lo * 60 + (y - cols[0].getBoundingClientRect().top) / PX * 60
    const grab = isTimed(t) && from.closest('[data-hours]') ? at(y0) - t.start : 0
    const under = (els: Iterable<HTMLElement>, x: number, y: number) => [...els].find(el => { const r = el.getBoundingClientRect(); return x > r.left && x < r.right && y > r.top - 12 && y < r.bottom + 12 })
    let d: Drag | null = null
    const move = (v: PointerEvent) => {
      const { clientX: x, clientY: y } = v
      if (!d && Math.hypot(x - x0, y - y0) < 5) return
      const m = at(y)
      if (size && isTimed(t)) d = { t, start: t.start, len: Math.max(SNAP, Math.min(1440, Math.round(m / SNAP) * SNAP) - t.start), x, y, over: 'hours', date: t.date }
      else {
        // The all-day row and lists sit above anything scrolled beneath them.
        const slot = under(document.querySelectorAll<HTMLElement>('[data-slot]'), x, y), col = slot ? undefined : under(cols, x, y)
        d = { t, start: place(m - grab, len), len, x, y, over: col ? 'hours' : slot && slot !== home ? 'slot' : '', date: col?.dataset.hours ?? slot?.dataset.slot ?? '' }
      }
      setDrag(d)
    }
    const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', end); removeEventListener('keydown', key); setDrag(null) }
    const key = (k: KeyboardEvent) => { if (k.key === 'Escape') { d = null; end() } }
    const up = () => {
      end()
      if (!d) return
      // The click that follows a drag must not open the thing.
      const eat = (c: Event) => { c.stopPropagation(); c.preventDefault() }
      const stop = () => removeEventListener('click', eat, { capture: true })
      addEventListener('click', eat, { capture: true, once: true }); setTimeout(stop); addEventListener('pointerdown', stop, { capture: true, once: true })
      if (d.over === 'hours') put('task', { ...t, date: d.date, start: d.start, len: d.len })
      else if (d.over === 'slot') put('task', { ...t, date: d.date, start: undefined, len: undefined })
    }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', end); addEventListener('keydown', key)
  }

  const row = (t: Task, side?: ReactNode) => <Row key={t.id} title={t.title} on={!!t.done} group={t.group} side={<>{side}<Go t={t} /></>} onTick={() => tick(t, today)} onOpen={() => edit(t)} onPress={e => press(e, t)} />
  const nowTop = minute >= lo * 60 && minute <= hi * 60 ? (minute / 60 - lo) * PX : null
  const isPast = (d: string, end = 1440) => d < today || d === today && end <= minute
  /** Everything with a time on one day. `edge` and `right` are the space kept clear at each side. */
  const blocks = ({ d, timed, booked }: Plan, edge: number, right = 0) => {
    const held = drag?.over === 'hours' ? drag : null, mine = held ? timed.filter(t => t.id !== held.t.id) : timed
    const list = [...mine, ...(held?.date === d ? [{ ...held.t, start: held.start, len: held.len } as Timed] : []), ...booked].sort((a, b) => a.start - b.start || b.len - a.len)
    return columns(list, LEAST / PX * 60).map(({ t, col, of }) => {
      const room = `(100% - ${edge + right}px)`, spot = { top: (t.start / 60 - lo) * PX + 1.5, height: Math.max(LEAST, t.len / 60 * PX - 3), left: `calc(${edge}px + ${room} * ${col / of})`, width: `calc(${room} / ${of} - ${col + 1 < of ? 3 : 0}px)` }
      const small = t.len < 30 ? 'short' : spot.height < 24 ? 'half' : '', times = `${clock(t.start)} to ${clock(t.start + t.len)}`
      if ('cal' in t) return <div key={t.id} style={spot} className={`ev ${t.group} ${isPast(d, t.start + t.len) ? 'past' : ''} ${small}`}><button className="name" title={t.title} aria-label={`${t.title}, ${times}`} onClick={() => setMeet(t)}>{t.title}</button></div>
      const moving = held?.t.id === t.id
      return <div key={t.id} className={`ev ${t.group ?? 'none'} ${t.done || isPast(d, t.start + t.len) ? 'past' : ''} ${t.done ? 'done' : ''} ${small} ${moving ? 'held' : ''}`} style={spot} onPointerDown={e => press(e, t)}>
        <button className="name" title={t.title} onClick={() => edit(t)} aria-label={`${t.title}, ${times}`}>{t.title}{moving && <em>{clock(t.start)}–{clock(t.start + t.len)}</em>}</button>
        <Go t={t} />
        <Tick title={t.title} on={!!t.done} onTick={() => tick(t, today)} />
        <span className="grip" onPointerDown={e => press(e, t, true)} />
      </div>
    })
  }
  /** A click on empty hours starts something there, on the half hour. */
  const start = (d: string) => (e: Click) => { if (e.target === e.currentTarget) newTask(d, place(lo * 60 + Math.floor((e.clientY - e.currentTarget.getBoundingClientRect().top) / PX * 2) * 30, 60)) }
  const hourMarks = Array.from({ length: hi - lo + 1 }, (_, i) => ({ top: i * PX, text: nowTop !== null && days.some(p => p.d === today) && Math.abs(i * PX - nowTop) <= 14 ? '' : `${lo + i}:00` }))
  const initial = cloud.email[0]?.toUpperCase()
  const who = <button className="who" aria-label="Account" onClick={() => setAccount(true)}>{initial ?? <svg viewBox="0 0 16 16"><circle cx="8" cy="5.5" r="2.6" /><path d="M3 13.5a5 5 0 0 1 10 0" /></svg>}</button>
  const newTask = (d = date, start?: number) => setEditing({ kind: 'task', title: '', date: d, start, len: start === undefined ? undefined : 60 })

  const name = (d: string, month: 'long' | 'short') => say(d, { day: 'numeric', month })
  const span = (month: 'long' | 'short') => { const [a, b] = [days[0].d, days[days.length - 1].d]; return `${a.slice(0, 7) === b.slice(0, 7) ? +a.slice(8) : name(a, month)} to ${name(b, month)}` }
  const pick = (d: string) => <button className={d === today ? 'today' : ''} aria-label={say(d, { weekday: 'long', day: 'numeric', month: 'long' })} onClick={() => show('Day', d)}>{say(d, { weekday: 'short' })}<b>{+d.slice(8)}</b></button>
  const bills = (d: string) => money.filter(m => m.date === d)

  const weekPage = () => <main className="book week">
    <header>
      <h1><span className="wide">{span('long')}</span><span className="slim">{span('short')}</span></h1>
      <div className="turn"><button className="btn" aria-label="Previous week" onClick={() => go(shift(date, -7))}>‹</button><button className="btn" disabled={days.some(p => p.d === today)} onClick={() => go(today)}>Today</button><button className="btn" aria-label="Next week" onClick={() => go(shift(date, 7))}>›</button></div>
      <span className="gap" />{who}
      <button className="btn dk new" aria-label="Add" onClick={() => newTask()}><span>Add</span></button>
    </header>
    <div className="cols heads"><span />{days.map(p => <div key={p.d}>{pick(p.d)}</div>)}</div>
    <div className="cols tops"><span>All day</span>{days.map(p => <div key={p.d} data-slot={p.d}>
      {p.allDay.map(m => <button key={m.id} title={m.title} className={`ad ${m.group} ${isPast(p.d) ? 'past' : ''}`} onClick={() => setMeet(m)}>{m.title}</button>)}
      {bills(p.d).map(m => <div key={m.id} title={`${m.name} ${m.amount}`} className={`ad cash ${isPast(p.d) ? 'past' : ''}`}>{m.name} {m.amount}</div>)}
      {p.todo.map(t => <button key={t.id} title={t.title} className={`ad ${t.group ?? 'none'} ${t.done ? 'past done' : ''}`} onPointerDown={e => press(e, t)} onClick={() => edit(t)}>{t.title}</button>)}
    </div>)}</div>
    <div className="scroll"><div className="cols grid" style={{ height: (hi - lo) * PX }}>
      <div className="marks">{hourMarks.map(m => <span key={m.top} style={{ top: m.top }}>{m.text}</span>)}{nowTop !== null && days.some(p => p.d === today) && <b style={{ top: nowTop }}>{clock(minute)}</b>}</div>
      {days.map(p => <div key={p.d} data-hours={p.d} onClick={start(p.d)}>{blocks(p, 4, 4)}{p.d === today && nowTop !== null && <div className="line" style={{ top: nowTop }} />}</div>)}
    </div></div>
    <div className="rows">{days.map(p => <div key={p.d}>{pick(p.d)}<div>
      {[...p.timed, ...p.booked].sort((a, b) => a.start - b.start).map(t => 'cal' in t
        ? <button key={t.id} className={`pill ${t.group} ${isPast(p.d, t.start + t.len) ? 'past' : ''}`} onClick={() => setMeet(t)}>{t.title}</button>
        : <button key={t.id} className={`pill ${t.group ?? 'none'} ${t.done ? 'past done' : isPast(p.d, t.start + t.len) ? 'past' : ''}`} onClick={() => edit(t)}>{t.title}</button>)}
      {p.todo.map(t => <button key={t.id} className={`pill ${t.group ?? 'none'} ${t.done ? 'past done' : ''}`} onClick={() => edit(t)}>{t.title}</button>)}
      {p.allDay.map(m => <button key={m.id} className={`pill ${m.group} ${isPast(p.d) ? 'past' : ''}`} onClick={() => setMeet(m)}>{m.title}</button>)}
      {bills(p.d).map(m => <span key={m.id} className={`pill cash ${isPast(p.d) ? 'past' : ''}`}>{m.name} {m.amount}</span>)}
    </div></div>)}</div>
    <div className="fold" />
  </main>

  return <>
    {tab === 'Habits' ? <Habits list={hs} items={items} today={today} who={who} edit={setEditing} /> : tab === 'Goals' ? <Goals list={gs} all={all} today={today} who={who} picked={goal} pick={setGoal} edit={setEditing} /> : tab === 'Week' ? weekPage() : <main className={`book ${view}`}>
      <div className="L" data-slot={date}>
        <header className="top">
          <div className="big">{+date.slice(8)}</div>
          <div>
            <h1>{say(date, { weekday: 'long' })}</h1>
            <div className="month"><span className="wide">{say(date, { month: 'long', year: 'numeric' })}</span><span className="slim">{say(date, { month: 'short', year: 'numeric' })}</span></div>
          </div>
          <span className="gap" />{date !== today && <button className="btn back" onClick={() => go(today)}>Today</button>}{who}
          <button className="btn dk new" aria-label="Add" onClick={() => newTask()}><span>Add</span></button>
        </header>
        <Week date={date} today={today} go={go} />
        <div className="seg">{(['list', 'hours'] as const).map(v => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'list' ? 'List' : 'Hours'}</button>)}</div>
        <div className="lists">
          <Head>To do</Head>
          {todo.filter(t => t.group !== 'es').map(t => row(t))}
          <Add label="Add a to-do" onAdd={t => add('task', t)} />
          {carried.length > 0 && <><Head>Carried over</Head>{carried.map(t => row(t, <small>{since(t.date, today)}</small>))}</>}
          <Head group="es">Upskilling</Head>
          {[...day.timed, ...todo].filter(t => t.group === 'es').map(t => row(t, isTimed(t) && <small>{clock(t.start)} to {clock(t.start + t.len)}</small>))}
          <Add label="Add upskilling" onAdd={t => add('task', t, 'es')} />
          <Head group="me">Habits</Head>
          {hs.map(h => <HabitRow key={h.id} h={h} items={items} date={date} edit={setEditing} />)}
          <Add label="Add a habit" onAdd={t => add('habit', t)} />
          {money.length > 0 && <><Head group="cash">Money</Head>{money.map(m => {
            const n = idx(m.date) - idx(today), when = n === 0 ? 'today' : n === 1 ? 'tomorrow' : say(m.date, { weekday: 'long' })
            return <div className="bill" key={m.id}><span className="pill cash">{m.name} {m.amount}</span><small>{m.pay ? when : `due ${when}`}</small></div>
          })}</>}
        </div>
      </div>
      <div className="fold" />
      <div className="R">
        <Week date={date} today={today} go={go} />
        {day.allDay.length > 0 && <div className="days"><span>All day</span>{day.allDay.map(m => <button key={m.id} className={`pill ${m.group}`} onClick={() => setMeet(m)}>{m.title}</button>)}</div>}
        <div className="scroll">
          <div className="hrs" data-hours={date} style={{ height: (hi - lo) * PX }} onClick={start(date)}>
            {hourMarks.map(m => <div className="hr" key={m.top} style={{ top: m.top }}><span>{m.text}</span></div>)}
            {blocks(day, 58)}
            {date === today && nowTop !== null && <div className="now" style={{ top: nowTop }}><span>{clock(minute)}</span></div>}
          </div>
        </div>
      </div>
    </main>}
    <nav className="tabs">{TABS.map(([t, c]) => <button key={t} className={t === tab ? 'on' : c} aria-current={t === tab ? 'page' : undefined} onClick={() => show(t as Tab)}>{t}</button>)}</nav>
    {who}
    {drag && drag.over !== 'hours' && <div className={`ghost ${drag.t.group ?? 'none'}`} style={{ left: drag.x + 10, top: drag.y + 8 }}>{drag.t.title}</div>}
    {(fail || undo) && <div className="toast" role="status">{fail || undo!.text}{!fail && <button onClick={() => { undo!.back(); setUndo(null) }}>Undo</button>}</div>}
    {editing && <Editor e={editing} today={today} goals={gs} items={items} made={setGoal} close={() => setEditing(null)} pos={Math.max(0, ...(editing.kind === 'goal' ? gs : editing.kind === 'habit' ? hs : all).map(t => t.pos)) + 1}
      removed={(back, text = 'Deleted') => setUndo({ text, back })} />}
    {meet && <Sheet close={() => setMeet(null)} label={meet.title}>
      <div className="title">{meet.title}</div>
      <div className="f"><span>Day</span>{say(meet.date, { weekday: 'long', day: 'numeric', month: 'long' })}</div>
      <div className="f"><span>Time</span>{meet.start === undefined ? 'All day' : `${clock(meet.start)} to ${clock(meet.start + meet.len!)}`}</div>
      {meet.where && <div className="f"><span>Where</span><div className="long">{meet.where}</div></div>}
      <div className="f"><span>From</span><span className={`pill ${meet.group}`}>{meet.cal}</span></div>
    </Sheet>}
    {account && <Account close={() => setAccount(false)} />}
    {connect && <Connect close={() => { stopAsking(); setConnect(false) }} />}
  </>
}

const Head = ({ children, group = '' }: { children: ReactNode; group?: string }) => <h2 className={group}><u />{children}</h2>
const Tick = ({ title, on, onTick }: { title: string; on: boolean; onTick: () => void }) =>
  <button type="button" className="cb" role="checkbox" aria-checked={on} aria-label={title} onClick={onTick} onPointerDown={e => e.stopPropagation()}><i /></button>

/** Opens the thing's link in a new tab. */
const Go = ({ t }: { t: Task }) => { const to = t.done ? undefined : web(t.link); return to && <a className="go" href={to} target="_blank" rel="noreferrer" aria-label={`Start ${t.title}`} draggable={false} onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>Start</a> }

function Row({ title, on, group = '', side, onTick, onOpen, onPress }: { title: string; on: boolean; group?: string; side?: ReactNode; onTick: () => void; onOpen: () => void; onPress?: (e: Press) => void }) {
  return <div className={`k ${group} ${on ? 'done' : ''}`} onPointerDown={onPress}><Tick title={title} on={on} onTick={onTick} /><button className="name" onClick={onOpen}>{title}</button>{side}</div>
}

function Add({ label, hint = 'Add', onAdd }: { label: string; hint?: string; onAdd: (t: string) => void }) {
  const [v, set] = useState('')
  const done = () => { if (v.trim()) onAdd(v.trim()); set('') }
  return <form className="k add" onSubmit={e => { e.preventDefault(); done() }}><span>+</span><input value={v} maxLength={500} placeholder={hint} aria-label={label} onChange={e => set(e.target.value)} onBlur={done} /></form>
}

function Week({ date, today, go }: { date: string; today: string; go: (d: string) => void }) {
  return <div className="wk"><button className="turn" aria-label="Previous week" onClick={() => go(shift(date, -7))}>‹</button>{weekOf(date).map(d => <button key={d} className={`${d === date ? 'on' : ''} ${d === today ? 'today' : ''}`} aria-pressed={d === date} aria-label={say(d, { weekday: 'long', day: 'numeric', month: 'long' })} onClick={() => go(d)}>{say(d, { weekday: 'short' })}<b>{+d.slice(8)}</b></button>)}<button className="turn" aria-label="Next week" onClick={() => go(shift(date, 7))}>›</button></div>
}

function Sheet({ close, label, children }: { close: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current!.showModal() }, [])
  return <dialog ref={ref} className="pop" aria-label={label} onClose={close} onPointerDown={e => { if (e.target === e.currentTarget) ref.current!.close() }}><div>{children}</div></dialog>
}

const near = (d: string, today: string) => say(d, { day: 'numeric', month: 'short', year: d.slice(0, 4) === today.slice(0, 4) || Math.abs(idx(d) - idx(today)) < 183 ? undefined : 'numeric' })
type Plans = { picked: string; pick: (id: string) => void; list: Goal[]; all: Task[]; today: string; who: ReactNode; edit: (e: Editing) => void }

/** Goals on the left, the chosen one's steps and week on the right. */
function Goals({ list, all, today, who, picked, pick, edit }: Plans) {
  const goal = list.find(g => g.id === picked) ?? list[0], mine = goal ? steps(all, goal.id) : []
  return <main className="book page">
    <div className="L">
      <header><h1>Goals</h1><span className="gap" />{who}<button className="btn dk new" aria-label="New goal" onClick={() => edit({ kind: 'goal', title: '', date: '', group: 'me' })}><span>New goal</span></button></header>
      <div className="lists">{list.map(g => {
        const s = steps(all, g.id).filter(t => !t.of), n = s.filter(t => t.done).length
        return <button key={g.id} className={`g ${g.group} ${g === goal ? 'on' : ''} ${g.done ? 'done' : ''}`} aria-pressed={g === goal} onClick={() => pick(g.id)}>
          <span><b>{g.title}</b>{g.date && <small>{near(g.date, today)}</small>}</span>
          <i role="img" aria-label={`${n} of ${s.length} steps done`}><i style={{ width: `${g.done ? 100 : s.length ? n / s.length * 100 : 0}%` }} /></i>
        </button>
      })}</div>
    </div>
    <div className={`R ${goal?.group ?? ''}`}>{goal && <div className="lists" key={goal.id}>
      <header><h1>{goal.title}</h1><span className="gap" /><button className="btn" onClick={() => edit({ kind: 'goal', ...goal, date: goal.date ?? '' })}>Edit</button></header>
      <Head group={goal.group}>Steps</Head>
      {mine.filter(t => !t.of).map(t => <Row key={t.id} title={t.title} on={!!t.done} group={goal.group} side={t.date && <small>{near(t.date, today)}</small>} onTick={() => tick(t, today)} onOpen={() => edit({ kind: 'task', ...t })} />)}
      <Add label="Add a step" onAdd={title => put('task', { id: crypto.randomUUID(), title, date: '', goal: goal.id, group: goal.group, pos: Math.max(0, ...all.map(t => t.pos)) + 1 })} />
      <Head group={goal.group}>This week</Head>
      <div className="wkg">{weekOf(today).map(d => {
        const on = mine.filter(t => t.date === d), name = say(d, { weekday: 'long' })
        return <div key={d} className={d === today ? 'today' : ''}><span>{say(d, { weekday: 'short' })}</span>
          {on.map(t => <button key={t.id} title={t.title} className={t.done ? 'done' : ''} onClick={() => edit({ kind: 'task', ...t })}>{t.title}</button>)}
          {!on.length && <button className="free" aria-label={`Add a step on ${name}`} onClick={() => edit({ kind: 'task', title: '', date: d, goal: goal.id, group: goal.group })} />}
        </div>
      })}</div>
    </div>}</div>
    <div className="fold" />
  </main>
}

const HabitRow = ({ h, items, date, edit }: { h: Habit; items: Items; date: string; edit: (e: Editing) => void }) =>
  <Row title={h.title} on={ticked(items, h.id, date)} group="me" onTick={() => tickHabit(items, h.id, date)} onOpen={() => edit({ kind: 'habit', date, ...h })} />

/** Today and the last seven days on the left, five whole weeks on the right. */
function Habits({ list, items, today, who, edit }: { list: Habit[]; items: Items; today: string; who: ReactNode; edit: (e: Editing) => void }) {
  const end = weekOf(today)[6], days = Array.from({ length: 35 }, (_, i) => shift(end, i - 34)), long = (d: string) => say(d, { day: 'numeric', month: 'long' })
  return <main className="book page habits">
    <div className="L">
      <header><h1>Habits</h1><span className="gap" />{who}<button className="btn dk new" aria-label="New habit" onClick={() => edit({ kind: 'habit', title: '', date: today })}><span>New habit</span></button></header>
      {list.length > 0 && <div className="lists">
        <Head group="me">Today</Head>
        {list.map(h => <HabitRow key={h.id} h={h} items={items} date={today} edit={edit} />)}
        <div className="last me">
          <h2>Last 7 days</h2>
          {list.map(h => { const n = Array.from({ length: 7 }, (_, i) => shift(today, -i)).filter(d => ticked(items, h.id, d)).length; return <div key={h.id}><span>{h.title}<small>{n} of 7</small></span><i><i style={{ width: `${n / 7 * 100}%` }} /></i></div> })}
        </div>
      </div>}
    </div>
    <div className="R">{list.length > 0 && <div className="lists">
      <header><h1>{long(days[0])} to {long(end)}</h1></header>
      <div className="grids me">{list.map(h => <section key={h.id} aria-label={h.title}><h2>{h.title}</h2>
        <div className="sq">{days.map(d => { const name = say(d, { weekday: 'long', day: 'numeric', month: 'long' }); return <button key={d} role="checkbox" aria-checked={ticked(items, h.id, d)} aria-label={name} title={name} disabled={d > today} onClick={() => tickHabit(items, h.id, d)} /> })}</div>
      </section>)}</div>
    </div>}</div>
    <div className="fold" />
  </main>
}

const LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
function Editor({ e, today, goals, items, made, close, pos, removed }: { made: (goal: string) => void; e: Editing; today: string; goals: Goal[]; items: Items; close: () => void; pos: number; removed: (back: () => void, text?: string) => void }) {
  const [v, set] = useState(e), [from, setFrom] = useState(field(e.start)), [to, setTo] = useState(field(e.start === undefined ? undefined : e.start + (e.len ?? 60)))
  // One day of a series can be changed alone, or with every later one.
  const series = e.of && items[e.of] && !items[e.of].deleted ? items[e.of].data as Task : undefined, [later, setLater] = useState(false), [asking, setAsking] = useState(false), alone = !!series && !later
  const start = minutes(from), end = minutes(to), up = (n: Partial<Editing>) => set({ ...v, ...n })
  function submit(ev: FormEvent) {
    ev.preventDefault()
    const title = v.title.trim(), id = v.id ?? crypto.randomUUID()
    if (!title) return
    if (v.kind === 'habit') put('habit', { id, title, pos: v.pos ?? pos })
    else if (v.kind === 'goal') { put('goal', { id, title, pos: v.pos ?? pos, group: v.group ?? 'me', date: v.date || undefined, done: v.done }); made(id) }
    else {
      const start = v.date ? minutes(from) : undefined, len = start === undefined ? undefined : Math.min(1440 - start, end !== undefined && end > start ? end - start : 60)
      const t: Task = { id, title, date: v.date, pos: v.pos ?? pos, start, len, group: v.group, note: v.note?.trim() || undefined, link: web(v.link), done: v.done, goal: v.goal, of: v.of, repeat: v.date && !alone ? v.repeat : undefined, remind: v.remind || undefined }
      save(...later ? fromHere(items, id, { ...t, id: crypto.randomUUID(), of: undefined }) : write(t))
    }
    close()
  }
  function remove(which: 'one' | 'later' | 'all' = 'one') {
    // A goal takes its unfinished steps with it. Finished ones stay on their days.
    const { kind, id, ...data } = e, left = kind === 'goal' ? saved(items).filter(t => t.goal === id && !t.done) : []
    if (which === 'later') removed(save(...fromHere(items, id!, null)), 'This and later ones deleted')
    else if (which === 'all') removed(save(...whole(items, e.of!)), 'All of them deleted')
    else {
      const back = save({ id: id!, kind, data, deleted: true }, ...left.map(({ id, ...data }) => ({ id, kind: 'task' as const, data, deleted: true })))
      // A day that was never saved has nothing to go back to, so it is saved now.
      removed(series && !items[id!] ? () => { put('task', { ...data, id: id! } as Task) } : back, left.length ? `Goal and ${left.length} step${left.length === 1 ? '' : 's'} deleted` : undefined)
    }
    close()
  }
  return <Sheet close={close} label={e.title || 'New'}><form onSubmit={submit}>
    <div className={`title ${v.kind === 'habit' ? 'me' : v.group ?? ''}`}>
      {v.kind !== 'habit' && v.id && <Tick title="Done" on={!!v.done} onTick={() => up({ done: v.done ? undefined : today })} />}
      <input value={v.title} maxLength={500} placeholder="What?" aria-label="Name" autoFocus={!v.id} required onChange={x => up({ title: x.target.value })} />
    </div>
    {v.kind === 'task' && <>
      {series && <div className="f"><span>Change</span><div className="pills">{[false, true].map(l => <button type="button" key={+l} className="pill none" aria-pressed={later === l} onClick={() => { setLater(l); up({ date: e.date, repeat: l ? series.repeat : undefined }) }}>{l ? 'This and later' : 'Only this day'}</button>)}</div></div>}
      {!later && <label className="f"><span>{v.repeat?.length ? 'From' : 'Day'}</span><input type="date" required={!v.goal} value={v.date} min="2000-01-01" max="2099-12-31" onChange={x => up({ date: x.target.value })} /></label>}
      {v.date && <div className="f"><span>Time</span><input type="time" aria-label="From" value={from} onChange={x => {
        const n = minutes(x.target.value)
        if (n !== undefined) setTo(field(Math.min(1439, n + (start !== undefined && end !== undefined && end > start ? end - start : 60)))); else if (!x.target.value) setTo('')
        setFrom(x.target.value)
      }} />{start !== undefined && <>to <input type="time" aria-label="To" value={to} onChange={x => setTo(x.target.value)} /><button type="button" className="clear" onClick={() => { setFrom(''); setTo('') }}>Clear</button></>}</div>}
      {v.date && start !== undefined && <label className="f"><span>Remind</span><select value={v.remind ?? 0} onChange={x => up({ remind: +x.target.value })}>{REMIND.map(([n, t]) => <option key={n} value={n}>{t}</option>)}</select></label>}
      {v.date && !alone && <div className="f"><span>Repeat</span><div className="week7">{weekOf(today).map((d, i) => { const on = !!v.repeat?.includes(weekday(d)); return <button type="button" key={i} aria-pressed={on} aria-label={`Every ${say(d, { weekday: 'long' })}`} onClick={() => up({ repeat: on ? v.repeat!.filter(x => x !== i) : [...v.repeat ?? [], i].sort() })}>{LETTERS[i]}</button> })}</div></div>}
      {goals.length > 0 && <label className="f"><span>Goal</span><select value={v.goal ?? ''} onChange={x => up({ goal: x.target.value || undefined, group: goals.find(g => g.id === x.target.value)?.group })}><option value="">None</option>{goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}</select></label>}
      {!v.goal && <div className="f"><span>Kind</span><Pills value={v.group ?? ''} set={g => up({ group: v.group === g ? undefined : g })} /></div>}
      {(v.group === 'es' || v.link) && <label className="f"><span>Link</span><input className="url" inputMode="url" autoCapitalize="off" spellCheck={false} maxLength={2000} placeholder="Paste a link" value={v.link ?? ''} onChange={x => {
        x.target.setCustomValidity(x.target.value.trim() && !web(x.target.value) ? "This doesn't look like a link." : '')
        up({ link: x.target.value })
      }} /></label>}
      <label className="f"><span>Notes</span><textarea rows={1} maxLength={4000} placeholder="Add a note" value={v.note ?? ''} onChange={x => up({ note: x.target.value })} /></label>
    </>}
    {v.kind === 'goal' && <>
      <label className="f"><span>By</span><input type="date" value={v.date} min="2000-01-01" max="2099-12-31" onChange={x => up({ date: x.target.value })} /></label>
      <div className="f"><span>Kind</span><Pills value={v.group ?? ''} set={group => up({ group })} /></div>
    </>}
    {asking ? <div className="ask" role="group" aria-label="Delete which ones?">
      <div>Delete which ones?<button type="button" className="clear" onClick={() => setAsking(false)}>Cancel</button></div>
      <div className="acts">{([['one', 'Only this one'], ['later', 'This and later'], ['all', 'All']] as const).map(([w, t], i) => <button type="button" key={w} autoFocus={!i} className="btn del" onClick={() => remove(w)}>{t}</button>)}</div>
    </div> : <div className="acts">{v.id && <button type="button" className="btn del" onClick={() => series ? setAsking(true) : remove()}>Delete</button>}<span className="gap" /><button className="btn dk">Save</button></div>}
  </form></Sheet>
}

const STATE = { off: '', syncing: 'Syncing…', synced: 'Synced', offline: 'Offline. Changes are saved here.', problem: '', other: '' }
function Account({ close }: { close: () => void }) {
  const c = useCloud()
  return <Sheet close={close} label="Account">
    <div className="title"><b>{c.email || 'Not signed in'}</b></div>
    <p>{c.note || STATE[c.kind] || 'Use the same Google account as Headroom.'}</p>
    {c.email && <Ring on={c.ring} />}
    {c.email && <Calendars />}
    <div className="acts">{c.email ? <button className="btn" onClick={signOut}>Sign out</button> : <button className="btn dk" onClick={signIn}>Sign in with Google</button>}<span className="gap" /><button className="btn" onClick={close}>Close</button></div>
  </Sheet>
}

/** Asks before letting Claude see and change things. */
function Connect({ close }: { close: () => void }) {
  const { email } = useCloud(), [who, setWho] = useState<Asker | null>(null), [note, setNote] = useState(''), [busy, setBusy] = useState(false)
  useEffect(() => { if (email) whoAsks().then(setWho, () => setNote('This request has expired. Go back and connect again.')) }, [email])
  const reply = (yes: boolean) => { setBusy(true); letIn(yes).catch(() => { setBusy(false); setNote("That didn't work. Go back and connect again.") }) }
  return <Sheet close={close} label="Connect">
    <div className="title"><b>{who ? `Let ${who.name} connect?` : 'Connect'}</b></div>
    <p>{note || (!email ? 'Sign in first, with the same Google account as Headroom.' : who ? `It could see, add and change things in Legroom, and see and add entries in Headroom, as ${email}. You will go back to ${who.site}.` : 'Checking…')}</p>
    <div className="acts">{!email ? <button className="btn dk" onClick={signIn}>Sign in with Google</button> : who && !note && <button className="btn dk" disabled={busy} onClick={() => reply(true)}>Allow</button>}<span className="gap" />
      <button className="btn" disabled={busy} onClick={() => who && !note ? reply(false) : close()}>{who && !note ? "Don't allow" : 'Close'}</button></div>
  </Sheet>
}

function Ring({ on }: { on: boolean }) {
  const [note, setNote] = useState(''), [busy, setBusy] = useState(false)
  return <>
    <div className="cal ring"><span className="name">Reminders on this device</span>
      <button className="sw" role="switch" aria-checked={on} aria-label="Reminders on this device" disabled={busy} onClick={async () => { setBusy(true); setNote(on ? '' : 'Turning on. This can take half a minute.'); setNote(on ? (await ringOff(), '') : await ringOn()); setBusy(false) }} /></div>
    {note && <p role="alert">{note}</p>}
  </>
}

const Pills = ({ value, set }: { value: string; set: (g: string) => void }) => <div className="pills">{GROUPS.map(([g, t]) => <button type="button" key={g} className={`pill ${g}`} aria-pressed={value === g} onClick={() => set(g)}>{t}</button>)}</div>

function Calendars() {
  const { items } = useLocal(), { calFail, google } = useCloud(), list = cals(items), linked = list.some(c => c.id === GOOGLE_CAL), several = list.filter(c => isGoogle(c.id)).length > 1
  const [adding, setAdding] = useState(false), [link, setLink] = useState(''), [group, setGroup] = useState('work'), [note, setNote] = useState(''), [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true)
    const n = await addCalendar(link, group)
    setBusy(false); setNote(n)
    if (!n) { setAdding(false); setLink('') }
  }
  return <>
    <h2>Calendars</h2>
    {list.map(c => <div className={`cal ${c.group}`} key={c.id}><u /><span className="name">{c.name}{calFail.includes(c.id) && <small> Not updating</small>}{several && c.id === GOOGLE_CAL && <small> Holds your tasks</small>}</span>
      {isGoogle(c.id) && calFail.includes(c.id) && <button className="clear" onClick={() => connectGoogle(c.id === GOOGLE_CAL ? 'both' : 'read')}>Connect again</button>}
      <button className="clear" onClick={async () => setNote(await removeCalendar(c))}>Remove</button>
      <button className="sw" role="switch" aria-checked={c.on} aria-label={`Show ${c.name}`} onClick={() => { const { id, ...data } = c; save({ id, kind: 'settings', data: { ...data, on: !c.on }, deleted: false }) }} /></div>)}
    {adding ? <form onSubmit={submit}>
      <p>In Google Calendar on a computer, open Settings and choose your calendar. Copy “Secret address in iCal format” and paste it here.</p>
      <label className="f"><span>Link</span><input value={link} required autoFocus autoComplete="off" spellCheck={false} placeholder="https://calendar.google.com/…" onChange={e => setLink(e.target.value)} /></label>
      <div className="f"><span>Kind</span><Pills value={group} set={setGroup} /></div>
      <div className="acts"><span className="gap" /><button type="button" className="btn" onClick={() => { setAdding(false); setNote('') }}>Cancel</button><button className="btn dk" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button></div>
    </form> : <>
      <button className="k add more" onClick={() => connectGoogle(linked ? 'read' : 'both')}><span>+</span>{linked ? 'Connect another Google account' : 'Connect Google Calendar'}</button>
      <button className="k add more" onClick={() => setAdding(true)}><span>+</span>Add a calendar by link</button>
    </>}
    {google && <p role="status">{google}</p>}
    {note && <p role="alert">{note}</p>}
  </>
}
