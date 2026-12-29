import type { SavedDrawing, Entry } from './drawing'

// Entries (name and thumbnail) are stored separately so the gallery does not load whole drawings.
const ENTRIES = 'entries'
const DRAWINGS = 'drawings'

// Safari in private mode does not support Blob in IndexedDB: its bytes are stored instead.
type Bytes = { bytes: ArrayBuffer; mime: string }

async function pack(v: unknown): Promise<unknown> {
  if (v instanceof Blob) return { bytes: await v.arrayBuffer(), mime: v.type } satisfies Bytes
  if (Array.isArray(v)) return Promise.all(v.map(pack))
  if (typeof v !== 'object' || v === null) return v
  return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await pack(x)])))
}

function unpack(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(unpack)
  if (typeof v !== 'object' || v === null) return v
  if ('bytes' in v) return new Blob([(v as Bytes).bytes], { type: (v as Bytes).mime })
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)]))
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((ok, fail) => {
    const r = indexedDB.open('boceto', 1)
    r.onupgradeneeded = () => {
      r.result.createObjectStore(ENTRIES, { keyPath: 'id' })
      r.result.createObjectStore(DRAWINGS, { keyPath: 'id' })
    }
    r.onsuccess = () => {
      // iOS may close the database while the app is in the background: it is reopened on return.
      r.result.onclose = () => (dbPromise = null)
      ok(r.result)
    }
    r.onerror = () => {
      dbPromise = null
      fail(r.error)
    }
  })
  return dbPromise
}

/** Runs `f` in a transaction and waits until it is written. */
async function transaction<T>(mode: IDBTransactionMode, f: (entries: IDBObjectStore, drawings: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await openDb()
  return new Promise((ok, fail) => {
    const t = db.transaction([ENTRIES, DRAWINGS], mode)
    const r = f(t.objectStore(ENTRIES), t.objectStore(DRAWINGS))
    t.oncomplete = () => ok(unpack(r?.result) as T)
    t.onabort = () => fail(t.error ?? new Error('the browser canceled the operation'))
  })
}

export async function saveDrawing(entry: Entry, drawing: SavedDrawing): Promise<void> {
  const [f, d] = await Promise.all([pack(entry), pack(drawing)])
  await transaction<void>('readwrite', (entries, drawings) => {
    entries.put(f)
    drawings.put(d)
  })
}

export async function saveEntry(entry: Entry): Promise<void> {
  const f = await pack(entry)
  await transaction<void>('readwrite', (entries) => {
    entries.put(f)
  })
}

export const deleteDrawing = (id: string) =>
  transaction<void>('readwrite', (f, d) => {
    f.delete(id)
    d.delete(id)
  })

export const readDrawing = (id: string) => transaction<SavedDrawing | undefined>('readonly', (_, d) => d.get(id))
export const readEntry = (id: string) => transaction<Entry | undefined>('readonly', (f) => f.get(id))

export async function listEntries(): Promise<Entry[]> {
  const entries = await transaction<Entry[]>('readonly', (f) => f.getAll())
  return entries.sort((a, b) => b.modified - a.modified)
}
