/** Builds the client into `dist/`: hashed files, the page that loads them, and gzip copies. */
import { cp, mkdir, readdir, rm } from "node:fs/promises"
import { basename, join } from "node:path"

const root = import.meta.dir
const dist = join(root, "dist")
await rm(dist, { recursive: true, force: true })
await mkdir(dist)

// Fonts stay separate files, so a note without formulas never loads them.
const katex = join(root, "node_modules/katex")
const { version } = await Bun.file(join(katex, "package.json")).json()
const fontName = (file: string) => `/c-${version}-${file}`
for (const file of await readdir(join(katex, "dist/fonts")))
  if (file.endsWith(".woff2")) await cp(join(katex, "dist/fonts", file), join(dist, fontName(file)))

// The Dhivehi font. Its name carries a hash, because the server lets browsers keep these files for good.
const faruma = await Bun.file(join(root, "fonts/faruma.woff2")).bytes()
const farumaName = `/c-faruma-${Bun.hash(faruma).toString(36)}.woff2`
await Bun.write(join(dist, farumaName), faruma)

const result = await Bun.build({
  external: ["/c-*"],
  entrypoints: [join(root, "src/main.ts"), join(root, "src/style.css")],
  outdir: dist,
  target: "browser",
  splitting: true,
  minify: true,
  naming: { entry: "c-[name]-[hash].[ext]", chunk: "c-[hash].[ext]", asset: "c-[name]-[hash].[ext]" },
  plugins: [
    {
      name: "font-files",
      setup(b) {
        b.onLoad({ filter: /katex\.min\.css$/ }, async ({ path }) => ({
          contents: (await Bun.file(path).text())
            .replace(/,\s*url\([^)]+\.(?:woff|ttf)\)\s*format\("[a-z]+"\)/g, "")
            .replace(/url\(fonts\/([^)]+)\)/g, (_, file: string) => `url(${fontName(file)})`),
          loader: "css",
        }))
        b.onLoad({ filter: /src\/style\.css$/ }, async ({ path }) => ({
          contents: (await Bun.file(path).text()).replace("/c-faruma.woff2", farumaName),
          loader: "css",
        }))
      },
    },
  ],
})
if (!result.success) throw new AggregateError(result.logs, "build failed")

const entry = (name: string) => {
  const found = result.outputs.find(o => o.kind === "entry-point" && basename(o.path).startsWith(`c-${name}-`))
  if (!found) throw new Error(`no output for ${name}`)
  return basename(found.path)
}
const [js, css] = [entry("main"), result.outputs.map(o => basename(o.path)).find(p => p.startsWith("c-style-") && p.endsWith(".css"))]
if (!css) throw new Error("no stylesheet")

const page = (await Bun.file(join(root, "src/index.html")).text()).replace("%CSS%", css).replace("%JS%", js)
await Bun.write(join(dist, "index.html"), page)
await cp(join(root, "public"), dist, { recursive: true })
// The page, the code it always needs and the main math font. The rest is cached when first used.
const main = await Bun.file(join(dist, js)).text()
const needed = [...new Set([js, css, ...[...main.matchAll(/from"\.\/(c-[a-z0-9]+\.js)"/g)].map(m => m[1]!)])]
const shell = JSON.stringify(["/", "/icon.svg", "/app.webmanifest", ...needed.map(n => `/${n}`)])
const sw = (await Bun.file(join(root, "src/sw.js")).text()).replace("%SHELL%", shell)
await Bun.write(join(dist, "sw.js"), sw.replace("%VERSION%", Bun.hash(sw + page).toString(36)))

for (const name of await readdir(dist))
  if (/\.(js|css|html|svg|webmanifest)$/.test(name))
    await Bun.write(join(dist, `${name}.gz`), Bun.gzipSync(await Bun.file(join(dist, name)).bytes(), { level: 9 }))

const size = (n: string) => `${Math.round(Bun.file(join(dist, `${n}.gz`)).size / 1024)} KB`
console.log(`built: ${needed.map(n => `${n} ${size(n)}`).join(", ")} gzipped`)
