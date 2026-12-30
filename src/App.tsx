import { useEffect, useRef, useState, type FormEvent, type PointerEvent as Press, type ReactNode } from 'react'
import type { Meeting } from './calendar.ts'
import { addCalendar, removeCalendar, signIn, signOut, useCloud } from './cloud.ts'
import { cals, clock, columns, dayOf, field, GROUPS, habits, idx, isTimed, localToday, minutes, place, range, say, shift, since, SNAP, tasks, tickId, weekOf, type Habit, type Task, type Timed } from './model.ts'
import { due } from './money.ts'
import { save, useFail, useLocal } from './store.ts'

const TABS = [['Day', ''], ['Week', ''], ['Goals', 'run'], ['Habits', 'me'], ['Meals', 'meal'], ['Study', 'es']]
const PX = 44
type Kind = 'task' | 'habit'
type Editing = { kind: Kind; id?: string; title: string; date: string; pos?: number; start?: number; len?: number; group?: string; note?: string; done?: string }
type Drag = { t: Task; start: number; len: number; x: number; y: number; over: 'hours' | 'list' | '' }

type Meet = Meeting & { cal: string; group: string }

const put = (kind: Kind, { id, ...data }: Task | Habit) => save({ id, kind, data, deleted: false })
const tick = (t: Task, today: string) => put('task', { ...t, done: t.done ? undefined : today })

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
  const [editing, setEditing] = useState<Editing | null>(null), [account, setAccount] = useState(false), [meet, setMeet] = useState<Meet | null>(null)
  const [undo, setUndo] = useState<{ text: string; back: () => void } | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const hours = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null)

  const date = picked || today, go = (d: string) => setPicked(d === today ? '' : d)
  const all = tasks(items), { todo, timed, carried } = dayOf(all, date, today), hs = habits(items)
  const meets: Meet[] = cals(items).filter(c => c.on).flatMap(c => (cloud.calendars[c.id]?.on(date) ?? []).map(e => ({ ...e, cal: c.name, group: c.group })))
  const booked = meets.filter((m): m is Meet & { start: number; len: number } => m.start !== undefined), allDay = meets.filter(m => m.start === undefined)
  const [lo, hi] = range([...timed, ...booked]), money = due(cloud.money, date, shift(date, 2))

  useEffect(() => { if (undo) { const t = setTimeout(() => setUndo(null), 6000); return () => clearTimeout(t) } }, [undo])
  useEffect(() => { document.title = date === today ? 'Legroom' : `${say(date, { weekday: 'short', day: 'numeric', month: 'short' })} – Legroom` }, [date, today])

  const add = (kind: Kind, title: string) => {
    const pos = Math.max(0, ...(kind === 'task' ? all : hs).map(x => x.pos)) + 1, id = crypto.randomUUID()
    put(kind, kind === 'task' ? { id, title, date, pos } : { id, title, pos })
  }
  const edit = (t: Task) => setEditing({ kind: 'task', ...t })

  /** Drags something onto the hours, along them, back to the list, or by its bottom edge. Touch keeps its scrolling. */
  function press(e: Press, t: Task, size = false) {
    if (e.pointerType === 'touch' || e.button || !hours.current?.offsetParent) return
    e.stopPropagation()
    const x0 = e.clientX, y0 = e.clientY, len = t.len ?? 60
    const at = (y: number) => lo * 60 + (y - hours.current!.getBoundingClientRect().top) / PX * 60
    const grab = isTimed(t) && t.date === date ? at(y0) - t.start : 0
    const within = (el: HTMLElement | null, x: number, y: number) => { const r = el?.getBoundingClientRect(); return !!r && x > r.left && x < r.right && y > r.top - 12 && y < r.bottom + 12 }
    let d: Drag | null = null
    const move = (v: PointerEvent) => {
      if (!d && Math.hypot(v.clientX - x0, v.clientY - y0) < 5) return
      const m = at(v.clientY)
      d = size && isTimed(t) ? { t, start: t.start, len: Math.max(SNAP, Math.min(1440, Math.round(m / SNAP) * SNAP) - t.start), x: v.clientX, y: v.clientY, over: 'hours' }
        : { t, start: place(m - grab, len), len, x: v.clientX, y: v.clientY, over: within(hours.current, v.clientX, v.clientY) ? 'hours' : within(list.current, v.clientX, v.clientY) ? 'list' : '' }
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
      if (d.over === 'hours') put('task', { ...t, date, start: d.start, len: d.len })
      else if (d.over === 'list' && isTimed(t) && t.date === date) put('task', { ...t, start: undefined, len: undefined })
    }
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', end); addEventListener('keydown', key)
  }

  const row = (t: Task, side?: ReactNode) => <Row key={t.id} title={t.title} on={!!t.done} group={t.group} side={side} onTick={() => tick(t, today)} onOpen={() => edit(t)} onPress={e => press(e, t)} />
  const shown = drag?.over === 'hours' ? [...timed.filter(t => t.id !== drag.t.id), { ...drag.t, start: drag.start, len: drag.len } as Timed].sort((a, b) => a.start - b.start || b.len - a.len) : timed
  const nowTop = date === today && minute >= lo * 60 && minute <= hi * 60 ? (minute / 60 - lo) * PX : null
  const initial = cloud.email[0]?.toUpperCase()
  const who = <button className="who" aria-label="Account" onClick={() => setAccount(true)}>{initial ?? <svg viewBox="0 0 16 16"><circle cx="8" cy="5.5" r="2.6" /><path d="M3 13.5a5 5 0 0 1 10 0" /></svg>}</button>
  const newTask = (start?: number) => setEditing({ kind: 'task', title: '', date, start, len: start === undefined ? undefined : 60 })

  return <>
    <main className={`book ${view}`}>
      <div className="L" ref={list}>
        <header className="top">
          <div className="big">{+date.slice(8)}</div>
          <div>
            <h1>{say(date, { weekday: 'long' })}</h1>
            <div className="month"><span className="wide">{say(date, { month: 'long', year: 'numeric' })}</span><span className="slim">{say(date, { month: 'short', year: 'numeric' })}</span>
              <button aria-label="Previous week" onClick={() => go(shift(date, -7))}>‹</button><button aria-label="Next week" onClick={() => go(shift(date, 7))}>›</button>
              {date !== today && <button className="back" onClick={() => go(today)}>Today</button>}
            </div>
          </div>
          <span className="gap" />{who}
          <button className="btn dk new" aria-label="Add" onClick={() => newTask()}><span>Add</span></button>
        </header>
        <Week date={date} today={today} go={go} />
        <div className="seg">{(['list', 'hours'] as const).map(v => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'list' ? 'List' : 'Hours'}</button>)}</div>
        <div className="lists">
          <Head>To do</Head>
          {todo.map(t => row(t))}
          <Add label="Add a to-do" onAdd={t => add('task', t)} />
          {carried.length > 0 && <><Head>Carried over</Head>{carried.map(t => row(t, <small>{since(t.date, today)}</small>))}</>}
          <Head group="me">Habits</Head>
          {hs.map(h => {
            const id = tickId(h.id, date), on = !!items[id] && !items[id].deleted
            return <Row key={h.id} title={h.title} on={on} group="me" onTick={() => save({ id, kind: 'tick', data: { habit: h.id, date }, deleted: on })} onOpen={() => setEditing({ kind: 'habit', date, ...h })} />
          })}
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
        {allDay.length > 0 && <div className="days"><span>All day</span>{allDay.map(m => <button key={m.id} className={`pill ${m.group}`} onClick={() => setMeet(m)}>{m.title}</button>)}</div>}
        <div className="scroll">
          <div className="hrs" ref={hours} style={{ height: (hi - lo) * PX }} onClick={e => { if (e.target === e.currentTarget) newTask(place(lo * 60 + Math.floor((e.clientY - e.currentTarget.getBoundingClientRect().top) / PX * 2) * 30, 60)) }}>
            {Array.from({ length: hi - lo + 1 }, (_, i) => <div className="hr" key={i} style={{ top: i * PX }}>{(nowTop === null || Math.abs(i * PX - nowTop) > 14) && <span>{lo + i}:00</span>}</div>)}
            {columns([...shown, ...booked].sort((a, b) => a.start - b.start || b.len - a.len)).map(({ t, col, of }) => {
              const spot = { top: (t.start / 60 - lo) * PX + 1.5, height: Math.max(16, t.len / 60 * PX - 3), left: `calc(58px + (100% - 58px) * ${col / of})`, width: `calc((100% - 58px) / ${of} - ${col + 1 < of ? 3 : 0}px)` }
              if ('cal' in t) return <div key={t.id} style={spot} className={`ev ${t.group} ${date < today || date === today && t.start + t.len <= minute ? 'past' : ''} ${t.len < 30 ? 'short' : ''}`}><button className="name" onClick={() => setMeet(t)}>{t.title}</button></div>
              const past = t.done || date < today || date === today && t.start + t.len <= minute
              return <div key={t.id} className={`ev ${t.group ?? 'none'} ${past ? 'past' : ''} ${t.done ? 'done' : ''} ${t.len < 30 ? 'short' : ''} ${drag?.t.id === t.id ? 'held' : ''}`}
                style={spot} onPointerDown={e => press(e, t)}>
                <button className="name" onClick={() => edit(t)} aria-label={`${t.title}, ${clock(t.start)} to ${clock(t.start + t.len)}`}>{t.title}{drag?.t.id === t.id && <em>{clock(t.start)}–{clock(t.start + t.len)}</em>}</button>
                <Tick title={t.title} on={!!t.done} onTick={() => tick(t, today)} />
                <span className="grip" onPointerDown={e => press(e, t, true)} />
              </div>
            })}
            {nowTop !== null && <div className="now" style={{ top: nowTop }}><span>{clock(minute)}</span></div>}
          </div>
        </div>
      </div>
    </main>
    <nav className="tabs">{TABS.map(([t, c]) => <button key={t} className={t === 'Day' ? 'on' : c} disabled={t !== 'Day'} aria-current={t === 'Day' ? 'page' : undefined}>{t}</button>)}</nav>
    {who}
    {drag && drag.over !== 'hours' && <div className={`ghost ${drag.t.group ?? 'none'}`} style={{ left: drag.x + 10, top: drag.y + 8 }}>{drag.t.title}</div>}
    {(fail || undo) && <div className="toast" role="status">{fail || undo!.text}{!fail && <button onClick={() => { undo!.back(); setUndo(null) }}>Undo</button>}</div>}
    {editing && <Editor e={editing} today={today} close={() => setEditing(null)} pos={Math.max(0, ...all.map(t => t.pos)) + 1}
      removed={back => setUndo({ text: 'Deleted', back })} />}
    {meet && <Sheet close={() => setMeet(null)} label={meet.title}>
      <div className="title">{meet.title}</div>
      <div className="f"><span>Day</span>{say(meet.date, { weekday: 'long', day: 'numeric', month: 'long' })}</div>
      <div className="f"><span>Time</span>{meet.start === undefined ? 'All day' : `${clock(meet.start)} to ${clock(meet.start + meet.len!)}`}</div>
      {meet.where && <div className="f"><span>Where</span><div className="long">{meet.where}</div></div>}
      <div className="f"><span>From</span><span className={`pill ${meet.group}`}>{meet.cal}</span></div>
    </Sheet>}
    {account && <Account close={() => setAccount(false)} />}
  </>
}

