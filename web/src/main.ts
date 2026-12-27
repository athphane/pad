import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown"
import { indentUnit } from "@codemirror/language"
import { search, searchKeymap } from "@codemirror/search"
import { Annotation, EditorState, Transaction } from "@codemirror/state"
import { drawSelection, EditorView, keymap, placeholder } from "@codemirror/view"
import * as api from "./api.ts"
import { answerTarget, AnswerWriter, promptFor } from "./ask.ts"
import { math } from "./markdown.ts"
import { diff } from "./merge.ts"
import { livePreview } from "./preview.ts"
import { newId, NoteSync, type Store } from "./sync.ts"

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const PUSH_DELAY_MS = 400
const fromSync = Annotation.define<boolean>()

const store: Store = {
  get: k => localStorage.getItem(k),
  set(k, v) {
    try {
      localStorage.setItem(k, v)
    } catch {
      // Full: drop the copies of notes the server already has, then try once more.
      const unsynced = new Set(NoteSync.unsynced(store))
      for (const id of store.keys().filter(x => x.startsWith("pad:note:")).map(x => x.slice(9)))
        if (!unsynced.has(id) && `pad:note:${id}` !== k) NoteSync.forget(store, id)
      localStorage.setItem(k, v)
    }
  },
  remove: k => localStorage.removeItem(k),
  keys: () => Object.keys(localStorage),
}

let note: NoteSync
let heads: api.Head[] = []
let timer = 0
let connected = true

// Status line

let notice = ""
let noticeTimer = 0
function showStatus() {
  const offline = !connected || note?.state === "offline"
  $("status").textContent = notice || (offline ? "Offline. Changes are kept on this device." : "")
}
function tell(text: string, action?: { label: string; run: () => void }) {
  notice = text
  clearTimeout(noticeTimer)
  showStatus()
  if (action) {
    const b = document.createElement("button")
    b.textContent = action.label
    b.onclick = () => { notice = ""; showStatus(); action.run() }
    $("status").append(" ", b)
  }
  noticeTimer = window.setTimeout(() => { notice = ""; showStatus() }, 8000)
}

function failed(e: unknown) {
  if (e instanceof DOMException && e.name === "AbortError") return
  if (e instanceof api.SignedOut) return askForToken()
  if (e instanceof TypeError) { connected = false; return showStatus() }
  tell(e instanceof Error ? e.message : String(e))
}

// Editor

const view = new EditorView({ parent: $("editor") })

const stateFor = (doc: string) =>
  EditorState.create({
    doc,
    extensions: [
      keymap.of([
        { key: "Mod-k", run: () => (openNotes(), true) },
        { key: "Mod-j", run: () => (openAsk(), true) },
        { key: "Alt-n", run: () => (openNote(null), true) },
        { key: "Escape", run: () => (answering ? (answering.abort(), true) : false) },
      ]),
      history(),
      drawSelection(),
      search({ top: true }),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ "aria-label": "Note", spellcheck: "true", autocapitalize: "sentences" }),
      placeholder("Write something"),
      indentUnit.of("  "),
      markdown({ base: markdownLanguage, extensions: math, addKeymap: false }),
      livePreview,
      answerTarget,
      keymap.of([...markdownKeymap, ...searchKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap]),
      EditorView.updateListener.of(u => {
        if (!u.docChanged) return
        showRecent()
        if (u.transactions.every(t => t.annotation(fromSync))) return
        note.edit(u.state.doc.toString())
        const path = `/n/${note.id}`
        // A blank page gets an address once there is something in it.
        if (location.pathname !== path) history_.replaceState(null, "", path)
        clearTimeout(timer)
        timer = window.setTimeout(sync, PUSH_DELAY_MS)
      }),
    ],
  })
const history_ = window.history

async function sync() {
  const current = note
  if (location.pathname === "/" && !current.dirty) return
  try {
    await current.sync()
    if (current === note) connected = note.state !== "offline"
  } catch (e) {
    failed(e)
  }
  if (current === note) showStatus()
}

/** Opens a note, or a blank page for `null`. */
function openNote(id: string | null, push = true) {
  answering?.abort()
  clearTimeout(timer)
  if (note?.dirty) void sync()
  note = new NoteSync(id ?? newId(), api.server, store)
  const mine = note
  note.onState = showStatus
  note.onMerge = (before, after) => {
    if (mine !== note) return
    view.dispatch({ changes: diff(before, after), annotations: [fromSync.of(true), Transaction.addToHistory.of(false)] })
  }
  view.setState(stateFor(note.text))
  const path = id ? `/n/${id}` : "/"
  if (push && location.pathname !== path) history_.pushState(null, "", path)
  document.title = "pad"
  showRecent()
  showStatus()
  view.focus()
  if (id) void sync()
}

