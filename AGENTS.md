# Working on Pad

Pad is a single-user Markdown scratchpad. The desktop app works without a
server. Both clients support offline edits and sync whole notes when connected.
See [README.md](README.md) for setup, shortcuts, known limitations and packaging.

## Where to make changes

| Area | Start here |
| --- | --- |
| Server (Blood, namespace `pad`) | `src/main.blood` handles startup. `src/web.blood` handles authentication, HTTP routes, live events and static files. `src/notes.blood` owns storage, versions and history. `src/tools.blood` implements MCP tools. |
| Desktop (Blood, namespace `desk`) | In `app/src/`, start with `app.blood` for window state, `doc.blood` for text, selections and undo, and `editor.blood` for caret placement and hit testing. Follow Markdown through `markdown.blood`, `blocks.blood`, `layout.blood` and `draw.blood`. |
| Web (Bun, TypeScript, CodeMirror) | In `web/src/`, start with `main.ts` for the editor, `api.ts` for server calls and `preview.ts` for inline Markdown. `web/build.ts` bundles assets and fills the placeholders in `web/src/sw.js`. |
| Ask | `app/src/ai.blood` launches local Claude or Codex with API keys removed from the environment. The browser uses `web/src/ask.ts` and the server's `src/ai.blood`. Keep provider keys on the server. |

The root and `app/` are separate Blood packages so the server can build without
GPU dependencies. Each has its own `package.blood` and `package.lock`. Keep
dependency capabilities and FFI grants scoped to the package that needs them.

## Sync and persistence

- The server accepts writes against a base version. On conflict it returns the
  current note. Clients merge against their last agreed text and retry. Preserve
  both insertions when devices edit the same words.
- Keep desktop sync decisions in `app/src/sync.blood` and `app/src/merge.blood`.
  Network I/O lives in `app/src/net.blood` and local persistence in
  `app/src/store.blood`. Check the corresponding logic in `web/src/sync.ts`
  and `web/src/merge.ts` when changing the protocol.
- Persist a pending push before sending it. If the reply is lost, retry the
  same ID, base version and payload, even if the user has kept typing. The
  server remembers recent push IDs to avoid applying an edit twice.
- An omitted group leaves membership unchanged. An empty string removes it.
  The web client omits the group, so editing in a browser must preserve a
  group set on desktop. Deleting a note hides it and retains its file.
- Keep older saved notes, settings and pending pushes readable when adding
  fields. The web service worker caches the app shell. Keep note data and
  `/api/` responses out of that cache.

## Build and verify

Run the relevant blocks from the repository root. The manifests pin Blood
0.0.25. Linux needs Clang 16+ and the desktop requires the wgpu-native
v29.0.1.1 wrapper described in [Build it](README.md#build-it). CI uses Bun
1.4.5. See [the build workflow](.github/workflows/build.yml) for platform setup.

```sh
export PATH="$HOME/.blood/bin:$PATH"
mkdir -p bin

# Server
blood pkg fetch
blood test && blood check && blood lint
blood build pad.main -o bin/pad-server

# Linux desktop
(
  cd app || exit 1
  export BLOOD_CC="$HOME/.local/wgpu-native/bin/clang"
  blood pkg fetch
  blood test && blood check && blood lint
  blood build desk.main -o ../bin/pad
)

# Web
(cd web && bun install --frozen-lockfile && bun test && bun run typecheck && bun run build)
```

- Add Blood regression tests beside the implementation in `*_tests.blood`
  and Bun tests in `web/test/*.test.ts`. For sync changes, exercise both
  clients and the server. Keep the fake server in `web/test/sync.test.ts`
  consistent with `src/notes.blood`. Cover lost requests and lost replies.
- Desktop text positions are UTF-8 byte offsets. For editing or layout changes,
  check emoji and mixed Dhivehi/English text. See `app/src/script_tests.blood`
  for deterministic layout tests using `Ruler.Even`.
- Build the web client before starting `bin/pad-server` so it finds `web/dist/`.
  Edit source files and leave generated `bin/` and `web/dist/` out of commits.
- For manual tests, give each process a separate temporary directory with
  `--data`. Keep the server on loopback (default port 4747). The printed
  connection link contains the sign-in token. Redact it from logs and reports.