const Head = ({ children, group = '' }: { children: ReactNode; group?: string }) => <h2 className={group}><u />{children}</h2>
const Tick = ({ title, on, onTick }: { title: string; on: boolean; onTick: () => void }) =>
  <button className="cb" role="checkbox" aria-checked={on} aria-label={title} onClick={onTick} onPointerDown={e => e.stopPropagation()}><i /></button>

function Row({ title, on, group = '', side, onTick, onOpen, onPress }: { title: string; on: boolean; group?: string; side?: ReactNode; onTick: () => void; onOpen: () => void; onPress?: (e: Press) => void }) {
  return <div className={`k ${group} ${on ? 'done' : ''}`} onPointerDown={onPress}><Tick title={title} on={on} onTick={onTick} /><button className="name" onClick={onOpen}>{title}</button>{side}</div>
}

function Add({ label, onAdd }: { label: string; onAdd: (t: string) => void }) {
  const [v, set] = useState('')
  const done = () => { if (v.trim()) onAdd(v.trim()); set('') }
  return <form className="k add" onSubmit={e => { e.preventDefault(); done() }}><span>+</span><input value={v} maxLength={200} placeholder="Add" aria-label={label} onChange={e => set(e.target.value)} onBlur={done} /></form>
}

function Week({ date, today, go }: { date: string; today: string; go: (d: string) => void }) {
  return <div className="wk">{weekOf(date).map(d => <button key={d} className={`${d === date ? 'on' : ''} ${d === today ? 'today' : ''}`} aria-pressed={d === date} aria-label={say(d, { weekday: 'long', day: 'numeric', month: 'long' })} onClick={() => go(d)}>{say(d, { weekday: 'short' })}<b>{+d.slice(8)}</b></button>)}</div>
}