// Notes list

const ago = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" })
function when(ms: number): string {
  const minutes = Math.round((ms - Date.now()) / 60_000)
  if (minutes > -1) return "now"
  if (minutes > -60) return ago.format(minutes, "minute")
  if (minutes > -60 * 24) return ago.format(Math.round(minutes / 60), "hour")
  if (minutes > -60 * 24 * 14) return ago.format(Math.round(minutes / 60 / 24), "day")
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
}

function noteRow(h: api.Head): HTMLElement {
  const row = document.createElement("li")
  const open = document.createElement("a")
  open.href = `/n/${h.id}`
  const title = document.createElement("span")
  title.textContent = h.title
  const time = document.createElement("time")
  time.textContent = when(h.updated_ms)
  open.append(title, time)
  open.onclick = e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    $<HTMLDialogElement>("notes").close()
    openNote(h.id)
  }
  row.append(open)
  return row
}

async function refresh() {
  try {
    heads = await api.list()
    connected = true
  } catch (e) {
    failed(e)
  }
  showRecent()
  showStatus()
  if ($<HTMLDialogElement>("notes").open) drawNotes()
}

/** A blank page lists the last few notes, so another device's note is one tap away. */
function showRecent() {
  const blank = view.state.doc.length === 0
  const others = heads.filter(h => h.id !== note.id).slice(0, 5)
  $("recent").hidden = !blank || others.length === 0
  if (blank) $("recent-list").replaceChildren(...others.map(noteRow))
}

function drawNotes() {
  const query = $<HTMLInputElement>("notes-filter").value.trim().toLowerCase()
  const found = heads.filter(h => h.title.toLowerCase().includes(query))
  $("notes-empty").hidden = found.length > 0
  $("notes-empty").textContent = query ? "No note has that in its title." : "Notes you write show up here."
  $("notes-list").replaceChildren(
    ...found.map(h => {
      const row = noteRow(h)
      if (h.id === note.id) row.firstElementChild!.setAttribute("aria-current", "page")
      const del = document.createElement("button")
      del.textContent = "Delete"
      del.setAttribute("aria-label", `Delete ${h.title}`)
      del.onclick = () => void removeNote(h)
      row.append(del)
      return row
    }),
  )
}

async function removeNote(h: api.Head) {
  try {
    await api.remove(h.id)
    if (h.id === note.id) openNote(null)
    NoteSync.forget(store, h.id)
    $<HTMLDialogElement>("notes").close()
    tell(`Deleted “${h.title}”.`, { label: "Undo", run: () => void api.restore(h.id).then(() => openNote(h.id), failed) })
  } catch (e) {
    failed(e)
  }
}

function openNotes() {
  const d = $<HTMLDialogElement>("notes")
  if (d.open) return d.close()
  $<HTMLInputElement>("notes-filter").value = ""
  drawNotes()
  d.showModal()
  void refresh()
}

// Asking for text

let answering: AbortController | null = null

/** Offers to ask only if the server has an API key, and only what it has one for. */
async function loadEngines() {
  const names = { claude: "Claude", openai: "OpenAI" }
  const engines = await api.engines()
  const last = localStorage.getItem("pad:engine")
  const select = $<HTMLSelectElement>("ask-engine")
  select.replaceChildren(...engines.map(e => new Option(names[e], e, false, e === last)))
  select.hidden = engines.length < 2
  $("open-ask").hidden = engines.length === 0
}

function openAsk() {
  if ($("open-ask").hidden) return
  const d = $<HTMLDialogElement>("ask")
  if (d.open) return d.close()
  const { empty } = view.state.selection.main
  $("ask-label").textContent = empty ? "What should be written at the cursor?" : "What should happen to the selected text?"
  d.show()
  $("ask-text").focus()
}

