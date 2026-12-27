import { describe, expect, test } from "bun:test"
import * as fc from "fast-check"
import { merge } from "../src/merge.ts"
import { NoteSync, type PushResult, type Remote, type Server, type Store } from "../src/sync.ts"

/** The same rules as `Notes.Disk` in src/notes.blood. */
class FakeServer {
  note: Remote | null = null
  pushes = new Map<string, number>()
  push(id: string, base: number, push: string, text: string): PushResult {
    const seen = this.pushes.get(push)
    if (seen) return { ok: true, version: seen }
    if (this.note?.text === text) return { ok: true, version: this.note.version }
    if (this.note && this.note.version !== base) return { ok: false, note: { ...this.note } }
    this.note = { id, version: base + 1, text }
    this.pushes.set(push, base + 1)
    return { ok: true, version: base + 1 }
  }
}

type Fault = "none" | "request lost" | "answer lost"

class Link implements Server {
  faults: Fault[] = []
  constructor(readonly server: FakeServer) {}
  private pass<T>(work: () => T): Promise<T> {
    const fault = this.faults.shift() ?? "none"
    if (fault === "request lost") return Promise.reject(new TypeError("offline"))
    const answer = work()
    return fault === "answer lost" ? Promise.reject(new TypeError("offline")) : Promise.resolve(answer)
  }
  pull() {
    return this.pass(() => (this.server.note ? { ...this.server.note } : null))
  }
  push(id: string, base: number, push: string, text: string) {
    return this.pass(() => this.server.push(id, base, push, text))
  }
}

const memory = (): Store => {
  const m = new Map<string, string>()
  return { get: k => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: k => void m.delete(k), keys: () => [...m.keys()] }
}

const device = (server: FakeServer) => {
  const link = new Link(server)
  const store = memory()
  return { link, store, note: new NoteSync("n0000000", link, store) }
}

describe("merge", () => {
  test("keeps edits in different places", () => {
    expect(merge("one\ntwo\nthree", "ONE\ntwo\nthree", "one\ntwo\nthree\nfour")).toBe("ONE\ntwo\nthree\nfour")
  })
  test("keeps both when two devices type in the same place", () => {
    const out = merge("- milk\n", "- milk\n- eggs\n", "- milk\n- tea\n")
    expect(out).toContain("eggs")
    expect(out).toContain("tea")
  })
  test("applies the same edit from two devices once", () => {
    expect(merge("a b", "a big b", "a big b")).toBe("a big b")
  })
  test("a one-sided change is taken as it is", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        expect(merge(a, a, b)).toBe(b)
        expect(merge(a, b, a)).toBe(b)
      }),
    )
  })
})

describe("NoteSync", () => {
  test("a push whose answer was lost is not applied twice, even after more typing", async () => {
    const server = new FakeServer()
    const a = device(server)
    a.note.edit("abc")
    // A new note goes straight to its push, with no fetch before it.
    a.link.faults = ["answer lost"]
    await a.note.sync()
    expect(server.note?.text).toBe("abc")
    expect(a.note.state).toBe("offline")
    a.note.edit("abcdef")
    await a.note.sync()
    expect(server.note?.text).toBe("abcdef")
    expect(a.note.text).toBe("abcdef")
  })

  test("typing during a sync is pushed too", async () => {
    const server = new FakeServer()
    const a = device(server)
    a.note.edit("one")
    const running = a.note.sync()
    a.note.edit("one two")
    await running
    expect(server.note?.text).toBe("one two")
    expect(a.note.dirty).toBe(false)
  })

  test("unsynced text survives a reload", async () => {
    const server = new FakeServer()
    const a = device(server)
    a.note.edit("draft")
    a.link.faults = ["request lost"]
    await a.note.sync()
    expect(NoteSync.unsynced(a.store)).toEqual(["n0000000"])
    const reloaded = new NoteSync("n0000000", new Link(server), a.store)
    expect(reloaded.text).toBe("draft")
    await reloaded.sync()
    expect(server.note?.text).toBe("draft")
    expect(NoteSync.unsynced(a.store)).toEqual([])
  })

  test("devices with bad connections end up the same and lose no typed word", async () => {
    const step = fc.record({
      who: fc.nat(2),
      at: fc.double({ min: 0, max: 1, noNaN: true }),
      faults: fc.array(fc.constantFrom<Fault>("none", "request lost", "answer lost"), { maxLength: 4 }),
      sync: fc.boolean(),
      reload: fc.boolean(),
    })
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 25 }), async steps => {
        const server = new FakeServer()
        const devices = [device(server), device(server), device(server)]
        const typed: string[] = []
        for (const [i, s] of steps.entries()) {
          const d = devices[s.who]!
          if (s.reload) d.note = new NoteSync("n0000000", d.link, d.store)
          // Insert whole lines only, so that every word typed must still be there at the end.
          const lines = d.note.text === "" ? [] : d.note.text.split("\n")
          const word = `w${i}x`
          typed.push(word)
          lines.splice(Math.floor(s.at * (lines.length + 1)), 0, word)
          d.note.edit(lines.join("\n"))
          d.link.faults = [...s.faults]
          if (s.sync) await d.note.sync()
        }
        for (let round = 0; round < 2; round++) {
          for (const d of devices) {
            d.link.faults = []
            await d.note.sync()
          }
        }
        for (const d of devices) expect(d.note.text).toBe(server.note!.text)
        for (const word of typed) expect(server.note!.text.split(word).length).toBe(2)
      }),
      { numRuns: 400 },
    )
  })
})