function Sheet({ close, label, children }: { close: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current!.showModal() }, [])
  return <dialog ref={ref} className="pop" aria-label={label} onClose={close} onPointerDown={e => { if (e.target === e.currentTarget) ref.current!.close() }}><div>{children}</div></dialog>
}

function Editor({ e, today, close, pos, removed }: { e: Editing; today: string; close: () => void; pos: number; removed: (back: () => void) => void }) {
  const [v, set] = useState(e), [from, setFrom] = useState(field(e.start)), [to, setTo] = useState(field(e.start === undefined ? undefined : e.start + (e.len ?? 60)))
  const start = minutes(from), end = minutes(to), up = (n: Partial<Editing>) => set({ ...v, ...n })
  function submit(ev: FormEvent) {
    ev.preventDefault()
    const title = v.title.trim(), id = v.id ?? crypto.randomUUID()
    if (!title) return
    if (v.kind === 'habit') put('habit', { id, title, pos: v.pos ?? pos })
    else {
      const len = start === undefined ? undefined : Math.min(1440 - start, end !== undefined && end > start ? end - start : 60)
      put('task', { id, title, date: v.date || e.date, pos: v.pos ?? pos, start, len, group: v.group, note: v.note?.trim() || undefined, done: v.done })
    }
    close()
  }
  return <Sheet close={close} label={e.title || 'New'}><form onSubmit={submit}>
    <div className={`title ${v.kind === 'habit' ? 'me' : v.group ?? ''}`}>
      {v.kind === 'task' && v.id && <Tick title="Done" on={!!v.done} onTick={() => up({ done: v.done ? undefined : today })} />}
      <input value={v.title} maxLength={200} placeholder="What?" aria-label="Name" autoFocus={!v.id} required onChange={x => up({ title: x.target.value })} />
    </div>
    {v.kind === 'task' && <>
      <label className="f"><span>Day</span><input type="date" required value={v.date} min="2000-01-01" max="2099-12-31" onChange={x => up({ date: x.target.value })} /></label>
      <div className="f"><span>Time</span><input type="time" aria-label="From" value={from} onChange={x => {
        const n = minutes(x.target.value)
        if (n !== undefined) setTo(field(Math.min(1439, n + (start !== undefined && end !== undefined && end > start ? end - start : 60)))); else if (!x.target.value) setTo('')
        setFrom(x.target.value)
      }} />{start !== undefined && <>to <input type="time" aria-label="To" value={to} onChange={x => setTo(x.target.value)} /><button type="button" className="clear" onClick={() => { setFrom(''); setTo('') }}>Clear</button></>}</div>
      <div className="f"><span>Kind</span><Pills value={v.group ?? ''} set={g => up({ group: v.group === g ? undefined : g })} /></div>
      <label className="f"><span>Notes</span><textarea rows={1} maxLength={4000} placeholder="Add a note" value={v.note ?? ''} onChange={x => up({ note: x.target.value })} /></label>
    </>}
    <div className="acts">{v.id && <button type="button" className="btn del" onClick={() => { const { kind, id, ...data } = e; removed(save({ id: id!, kind, data, deleted: true })); close() }}>Delete</button>}<span className="gap" /><button className="btn dk">Save</button></div>
  </form></Sheet>
}

