# Connecting runtime AI agents and WebMCP

Read `node_modules/platejs/dist/docs/ai.md`, `copilot.md`, and `prompt-editor.md` before wiring runtime AI features.

## Pick the right surface

- **In-editor Ask AI and reviewable drafts:** use `platejs/ai` and `platejs/ai/react` (`createAIDraftSession`, `getEditorTools`, `createEditorAgent`) so model edits enter as reviewable suggestions or streaming drafts rather than silent destructive overwrites.
- **Browser agents via WebMCP:** register editor tools onto the page with `registerEditorTools` from `platejs/ai` so browser agents interact with structured document tools instead of brittle DOM scraping.
- **Server-side workflow or sync agents:** use `createSyncServerAgent` when a backend agent needs to read or propose changes against a synced document room.
- **Inline completions and chat inputs:** use `CopilotPlugin` (`platejs/ai/react`) for ghost text and `@plate/prompt-editor` for `@` mention chat inputs.

## Guardrails

- Keep AI SDK and provider credentials in the consuming app's routes or copied kits; `platejs` keeps its package runtime independent of vendor AI SDK lock-in.
- Keep user review and permission boundaries explicit before accepting AI mutations onto persisted documents.
- Verify streaming abort, undo/redo, and accept/reject transitions in a real browser.
