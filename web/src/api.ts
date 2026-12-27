import type { PushResult, Remote, Server } from "./sync.ts"

export type Head = { id: string; version: number; title: string; updated_ms: number }
/** An API the server has a key for. */
export type Engine = "claude" | "openai"

/** The session is missing or over. `main.ts` asks for the token when it sees this. */
export class SignedOut extends Error {}

/** A server error worth showing. Being offline stays a `TypeError`, as `fetch` throws it. */
export class Refused extends Error {}

async function call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const r = await fetch(path, {
    method,
    headers: { "X-Pad": "1", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  if (r.status === 401) throw new SignedOut("Sign in first.")
  // A proxy in front of a stopped server answers for it. Treat that as being offline.
  if (r.status === 502 || r.status === 504) throw new TypeError("The server is not running.")
  return r
}

async function refuse(r: Response): Promise<never> {
  const body = (await r.json().catch(() => null)) as { error?: { message?: string }; message?: string } | null
  throw new Refused(body?.error?.message ?? body?.message ?? `The server answered ${r.status}.`)
}

const clean = (n: Remote): Remote => ({ ...n, text: n.text.replace(/\r\n?/g, "\n") })

export const server: Server = {
  async pull(id) {
    const r = await call("GET", `/api/notes/${id}`)
    if (r.status === 404) return null
    return r.ok ? clean(await r.json()) : refuse(r)
  },
  async push(id, base, push, text): Promise<PushResult> {
    const r = await call("PUT", `/api/notes/${id}`, { base, push, text })
    if (r.status === 409) return { ok: false, note: clean(await r.json()) }
    return r.ok ? { ok: true, version: (await r.json()).version } : refuse(r)
  },
}

export async function list(): Promise<Head[]> {
  const r = await call("GET", "/api/notes")
  return r.ok ? r.json() : refuse(r)
}

export async function remove(id: string) {
  const r = await call("DELETE", `/api/notes/${id}`)
  if (!r.ok && r.status !== 404) await refuse(r)
}

export async function restore(id: string) {
  const r = await call("POST", `/api/notes/${id}/restore`)
  if (!r.ok) await refuse(r)
}

export async function login(token: string) {
  const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) })
  if (!r.ok) await refuse(r)
}

/** The engines that can be asked. None if the server has no API key, or is too old to say. */
export async function engines(): Promise<Engine[]> {
  const r = await call("GET", "/api/engines")
  return r.ok ? r.json() : []
}

/** Runs a prompt and passes on the text as it is written. */
export async function ask(engine: Engine, prompt: string, onText: (text: string) => void, signal: AbortSignal) {
  const r = await call("POST", "/api/ask", { engine, prompt }, signal)
  if (!r.ok || !r.body) return refuse(r)
  let rest = ""
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  // The server leaves it to the reader to hang up.
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new Refused("The answer stopped early.")
      const frames = (rest + value).split("\n\n")
      rest = frames.pop()!
      for (const frame of frames) {
        const field = (name: string) =>
          frame.split("\n").filter(l => l.startsWith(`${name}:`)).map(l => l.slice(name.length + 1).replace(/^ /, "")).join("\n")
        const data = field("data")
        if (!data) continue
        const { text } = JSON.parse(data) as { text: string }
        const event = field("event")
        if (event === "text") onText(text)
        if (event === "error") throw new Refused(text)
        if (event === "done") return
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}