const STATE = { off: '', syncing: 'Syncing…', synced: 'Synced', offline: 'Offline. Changes are saved here.', problem: '', other: '' }
function Account({ close }: { close: () => void }) {
  const c = useCloud()
  return <Sheet close={close} label="Account">
    <div className="title"><b>{c.email || 'Not signed in'}</b></div>
    <p>{c.note || STATE[c.kind] || 'Use the same Google account as Headroom.'}</p>
    {c.email && <Calendars />}
    <div className="acts">{c.email ? <button className="btn" onClick={signOut}>Sign out</button> : <button className="btn dk" onClick={signIn}>Sign in with Google</button>}<span className="gap" /><button className="btn" onClick={close}>Close</button></div>
  </Sheet>
}

const Pills = ({ value, set }: { value: string; set: (g: string) => void }) => <div className="pills">{GROUPS.map(([g, t]) => <button type="button" key={g} className={`pill ${g}`} aria-pressed={value === g} onClick={() => set(g)}>{t}</button>)}</div>

function Calendars() {
  const { items } = useLocal(), { calFail } = useCloud(), list = cals(items)
  const [adding, setAdding] = useState(false), [link, setLink] = useState(''), [group, setGroup] = useState('work'), [note, setNote] = useState(''), [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true)
    const n = await addCalendar(link, group)
    setBusy(false); setNote(n)
    if (!n) { setAdding(false); setLink('') }
  }
  return <>
    <h2>Calendars</h2>
    {list.map(c => <div className={`cal ${c.group}`} key={c.id}><u /><span className="name">{c.name}{calFail.includes(c.id) && <small> Not updating</small>}</span>
      <button className="clear" onClick={async () => setNote(await removeCalendar(c))}>Remove</button>
      <button className="sw" role="switch" aria-checked={c.on} aria-label={`Show ${c.name}`} onClick={() => { const { id, ...data } = c; save({ id, kind: 'settings', data: { ...data, on: !c.on }, deleted: false }) }} /></div>)}
    {adding ? <form onSubmit={submit}>
      <p>In Google Calendar on a computer, open Settings and choose your calendar. Copy “Secret address in iCal format” and paste it here.</p>
      <label className="f"><span>Link</span><input value={link} required autoFocus autoComplete="off" spellCheck={false} placeholder="https://calendar.google.com/…" onChange={e => setLink(e.target.value)} /></label>
      <div className="f"><span>Kind</span><Pills value={group} set={setGroup} /></div>
      <div className="acts"><span className="gap" /><button type="button" className="btn" onClick={() => { setAdding(false); setNote('') }}>Cancel</button><button className="btn dk" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button></div>
    </form> : <button className="k add more" onClick={() => setAdding(true)}><span>+</span>Add a Google calendar</button>}
    {note && <p role="alert">{note}</p>}
  </>
}
