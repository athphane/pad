import { isolateHistory } from "@codemirror/commands"
import { type EditorState, StateEffect, StateField, Transaction } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"

/** How much of a long note goes along with a prompt, split around the cursor. */
const CONTEXT = 60_000

/** The prompt sent to the CLI: the request, and the note with the cursor or selection marked. */
export function promptFor(state: EditorState, request: string): string {
  const { from, to } = state.selection.main
  const before = state.sliceDoc(Math.max(0, from - CONTEXT), from)
  const after = state.sliceDoc(to, to + CONTEXT)
  const middle = from === to ? "<cursor/>" : `<selection>${state.sliceDoc(from, to)}</selection>`
  return `${request}\n\n<note>\n${before}${middle}${after}\n</note>\n`
}

type Target = { from: number; to: number } | null
const setTarget = StateEffect.define<Target>()

/** Where the answer goes. It moves along when the user or another device edits around it. */
export const answerTarget = StateField.define<Target>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setTarget)) return e.value
    if (!value || !tr.docChanged) return value
    const from = tr.changes.mapPos(value.from, 1)
    return { from, to: Math.max(from, tr.changes.mapPos(value.to, -1)) }
  },
})

/** Writes an answer into the note as one undo step, replacing the selection with its first words. */
export class AnswerWriter {
  private started = false
  constructor(private view: EditorView) {
    const { from, to } = view.state.selection.main
    view.dispatch({ effects: setTarget.of({ from, to }) })
  }
  write(text: string) {
    const at = this.view.state.field(answerTarget)
    if (!at) return
    const from = this.started ? at.to : at.from
    const insert = this.view.state.toText(text)
    this.view.dispatch({
      changes: { from, to: at.to, insert },
      effects: setTarget.of({ from: from + insert.length, to: from + insert.length }),
      annotations: [
        // CodeMirror joins composed input into one undo step however slowly it arrives.
        Transaction.userEvent.of(this.started ? "input.type.compose" : "input.answer"),
        ...(this.started ? [] : [isolateHistory.of("before")]),
      ],
    })
    this.started = true
  }
  /** Ends the undo step, and leaves the cursor after the answer unless the user moved it. */
  end() {
    this.view.dispatch({ effects: setTarget.of(null), annotations: isolateHistory.of("full") })
  }
}
