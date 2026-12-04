# Connecting runtime AI agents and WebMCP

Read `node_modules/platejs/dist/docs/ai.md`, `copilot.md`, `prompt-editor.md`, and `live-block.md` before wiring runtime AI features.

## Pick the right surface

- **In-editor Ask AI and reviewable drafts:** use `platejs/ai` and `platejs/ai/react` (`AIPlugin`, `getEditorTools`, `createEditorAgent`) so model edits enter as reviewable suggestions or streaming drafts rather than silent destructive overwrites. When `comments: true`, agents use `editor_list_comments` (filtered by `status`, `blockId`, `changeId`, `authorId`, `kind`, `threadId`) and unified `editor_comment` (`action: 'create' | 'reply' | 'edit' | 'delete' | 'resolve' | 'reopen'`, own-message-only `edit`/`delete`, and own-thread `resolve`/`reopen` under `'suggest'` / WebMCP); `editor_read` includes `openComments` counts.
- **Browser agents via WebMCP:** register editor tools onto the page with `registerEditorTools` (`platejs/ai`) or `useWebMCP` (`platejs/ai/react`) so browser agents interact with structured document tools confined to `'suggest'` instead of brittle DOM scraping.
- **Server-side workflow or sync agents:** use `createSyncServerAgent` when a backend agent needs to read or propose changes against a synced document room, forward `onTrace` events to `@plate/agent-trace-drawer` for live inspection, and pass an `EditorVisibilityFilter` (per-block predicate or document-scoped `{ forDocument }` compiler) to keep restricted sections out of model context. Build agent tool definitions and instructions server-side in `/api/ai/command` via `getEditorTools(agent)` rather than trusting client-supplied tool schemas or system prompts.
- **Inline completions, speculative lanes, prompt inputs, interactive blocks, and command bars:** use `CopilotPlugin` (`platejs/ai/react`) for ghost text (backed by `SpeculativeLane` so streaming updates never pollute undo history or CRDT oplogs), or call `openSpeculativeLane`, `getSpeculativeLane`, `getSpeculativeLanes`, `subscribeSpeculativeLanes`, `createSpeculativeDecorationSource`, and `speculativePromotion` (`platejs`) plus `useSpeculativeLanes` and `useSpeculativeLane` (`platejs/react`) directly for custom anchored ghost text, live voice dictation (`stablePrefix` + `hypothesisTail`), and streaming AI previews that commit atomically on `promote()`. Use `@plate/prompt-editor` with `sources` and parameterized `commands` for multi-source `@` context chips, `@plate/live-block` (`LiveBlockKit`) for CSP-safe generative UI blocks with collaborative or local state, and `@plate/command-bar` for a `Cmd+K` command palette.
- **Meeting notes and spoken diff workspaces:** install `@plate/meeting-notes-workspace` (`MeetingNotesWorkspace`, plus zero-JS RSC `@plate/meeting-notes-workspace-static` and `@plate/meeting-docs-engine`) to keep human bold anchors intact while routing meeting enhancements into actor-authored `AuthoredPlugin` tracked diffs with durable inline `[MM:SS]` `meetingCitation` speaker citations and push-to-talk spoken diff commands.

## Guardrails

- Keep AI SDK and provider credentials in the consuming app's routes or copied kits; `platejs` keeps its package runtime independent of vendor AI SDK lock-in.
- Keep user review and permission boundaries explicit before accepting AI mutations onto persisted documents.
- Verify streaming abort, undo/redo, and accept/reject transitions in a real browser.
