import { ensureSyntaxTree, syntaxTree } from "@codemirror/language"
import { type EditorState, type Extension, type Range, StateEffect, StateField } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view"
import type { SyntaxNodeRef } from "@lezer/common"
import { blockMathSource, cells, fenceSource, safeUrl } from "./markdown.ts"
import { cachedDiagram, onThemeChange, renderDiagram, renderMath } from "./render.ts"

const touches = (state: EditorState, from: number, to: number) =>
  state.selection.ranges.some(r => r.from <= to && r.to >= from)

// Inline widgets

class MathWidget extends WidgetType {
  constructor(readonly tex: string) { super() }
  override eq(o: MathWidget) { return o.tex === this.tex }
  toDOM() {
    const el = document.createElement("span")
    el.innerHTML = renderMath(this.tex, false)
    return el
  }
  override ignoreEvent() { return false }
}

class CheckWidget extends WidgetType {
  constructor(readonly on: boolean) { super() }
  override eq(o: CheckWidget) { return o.on === this.on }
  toDOM(view: EditorView) {
    const el = document.createElement("input")
    el.type = "checkbox"
    el.checked = this.on
    el.className = "md-check"
    el.setAttribute("aria-label", "Done")
    el.onmousedown = e => e.preventDefault()
    el.onclick = e => {
      e.preventDefault()
      const at = view.posAtDOM(el)
      view.dispatch({ changes: { from: at + 1, to: at + 2, insert: this.on ? " " : "x" }, userEvent: "input" })
    }
    return el
  }
  override ignoreEvent() { return true }
}

class BulletWidget extends WidgetType {
  override eq() { return true }
  toDOM() {
    const el = document.createElement("span")
    el.className = "md-bullet"
    el.textContent = "•"
    return el
  }
  override ignoreEvent() { return false }
}

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) { super() }
  override eq(o: ImageWidget) { return o.src === this.src && o.alt === this.alt }
  toDOM(view: EditorView) {
    const el = document.createElement("img")
    el.src = this.src
    el.alt = this.alt
    el.className = "md-image"
    el.onload = () => view.requestMeasure()
    return el
  }
  override ignoreEvent() { return false }
}

const hide = Decoration.replace({})
const styled = {
  StrongEmphasis: Decoration.mark({ class: "md-strong" }),
  Emphasis: Decoration.mark({ class: "md-em" }),
  Strikethrough: Decoration.mark({ class: "md-strike" }),
  InlineCode: Decoration.mark({ class: "md-code" }),
} as Record<string, Decoration>
const mark = Decoration.mark({ class: "md-mark" })

