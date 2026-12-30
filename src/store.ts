// The planner as saved in this browser. Every tab reads and writes the same copy.
import { useSyncExternalStore } from 'react'
import { change, empty, type Item, type Local, type Store } from './sync.ts'

const KEY = 'planner'
const seers = new Set<() => void>()
let raw: string | null = null, now: Local = empty(), fail = ''
/** Called after a change made here is saved. */
export const hooks = { saved: () => {} }

function read(): Local {
  const next = localStorage.getItem(KEY)
  if (next !== raw) { now = next ? { ...empty(), ...JSON.parse(next) } : empty(); raw = next }
  return now
}
function update(f: (l: Local) => Local) {
  const next = f(read()), text = JSON.stringify(next)
  if (text === raw) return
  localStorage.setItem(KEY, text)
  raw = text; now = next; seers.forEach(s => s())
}
export const disk: Store = { read, update }

/** Saves changes made by the person. Returns how to put things back. */
export function save(...list: Omit<Item, 'at'>[]): () => void {
  const before = read().items
  const back = list.map(i => before[i.id] ?? { ...i, deleted: true })
  try { update(l => change(l, list)); fail = '' }
  catch { fail = "That couldn't be saved. This browser's storage is full or turned off."; seers.forEach(s => s()); return () => {} }
  hooks.saved()
  return () => { save(...back) }
}
addEventListener('storage', e => { if (e.key === KEY || e.key === null) seers.forEach(s => s()) })
const watch = (f: () => void) => { seers.add(f); return () => { seers.delete(f) } }
export const useLocal = () => useSyncExternalStore(watch, read)
export const useFail = () => useSyncExternalStore(watch, () => fail)
