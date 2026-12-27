import { expect, test } from "bun:test"
import { GFM, parser as base } from "@lezer/markdown"
import { blockMathSource, cells, fenceSource, math, safeUrl } from "../src/markdown.ts"

const parser = base.configure([GFM, math])
const found = (doc: string, name: string) => {
  const out: string[] = []
  parser.parse(doc).iterate({ enter: n => { if (n.name === name) out.push(doc.slice(n.from, n.to)) } })
  return out
}

test("inline math is found and prices are left alone", () => {
  expect(found("so $e = mc^2$ and $x$.", "InlineMath")).toEqual(["$e = mc^2$", "$x$"])
  expect(found("it costs $5 and then $6 more", "InlineMath")).toEqual([])
  expect(found("`$x$` and \\$y$", "InlineMath")).toEqual([])
})

test("math blocks span lines, end a paragraph and stop where they close", () => {
  expect(found("a\n$$\nx\n\ny\n$$\nb", "BlockMath")).toEqual(["$$\nx\n\ny\n$$"])
  expect(found("$$x^2$$\nb", "BlockMath")).toEqual(["$$x^2$$"])
  expect(blockMathSource("$$\nx\n$$")).toBe("x")
  expect(blockMathSource("$$\nx")).toBeNull()
})

test("an open fence has no source yet", () => {
  expect(fenceSource("```mermaid\ngraph TD\n```")).toBe("graph TD")
  expect(fenceSource("```mermaid\ngraph TD")).toBeNull()
})

test("only web and mail addresses become links", () => {
  expect(safeUrl("https://a.b")).toBe("https://a.b")
  expect(safeUrl("www.a.b")).toBe("https://www.a.b")
  expect(safeUrl("javascript:alert(1)")).toBeNull()
  expect(safeUrl("data:text/html,x", true)).toBeNull()
})

test("table cells keep escaped pipes", () => {
  expect(cells("| a | b \\| c |")).toEqual(["a", "b | c"])
})
