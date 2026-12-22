---
'platejs': patch
---

- Add AX-first `Reader` (`editor['~state']`, `editor.state`), `Command` tokens (`defineCommand`, `override`, `tx.run`), `Facet` (`defineFacet`, `provide`, `facet`), and `Extension` (`defineExtension`, `setExtensions`) primitives alongside built-in overridable command tokens (`InsertText`, `InsertBreak`, `InsertData`, `Delete`, `DeleteSlice`, `ReplaceSlice`, `MoveSelection`, `ToggleMark`, `InitializeSelection`).
- Add flat pure tree helpers (`nodeAt`, `nodeText`, `pathNext`, `rangeEdges`, etc.) and projected `Reader`-taking query functions under `platejs` and `platejs/core`.
- Align `ranges.get` across `read` and `tx`: omitting the argument returns the whole-document (or active root) range, passing explicit `'main'` returns `root: 'main'` on the range and both points, while `ranges.get(null)` and `ranges.get(nodeSelection)` return `null`.
- Route DOM `InsertBreak` through `OverridePlugin` / built-in command overrides so pressing Enter inside a heading splits to a paragraph.
- Clarify text delete and query edge cases: `editor.update.text.delete()` removes a horizontal rule when the caret is inside it and selects it when immediately after it; `deleteBackward({ reverse: false })` deletes forward; word/line/block deletes at formatting boundaries remove the full unit across adjacent leaves consistently with in-leaf deletes; and `read.nodes.*({ at: key })` accepts runtime `NodeKey` values.
- Align `tx` read helpers with `read` query semantics: `tx.text.string([])` joins blocks without newlines and honors an explicit `'main'` root override over a range's root; `tx.nodes.get(at, { type })` filters by type; and `Extension.configure()` preserves non-plain option object identity (`Object.is`) so mutually late-configuring extensions that construct fresh non-plain instances (`URL`, `Map`, `RegExp`, `Date`) on every pass throw a cycle error instead of silently keeping stale instances.
