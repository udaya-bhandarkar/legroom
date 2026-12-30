// Works offline first. Every change is saved here and marked unsent; the newest change to a thing wins everywhere.
export type Item = { id: string; kind: 'task' | 'habit' | 'tick' | 'goal' | 'step' | 'meal' | 'shop' | 'topic' | 'settings'; data: Record<string, unknown>; deleted: boolean; at: number }
export type Row = Item & { rev: number }
export type Items = Record<string, Item>
/** `user` is the account this device's planner belongs to, or '' before the first sign-in. */
export type Local = { items: Items; unsent: string[]; cursor: number; user: string }
export type Api = { pull(after: number, limit: number): Promise<Row[]>; push(changes: Item[]): Promise<Row[]> }
export type Store = { read(): Local; update(f: (l: Local) => Local): void }

export const empty = (): Local => ({ items: {}, unsent: [], cursor: 0, user: '' })

/** Records changes made here. */
export function change(l: Local, list: Omit<Item, 'at'>[], now = Date.now()): Local {
  const items = { ...l.items }, unsent = new Set(l.unsent)
  // Always later than the version it replaces, even if that came from a device with a faster clock.
  for (const i of list) { items[i.id] = { ...i, at: Math.max(now, (items[i.id]?.at ?? 0) + 1) }; unsent.add(i.id) }
  return { ...l, items, unsent: [...unsent] }
}

/** Takes in server rows. `sent` is what was just pushed, so an edit made while it was in flight is kept. */
export function take(l: Local, rows: Row[], sent: Item[] = []): Local {
  const items = { ...l.items }, unsent = new Set(l.unsent), out = new Map(sent.map(i => [i.id, i.at]))
  for (const { rev: _, ...row } of rows) {
    const mine = items[row.id]
    if (mine && unsent.has(row.id) && mine.at > row.at && out.get(row.id) !== mine.at) continue
    items[row.id] = row; unsent.delete(row.id)
  }
  return { ...l, items, unsent: [...unsent] }
}

const PAGE = 500, BATCH = 200
export async function sync(api: Api, store: Store) {
  for (;;) {
    const rows = await api.pull(store.read().cursor, PAGE)
    if (rows.length) store.update(l => ({ ...take(l, rows), cursor: rows[rows.length - 1].rev }))
    if (rows.length < PAGE) break
  }
  for (;;) {
    const l = store.read(), sent = l.unsent.slice(0, BATCH).map(id => l.items[id])
    if (!sent.length) return
    const rows = await api.push(sent)
    store.update(n => take(n, rows, sent))
  }
}
