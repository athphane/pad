import katex from "katex"

/** Rendered LaTeX, or the error in its place. KaTeX escapes its input and `trust` stays off. */
export function renderMath(tex: string, display: boolean): string {
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, output: "html", strict: "ignore" })
}

const dark = matchMedia("(prefers-color-scheme: dark)")
const done = new Map<string, string>()
let loading: Promise<typeof import("mermaid").default> | null = null
let queue: Promise<unknown> = Promise.resolve()
let count = 0

const key = (source: string) => `${dark.matches}\n${source}`
export const cachedDiagram = (source: string) => done.get(key(source))
export const onThemeChange = (f: () => void) => dark.addEventListener("change", f)

/** Draws one diagram at a time, because Mermaid keeps global state. */
export function renderDiagram(source: string): Promise<string> {
  const k = key(source)
  const isDark = dark.matches
  const run = queue.then(async () => {
    const ready = done.get(k)
    if (ready) return ready
    loading ??= import("mermaid").then(m => m.default)
    const mermaid = await loading
    const css = getComputedStyle(document.documentElement)
    const [ground, raised, ink, quiet] = ["--ground", "--raised", "--ink", "--quiet"].map(v => css.getPropertyValue(v).trim())
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: "base",
      themeVariables: {
        darkMode: isDark,
        background: ground,
        mainBkg: raised,
        primaryColor: raised,
        secondaryColor: raised,
        tertiaryColor: ground,
        primaryTextColor: ink,
        textColor: ink,
        primaryBorderColor: quiet,
        nodeBorder: quiet,
        lineColor: quiet,
        edgeLabelBackground: ground,
      },
      fontFamily: getComputedStyle(document.body).fontFamily,
    })
    const { svg } = await mermaid.render(`diagram-${count++}`, source)
    done.set(k, svg)
    return svg
  })
  queue = run.catch(() => {})
  return run
}
