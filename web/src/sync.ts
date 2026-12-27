import { merge } from "./merge.ts"

export type Remote = { id: string; version: number; text: string; deleted?: boolean }
export type PushResult = { ok: true; version: number } | { ok: false; note: Remote }

export interface Server {
  /** `null` when the server has no such note. */
  pull(id: string): Promise<Remote | null>
  push(id: string, base: number, push: string, text: string): Promise<PushResult>
}

export interface Store {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
  keys(): string[]
}

/** A push whose answer has not arrived. It is retried exactly as it was sent. */
type Pending = { id: string; base: number; text: string }
type Saved = { version: number; base: string; text: string; pending: Pending | null }

export type SyncState = "saved" | "saving" | "offline"

const PREFIX = "pad:note:"
export const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 16)

/**
 * One note's sync, in the order git would do it: fetch, merge, then push.
 *
 * `base` is the last text the server and this device agreed on. The server only accepts a push
 * against its current version, so when it has moved on we merge here and push again.
 */
export class NoteSync {
  version = 0
  base = ""
  text = ""
  private pending: Pending | null = null
  private running: Promise<void> | null = null
  private again = false
  state: SyncState = "saved"
  /** Called when a merge changed the text, with the text before and after. */
  onMerge: (before: string, after: string) => void = () => {}
  onState: (state: SyncState) => void = () => {}

  constructor(
    readonly id: string,
    private server: Server,
    private store: Store,
  ) {
    const raw = store.get(PREFIX + id)
    if (!raw) return
    const saved = JSON.parse(raw) as Saved
    this.version = saved.version
    this.base = saved.base
    this.text = saved.text
    this.pending = saved.pending
  }

  static unsynced(store: Store): string[] {
    return store
      .keys()
      .filter(k => k.startsWith(PREFIX))
      .filter(k => {
        const s = JSON.parse(store.get(k)!) as Saved
        return s.pending !== null || s.text !== s.base
      })
      .map(k => k.slice(PREFIX.length))
  }

  static forget(store: Store, id: string) {
    store.remove(PREFIX + id)
  }

  get dirty() {
    return this.pending !== null || this.text !== this.base
  }

  /** Records what the user typed. Call `sync` afterwards. */
  edit(text: string) {
    if (text === this.text) return
    this.text = text
    this.save()
    this.setState("saving")
  }

  /** Fetches, merges and pushes until both sides agree. Overlapping calls share one run. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = this.run().finally(() => {
      this.running = null
    })
    return this.running
  }

  private async run() {
    try {
      do {
        this.again = false
        // An unanswered push goes first: until it settles we do not know what the server holds.
        if (this.pending) await this.settle(this.pending)
        // A note that has never been pushed has nothing to fetch. If the id is taken, the push says so.
        const fresh = this.version === 0 && this.text !== ""
        const remote = fresh ? null : await this.server.pull(this.id)
        if (remote && remote.version !== this.version) this.accept(remote.version, remote.text)
        while (this.text !== this.base) {
          this.pending = { id: newId(), base: this.version, text: this.text }
          this.save()
          await this.settle(this.pending)
        }
      } while (this.again)
      this.setState("saved")
    } catch (e) {
      this.setState("offline")
      if (!(e instanceof TypeError)) throw e
    }
  }

  private async settle(pending: Pending) {
    const r = await this.server.push(this.id, pending.base, pending.id, pending.text)
    this.pending = null
    if (r.ok) {
      this.version = r.version
      this.base = pending.text
      this.save()
    } else {
      this.accept(r.note.version, r.note.text)
    }
  }

  private accept(version: number, theirs: string) {
    const before = this.text
    this.text = merge(this.base, before, theirs)
    this.base = theirs
    this.version = version
    this.save()
    if (this.text !== before) this.onMerge(before, this.text)
  }

  private save() {
    const value: Saved = { version: this.version, base: this.base, text: this.text, pending: this.pending }
    this.store.set(PREFIX + this.id, JSON.stringify(value))
  }

  private setState(state: SyncState) {
    if (state === this.state) return
    this.state = state
    this.onState(state)
  }
}