function inline(view: EditorView): DecorationSet {
  const { state } = view
  const out: Range<Decoration>[] = []
  const text = (n: { from: number; to: number }) => state.sliceDoc(n.from, n.to)

  /** Marks are hidden unless the cursor is in what they mark. */
  const marks = (n: SyntaxNodeRef, names: string[], active: boolean) => {
    for (const name of names)
      for (const m of n.node.getChildren(name)) if (m.to > m.from) out.push((active ? mark : hide).range(m.from, m.to))
  }
  const eachLine = (from: number, to: number, cls: string) => {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos)
      out.push(Decoration.line({ class: cls }).range(line.from))
      pos = line.to + 1
    }
  }

  for (const visible of view.visibleRanges)
    syntaxTree(state).iterate({
      from: visible.from,
      to: visible.to,
      enter(n) {
        const active = touches(state, n.from, n.to)
        const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name)
        if (heading) {
          eachLine(n.from, n.to, `md-h md-h${heading[1]}`)
          const line = state.doc.lineAt(n.from)
          const onLine = touches(state, line.from, state.doc.lineAt(n.to).to)
          for (const m of n.node.getChildren("HeaderMark")) {
            // Take the space after the hashes along, so the heading lines up with the text.
            const to = m.from === n.from && text({ from: m.to, to: m.to + 1 }) === " " ? m.to + 1 : m.to
            out.push((onLine ? mark : hide).range(m.from, to))
          }
          return
        }
        if (styled[n.name]) {
          out.push(styled[n.name]!.range(n.from, n.to))
          marks(n, ["EmphasisMark", "StrikethroughMark", "CodeMark"], active)
          return
        }
        switch (n.name) {
          case "InlineMath":
            if (active) out.push(mark.range(n.from, n.to))
            else out.push(Decoration.replace({ widget: new MathWidget(text(n).slice(1, -1)) }).range(n.from, n.to))
            return false
          case "Link": {
            const url = n.node.getChild("URL")
            const href = url && safeUrl(text(url))
            const ends = n.node.getChildren("LinkMark")
            if (!href || ends.length < 2) return
            const label = { from: ends[0]!.to, to: ends[1]!.from }
            if (label.to <= label.from) return
            out.push(Decoration.mark({ class: "md-link", attributes: active ? {} : { "data-href": href } }).range(label.from, label.to))
            out.push((active ? mark : hide).range(n.from, label.from))
            out.push((active ? mark : hide).range(label.to, n.to))
            return
          }
          case "Image": {
            const url = n.node.getChild("URL")
            const src = url && safeUrl(text(url), true)
            const ends = n.node.getChildren("LinkMark")
            if (!src || active || ends.length < 2) return
            const alt = state.sliceDoc(ends[0]!.to, ends[1]!.from)
            out.push(Decoration.replace({ widget: new ImageWidget(src, alt) }).range(n.from, n.to))
            return false
          }
          case "URL": {
            const parent = n.node.parent?.name
            if (parent === "Link" || parent === "Image" || parent === "LinkReference") return
            const href = safeUrl(text(n))
            if (href) out.push(Decoration.mark({ class: "md-link", attributes: active ? {} : { "data-href": href } }).range(n.from, n.to))
            return
          }
          case "TaskMarker": {
            const on = /x/i.test(text(n))
            if (!active) out.push(Decoration.replace({ widget: new CheckWidget(on) }).range(n.from, n.to))
            if (on) {
              const line = state.doc.lineAt(n.from)
              if (line.to > n.to + 1) out.push(Decoration.mark({ class: "md-done" }).range(n.to + 1, line.to))
            }
            return
          }
          case "ListItem":
            out.push(Decoration.line({ class: "md-item" }).range(state.doc.lineAt(n.from).from))
            return
          case "ListMark": {
            if (!/^[-*+]$/.test(text(n))) { out.push(mark.range(n.from, n.to)); return }
            if (active) { out.push(mark.range(n.from, n.to)); return }
            const task = n.node.nextSibling?.name === "Task"
            // A checkbox stands in for the bullet.
            if (task) out.push(hide.range(n.from, Math.min(n.to + 1, state.doc.lineAt(n.from).to)))
            else out.push(Decoration.replace({ widget: new BulletWidget() }).range(n.from, n.to))
            return
          }
          case "Blockquote":
            eachLine(n.from, n.to, "md-quote")
            return
          case "QuoteMark": {
            const line = state.doc.lineAt(n.from)
            const to = text({ from: n.to, to: n.to + 1 }) === " " ? n.to + 1 : n.to
            out.push((touches(state, line.from, line.to) ? mark : hide).range(n.from, to))
            return
          }
          case "HorizontalRule":
            if (!active) {
              out.push(Decoration.line({ class: "md-rule" }).range(state.doc.lineAt(n.from).from))
              out.push(hide.range(n.from, n.to))
            }
            return
          case "FencedCode":
            eachLine(n.from, n.to, "md-fence")
            return
          case "CodeMark":
          case "CodeInfo":
          case "LinkReference":
            out.push(mark.range(n.from, n.to))
            return
          case "Escape":
            if (!active) out.push(hide.range(n.from, n.from + 1))
            return
          case "BlockMath":
            eachLine(n.from, n.to, "md-fence")
            return false
          case "Table":
            eachLine(n.from, n.to, "md-table-source")
            return
        }
      },
    })
  return Decoration.set(out, true)
}

const inlinePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) { this.decorations = inline(view) }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state))
        this.decorations = inline(u.view)
    }
  },
  { decorations: p => p.decorations },
)

// Blocks: formulas, diagrams and tables. These come from a state field, since they change line layout.

type Kind = "math" | "mermaid" | "table"

class BlockWidget extends WidgetType {
  constructor(readonly kind: Kind, readonly source: string, readonly theme: number, readonly preview: boolean) { super() }
  override eq(o: BlockWidget) {
    return o.kind === this.kind && o.source === this.source && o.theme === this.theme && o.preview === this.preview
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div")
    el.className = `md-block md-${this.kind}${this.preview ? " md-live" : ""}`
    if (this.kind === "math") el.innerHTML = renderMath(this.source, true)
    else if (this.kind === "table") el.append(table(this.source))
    else this.draw(el, view)
    if (!this.preview)
      el.onmousedown = e => {
        e.preventDefault()
        view.dispatch({ selection: { anchor: view.posAtDOM(el) } })
        view.focus()
      }
    return el
  }
  private draw(el: HTMLElement, view: EditorView) {
    const ready = cachedDiagram(this.source)
    if (ready) { el.innerHTML = ready; return }
    el.textContent = "Drawing…"
    renderDiagram(this.source).then(
      svg => { el.innerHTML = svg; view.requestMeasure() },
      (e: unknown) => {
        el.classList.add("md-error")
        el.textContent = String(e instanceof Error ? e.message : e).split("\n").slice(0, 4).join("\n")
        view.requestMeasure()
      },
    )
  }
  override ignoreEvent() { return true }
}