async function runAsk() {
  const request = $<HTMLTextAreaElement>("ask-text").value.trim()
  if (!request || answering) return
  const engine = $<HTMLSelectElement>("ask-engine").value as api.Engine
  localStorage.setItem("pad:engine", engine)
  const mine = (answering = new AbortController())
  const writer = new AnswerWriter(view)
  $<HTMLDialogElement>("ask").close()
  $("working").hidden = false
  try {
    await api.ask(engine, promptFor(view.state, request), t => mine === answering && writer.write(t), mine.signal)
    $<HTMLTextAreaElement>("ask-text").value = ""
  } catch (e) {
    failed(e)
  } finally {
    $("working").hidden = true
    if (mine === answering) answering = null
    writer.end()
  }
}

// Signing in

function askForToken() {
  const d = $<HTMLDialogElement>("login")
  if (!d.open) d.showModal()
}

async function signIn(token: string) {
  try {
    await api.login(token.trim())
    $<HTMLDialogElement>("login").close()
    $("login-error").textContent = ""
    listen()
    await Promise.all([refresh(), sync()])
  } catch (e) {
    askForToken()
    $("login-error").textContent = e instanceof TypeError ? "The server cannot be reached." : (e as Error).message
  }
}

// Changes made elsewhere

let events: EventSource | null = null
let refreshTimer = 0
function listen() {
  events?.close()
  events = new EventSource("/api/events")
  events.onopen = () => {
    connected = true
    showStatus()
    void catchUp()
  }
  events.onmessage = m => {
    const { id, version } = JSON.parse(m.data) as { id: string; version: number }
    if (id === note.id && version !== note.version) void sync()
    clearTimeout(refreshTimer)
    refreshTimer = window.setTimeout(refresh, 300)
  }
  events.onerror = () => {
    connected = false
    showStatus()
    // The browser retries a dropped connection itself, but not a refused one.
    if (events?.readyState === EventSource.CLOSED) window.setTimeout(listen, 5000)
  }
}

/** Fetches first, then sends whatever this device wrote while it was away. */
async function catchUp() {
  await refresh()
  await loadEngines().catch(failed)
  await sync()
  for (const id of NoteSync.unsynced(store)) {
    if (id === note.id) continue
    try {
      await new NoteSync(id, api.server, store).sync()
    } catch (e) {
      failed(e)
    }
  }
}

// Wiring

$("open-notes").onclick = openNotes
$("open-ask").onclick = openAsk
$("open-new").onclick = () => openNote(null)
$("stop").onclick = () => answering?.abort()
$("notes-filter").oninput = drawNotes
$("notes-filter").onkeydown = e => {
  if (e.key === "Enter") $("notes-list").querySelector("a")?.click()
  if (e.key === "ArrowDown") { e.preventDefault(); $("notes-list").querySelector("a")?.focus() }
}
$("notes-list").onkeydown = e => {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
  e.preventDefault()
  const all = [...$("notes-list").querySelectorAll("a")]
  const next = all.indexOf(document.activeElement as HTMLAnchorElement) + (e.key === "ArrowDown" ? 1 : -1)
  ;(all[next] ?? (next < 0 ? $("notes-filter") : null))?.focus()
}
for (const id of ["notes", "ask"])
  $<HTMLDialogElement>(id).addEventListener("close", () => view.focus())
$("notes").onclick = e => { if (e.target === e.currentTarget) $<HTMLDialogElement>("notes").close() }
$("ask-form").onsubmit = e => { e.preventDefault(); void runAsk() }
$("ask-cancel").onclick = () => $<HTMLDialogElement>("ask").close()
$("ask-text").onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void runAsk() }
  if (e.key === "Escape") $<HTMLDialogElement>("ask").close()
}
$("login").oncancel = e => e.preventDefault()
$("login-form").onsubmit = e => { e.preventDefault(); void signIn($<HTMLInputElement>("login-token").value) }
window.addEventListener("keydown", e => {
  if (e.defaultPrevented || !(e.metaKey || e.ctrlKey)) return
  if (e.key === "k") { e.preventDefault(); openNotes() }
  if (e.key === "j") { e.preventDefault(); openAsk() }
})
window.addEventListener("popstate", () => openNote(noteInUrl(), false))
window.addEventListener("online", () => void catchUp())
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void catchUp()
  // Leaving: send what is typed instead of waiting for the pause.
  else if (note.dirty) void sync()
})

const noteInUrl = () => /^\/n\/([a-z0-9-]{8,40})$/.exec(location.pathname)?.[1] ?? null

const token = /^#([0-9a-f]{48})$/.exec(location.hash)?.[1]
if (token) history_.replaceState(null, "", location.pathname)
openNote(noteInUrl(), false)
if (token) void signIn(token)
else listen()
if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js")
