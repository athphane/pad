import type { InlineContext, MarkdownConfig } from "@lezer/markdown"

const INLINE = /^\$(?![\s$])((?:\\.|[^$\\\n])*?[^\s\\$]|\\.)\$(?!\d)/
const DOLLAR = 36

/** `$x$` inline and `$$ ... $$` as a block. A price like $5 or "$5 and $6" stays text. */
export const math: MarkdownConfig = {
  defineNodes: ["InlineMath", { name: "BlockMath", block: true }],
  parseInline: [
    {
      name: "InlineMath",
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== DOLLAR) return -1
        const m = INLINE.exec(cx.slice(pos, cx.end))
        return m ? cx.addElement(cx.elt("InlineMath", pos, pos + m[0].length)) : -1
      },
      after: "Escape",
    },
  ],
  parseBlock: [
    {
      name: "BlockMath",
      parse(cx, line) {
        const text = line.text.slice(line.pos)
        if (!text.startsWith("$$")) return false
        const from = cx.lineStart + line.pos
        const closed = (s: string) => s.trimEnd().endsWith("$$")
        if (text.trimEnd().length > 4 && closed(text)) {
          cx.addElement(cx.elt("BlockMath", from, cx.lineStart + line.text.trimEnd().length))
          cx.nextLine()
          return true
        }
        if (text.trim() !== "$$" && text.slice(2).includes("$$")) return false
        while (cx.nextLine()) {
          if (!closed(line.text)) continue
          cx.addElement(cx.elt("BlockMath", from, cx.lineStart + line.text.trimEnd().length))
          cx.nextLine()
          return true
        }
        cx.addElement(cx.elt("BlockMath", from, cx.prevLineEnd()))
        return true
      },
      endLeaf: (_cx, line) => line.text.slice(line.pos).startsWith("$$"),
      before: "FencedCode",
    },
  ],
}

/** The LaTeX inside a finished `$$` block, or `null` while it is still open. */
export function blockMathSource(raw: string): string | null {
  const s = raw.trim()
  return s.length > 4 && s.startsWith("$$") && s.endsWith("$$") ? s.slice(2, -2).trim() : null
}

/** The body of a finished fenced block, or `null` while it is still open. */
export function fenceSource(raw: string): string | null {
  const lines = raw.split("\n")
  const mark = /^\s*(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1]
  if (!mark || lines.length < 2 || !lines.at(-1)!.trim().startsWith(mark)) return null
  return lines.slice(1, -1).join("\n")
}

/** Addresses a note may link to or load. Everything else stays plain text. */
export function safeUrl(url: string, image = false): string | null {
  const u = url.trim().replace(/^<|>$/g, "")
  if (/^https?:\/\//i.test(u)) return u
  if (image) return /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(u) ? u : null
  if (/^mailto:/i.test(u)) return u
  return /^www\./i.test(u) ? `https://${u}` : null
}

/** Splits a table row on the pipes that are not escaped. */
export function cells(row: string): string[] {
  const inner = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "")
  return inner.split(/(?<!\\)\|/).map(c => c.trim().replaceAll("\\|", "|"))
}