/** Table cells show plain text, with inline formulas drawn. */
function table(source: string): HTMLElement {
  const [head = "", align = "", ...rows] = source.split("\n")
  const sides = cells(align).map(a => (/^:.*:$/.test(a) ? "center" : a.endsWith(":") ? "right" : "left"))
  const el = document.createElement("table")
  const add = (row: string, tag: "th" | "td") => {
    const tr = el.insertRow()
    cells(row).forEach((text, i) => {
      const cell = document.createElement(tag)
      cell.style.textAlign = sides[i] ?? "left"
      for (const [j, part] of text.split(/\$([^$]+)\$/).entries()) {
        const span = document.createElement("span")
        if (j % 2) span.innerHTML = renderMath(part, false)
        else span.textContent = part.replace(/(\*\*|__|`|~~)(.+?)\1/g, "$2")
        cell.append(span)
      }
      tr.append(cell)
    })
  }
  add(head, "th")
  for (const r of rows) add(r, "td")
  return el
}

const redraw = StateEffect.define<null>()
type Blocks = { decorations: DecorationSet; hidden: { from: number; to: number }[]; theme: number }

function blocks(state: EditorState, theme: number): Blocks {
  const out: Range<Decoration>[] = []
  const hidden: Blocks["hidden"] = []
  const tree = ensureSyntaxTree(state, state.doc.length, 60) ?? syntaxTree(state)
  tree.iterate({
    enter(n) {
      let kind: Kind
      let source: string | null
      if (n.name === "BlockMath") [kind, source] = ["math", blockMathSource(state.sliceDoc(n.from, n.to))]
      else if (n.name === "Table") [kind, source] = ["table", state.sliceDoc(n.from, n.to)]
      else if (n.name === "FencedCode") {
        const info = n.node.getChild("CodeInfo")
        if (!info || state.sliceDoc(info.from, info.to).trim() !== "mermaid") return false
        ;[kind, source] = ["mermaid", fenceSource(state.sliceDoc(n.from, n.to))]
      } else return
      if (!source?.trim()) return false
      const from = state.doc.lineAt(n.from).from
      const to = state.doc.lineAt(n.to).to
      if (!touches(state, from, to)) {
        out.push(Decoration.replace({ widget: new BlockWidget(kind, source, theme, false), block: true }).range(from, to))
        hidden.push({ from, to })
      } else if (kind !== "table") {
        out.push(Decoration.widget({ widget: new BlockWidget(kind, source, theme, true), block: true, side: 1 }).range(to))
      }
      return false
    },
  })
  return { decorations: Decoration.set(out, true), hidden, theme }
}

const blockField = StateField.define<Blocks>({
  create: s => blocks(s, 0),
  update(value, tr) {
    const themed = tr.effects.some(e => e.is(redraw))
    const parsed = syntaxTree(tr.startState) !== syntaxTree(tr.state)
    if (!tr.docChanged && !tr.selection && !themed && !parsed) return value
    return blocks(tr.state, value.theme + (themed ? 1 : 0))
  },
  provide: f => EditorView.decorations.from(f, v => v.decorations),
})

/** Up and down step into a drawn block instead of over it. */
function stepInto(view: EditorView, forward: boolean): boolean {
  const range = view.state.selection.main
  if (!range.empty) return false
  const { doc } = view.state
  const line = doc.lineAt(range.head)
  const next = line.number + (forward ? 1 : -1)
  if (next < 1 || next > doc.lines) return false
  const at = doc.line(next)
  const block = view.state.field(blockField).hidden.find(b => b.from <= at.from && b.to >= at.to)
  if (!block) return false
  // On a wrapped line the cursor may still have a row to go before it leaves the line.
  const moved = view.moveVertically(range, forward).head
  if (moved !== range.head && moved >= line.from && moved <= line.to) return false
  view.dispatch({ selection: { anchor: forward ? block.from : doc.lineAt(block.to).from }, scrollIntoView: true })
  return true
}

const links = EditorView.domEventHandlers({
  mousedown(e) {
    const href = (e.target as HTMLElement).closest?.<HTMLElement>("[data-href]")?.dataset.href
    if (!href || e.button !== 0) return false
    e.preventDefault()
    window.open(href, "_blank", "noopener,noreferrer")
    return true
  },
})

const themes = ViewPlugin.define(view => {
  onThemeChange(() => view.dispatch({ effects: redraw.of(null) }))
  return {}
})

export const livePreview: Extension = [
  blockField,
  inlinePreview,
  links,
  themes,
  keymap.of([
    { key: "ArrowDown", run: v => stepInto(v, true) },
    { key: "ArrowUp", run: v => stepInto(v, false) },
  ]),
]
