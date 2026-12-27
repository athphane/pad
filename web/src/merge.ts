import { presentableDiff } from "@codemirror/merge"
import { ChangeSet, Text } from "@codemirror/state"

/** The edits that turn `from` into `to`, aligned to whole words so that merges stay readable. */
export function diff(from: string, to: string): ChangeSet {
  const parts = presentableDiff(from, to, { scanLimit: 1000, timeout: 200 }).map(c => ({
    from: c.fromA,
    to: c.toA,
    insert: to.slice(c.fromB, c.toB),
  }))
  return ChangeSet.of(parts, from.length, "\n")
}

export const textOf = (s: string) => Text.of(s.split("\n"))

/** `changes` without the ones `other` also makes, so the same edit on two devices lands once. */
function without(changes: ChangeSet, other: ChangeSet): ChangeSet {
  const seen = new Set<string>()
  const key = (from: number, to: number, insert: Text) => `${from}:${to}:${insert.toString()}`
  other.iterChanges((from, to, _a, _b, insert) => seen.add(key(from, to, insert)), true)
  const kept: { from: number; to: number; insert: Text }[] = []
  changes.iterChanges((from, to, _a, _b, insert) => {
    if (!seen.has(key(from, to, insert))) kept.push({ from, to, insert })
  }, true)
  return ChangeSet.of(kept, changes.length)
}

/**
 * The changes to apply to `mine` so that it also contains what happened between `base` and
 * `theirs`. Text that either side typed is always kept. Text either side deleted is deleted.
 */
export function incoming(base: string, mine: string, theirs: string): ChangeSet {
  const local = diff(base, mine)
  return without(diff(base, theirs), local).map(local)
}

export function merge(base: string, mine: string, theirs: string): string {
  if (mine === base) return theirs
  if (theirs === base || theirs === mine) return mine
  return incoming(base, mine, theirs).apply(textOf(mine)).toString()
}
