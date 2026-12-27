# pad

A one-user Markdown scratchpad that syncs between devices. It opens on a blank page, draws Markdown, LaTeX and Mermaid as you type, works offline, and can write for you through the `claude` or `codex` on your computer.

- `bin/pad`: the desktop app
- `bin/pad-server`: what it syncs with
- a web client that the server can also hand out, for phones

The app and the server are written in [Blood](https://blood-lang.org).

![A note with a checklist, a table, a formula and a diagram, and the list of notes on the right](docs/light.png)

![The same window in dark colours, with Python and Rust code](docs/dark.png)

| Ask Claude or Codex to rewrite what is selected | Find a note |
|---|---|
| ![The Ask panel over a selected note](docs/ask.png) | ![The finder, listing notes with their groups](docs/find.png) |

## Run it

Start the server. It prints a link.

```sh
bin/pad-server
```

Give the app that link once. It remembers it.

```sh
bin/pad --connect 'http://localhost:4747/#…'
```

All notes are listed on the right, newest first, with how long ago each was changed. Click the group name at the top left, or right-click a note in the list, to put it in a group. Groups fold, and hovering over a group's heading shows New and Edit. A group exists as long as a note is in it. A window narrower than 650 pixels has no room for that, and lists them under Notes instead.

A thin line marks 80 characters once the window is wide enough. It is exact in code; letters of ordinary text are narrower, so about 90 fit. `bin/pad --limit 100` moves it, `--limit 0` hides it, and the app remembers either.

The sun or moon at the top right switches between light and dark. The app remembers a choice that differs from the desktop's; switch back and it follows the desktop again. `bin/pad --theme dark` sets the colours for one run.

Without a server the app keeps notes on this device, and sends them once it is connected. `--help` lists the options of both.

## Build it

You need Blood 0.0.25 and Clang 16+.

```sh
export PATH="$HOME/.blood/bin:$PATH"
mkdir -p bin && blood build pad.main -o bin/pad-server
```

On Linux the app also needs [wgpu-native](https://github.com/gfx-rs/wgpu-native/releases) v29.0.1.1 unpacked in `~/.local/wgpu-native`, and a compiler wrapper beside it. The wrapper has to be in that folder's own `bin`, or Blood refuses the header.

```sh
mkdir -p ~/.local/wgpu-native/bin
cat > ~/.local/wgpu-native/bin/clang <<'EOF'
#!/bin/sh
prefix="$HOME/.local/wgpu-native"
exec clang -DUI_LINUX_HAS_WGPU=1 -I"$prefix/include" -L"$prefix/lib" -Wl,-rpath,"$prefix/lib" "$@"
EOF
chmod +x ~/.local/wgpu-native/bin/clang
(cd app && BLOOD_CC=~/.local/wgpu-native/bin/clang blood build desk.main -o ../bin/pad)
```

The app looks for its maths and Dhivehi fonts in `app/fonts`, or beside the program. Copy `pad-math.ttf` and `faruma.ttf` from there along if you move `bin/pad` elsewhere.

The web client is optional and needs Bun: `cd web && bun install && bun run build`. The server serves `web/dist` if it is there when it starts.

On Windows it needs LLVM, and the Visual Studio Build Tools with the C++ workload. `blood build desk.main -o pad.exe` in `app` is then enough.

GitHub Actions builds the app for Linux and Windows, and the server for Linux and as a Docker image, on every push. A tag such as `v0.1.0` also makes a release of them.

## Docker

The image has the server and the web client. `docker compose up -d` uses the published one; add `--build` to make it from this folder.

```sh
docker compose up -d
docker compose logs pad   # prints the link
```

To use [Ask](#ask) on phones too, put an API key in a file called `.env` next to `compose.yaml`, and run `docker compose up -d` again.

```sh
ANTHROPIC_API_KEY=sk-ant-…
OPENAI_API_KEY=sk-…
```

The notes are in the `notes` volume, at `/data`. The port is open to the host only, so the next section applies as it does without Docker.

## Other devices

The server listens on this machine only. With Tailscale, this puts it on your tailnet over HTTPS:

```sh
tailscale serve --bg 4747
```

Then the link is `https://<machine>.<tailnet>.ts.net/#<token>`, for the app and for a browser. HTTPS is also what lets a phone install the web client and open it offline. Don't put it on the open internet: Blood is pre-alpha.

## Keys

| Key | Does |
|---|---|
| Ctrl/Cmd+K | Find a note |
| Ctrl+G | Put the note in a group (app) |
| Ctrl/Cmd+J | Ask for text at the cursor, or a rewrite of the selection |
| Ctrl+N in the app, Alt+N everywhere | New blank page |
| Ctrl/Cmd+B, Ctrl/Cmd+I | Bold, italic |
| Ctrl+Shift+L | Light or dark (app) |
| Tab, Shift+Tab | Indent, outdent |
| Esc | Close a panel, or stop writing |

## Agents

```sh
claude mcp add --transport http pad http://localhost:4747/mcp \
  --header "Authorization: Bearer $(cat ~/.local/share/pad/token)"
```

Tools: `list_notes`, `read_note`, `search_notes`, `create_note`, `append_to_note`, `edit_note`, `move_note`. Edits show up live in open editors.

## Ask

The app runs the `claude -p` or `codex exec` of the computer it is on, with the login you already have there. It works without a server. API keys are removed from their environment, so usage counts against your plan. Claude runs with no tools. Codex has no such switch: it runs in a read-only sandbox, so a hostile note could get it to read files on your computer. On Windows only an `.exe` can be run, so Codex or Claude from npm is not found.

A browser cannot run either, so the web client asks the server, which calls the API of Anthropic or OpenAI. That needs `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the server's environment and is billed to that key. Without one the web client has no Ask button. The models are `claude-opus-5-6` and `gpt-6.3-astra`; `ANTHROPIC_MODEL` and `OPENAI_MODEL` change them. If Claude's safety check declines a prompt, Anthropic has another of its models answer.

## How sync works

Each note has a version. A device fetches first, merges what changed into its own text, then pushes against the version it fetched. If the note moved on meanwhile, the server refuses the push and the device merges again. When two devices edit the same words, both edits stay. A note's group travels with it; when two devices move the same note, the last one to sync wins. A push whose answer got lost is recognised by its id and not applied twice.

## Files

The app keeps its copy of the notes and its settings in `~/.local/share/pad-app`, or `%LOCALAPPDATA%\pad-app` on Windows (`--data` moves it).

On the server, `~/.local/share/pad` holds everything (`--data` or `XDG_DATA_HOME` moves it):

- `notes/<id>.json`: the notes
- `history/<id>/<version>.md`: older text, kept at most every 5 minutes and before most of a note is deleted
- `token`: delete it and restart to sign every device out

Deleting a note only hides it. Its file stays.

## Limits of the app

- The web client keeps a note's group but neither shows nor changes it.
- The Windows build is new and hardly tried. It has no console, so `--help` and errors at the start show nothing, and emoji there have one colour.
- No input method (Chinese, Japanese and so on) under Wayland, and no screen reader. Blood's toolkit has neither on Linux yet.
- Emoji are pictures from the system's Noto Color Emoji font (`noto-fonts-emoji` on Arch). Without it, or for an emoji newer than it, a box shows. Text fields such as the finder's still show boxes, because Blood's toolkit draws those in one colour.
- Right-to-left text reads in the right order, but the caret can sit a little off inside mixed lines. Text fields show one script at a time properly: English next to Dhivehi comes out backwards there. The web client starts every line from the left.
- Dhivehi is set in Faruma, which has one weight, so bold Dhivehi looks like the rest in the app.
- Mermaid diagrams other than those Blood's `mermaid` package knows show an error and their source.
- Code is coloured by the language on its fence (```` ```php ````). A fence with no language, or one the app doesn't know, stays plain.

## Fonts

**Faruma** 2.0 sets the Dhivehi. It was made by Ibrahim Yasir with calligraphy by Musthafa Mohamed and help from Ahmed Asif, for the President's Office of the Maldives, © 2002. It is used widely in the Maldives and offered for download by [fonts.mv](https://fonts.mv/fonts/faruma) and the [Thaana Font Gallery](https://thaanafontgallery.com/font/faruma/), which lists it as free for personal and commercial use.

The font itself comes with no licence. It says "All rights reserved", and that its English letters are Times New Roman, a trademark of Monotype. pad includes it so that Dhivehi reads as people expect, and claims no rights to it. If you hold the rights and want it removed, open an issue. If you pass pad on, check that these terms suit you.

**pad-math** sets the formulas. It is made from STIX Two Math, under the [SIL Open Font License](app/fonts/OFL.txt).

## Work on it

```sh
blood test && blood check && blood lint
(cd app && export BLOOD_CC=~/.local/wgpu-native/bin/clang && blood test && blood check && blood lint)
(cd web && bun test && bunx tsc --noEmit)
```

Server:

- `src/notes.blood`: storage and versions
- `src/web.blood`: HTTP, sign-in, live events
- `src/tools.blood`: MCP
- `src/ai.blood`: asking the APIs, for the web client

App:

- `app/src/sync.blood`, `merge.blood`: sync, without any input or output
- `app/src/net.blood`: the threads that talk to the server
- `app/src/ai.blood`: running `claude` and `codex`
- `app/src/markdown.blood`, `layout.blood`, `blocks.blood`: from text to things to draw
- `app/src/emoji.blood`: finds emoji and reads their pictures from the font
- `app/src/code.blood`: colours for code
- `app/src/doc.blood`, `editor.blood`: editing
- `app/src/app.blood`, `draw.blood`, `main.blood`: the window
- `app/fonts/make.py`: how the maths font was made
- `app/fonts/faruma.ttf`, `web/fonts/faruma.woff2`: [Faruma](#fonts)

Web client:

- `web/src/sync.ts`, `merge.ts`: sync
- `web/src/preview.ts`: drawing Markdown in the editor
