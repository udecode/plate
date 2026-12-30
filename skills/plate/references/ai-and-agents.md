# Connecting runtime AI agents and WebMCP

Docs: `dist/docs/ai.md`, `ai-agents.md`, `copilot.md`, `prompt-editor.md`, `live-block.md`.

## `platejs/ai` subpaths

- **Core (`ai.md`, `ai-agents.md`):** `platejs/ai` (`createEditorAgent`, `getEditorTools`, `parseEditorEdits`, `resolveAIContextRecords`, `registerEditorTools`); for server-side room agents, run a headless `createEditor` on `loopbackTransport(rooms, { grant })` with `AuthoredPlugin` + `SyncPlugin`.
- **React & WebMCP (`ai.md`, `copilot.md`):** `platejs/ai/react` (`AIPlugin`, `CopilotPlugin`, `useWebMCP`).
- **Blocks, canvas, policy:** `platejs/ai/starter`, `platejs/ai/artifacts`, `platejs/ai/blocks` (`@plate/ai-block`, `@plate/page-ai-menu`), `platejs/labs/ai/canvas`, `platejs/labs/ai/policy`, `platejs/ai/research`.
- **Prompt, memory, workspace:** `platejs/ai/prompt`, `platejs/labs/prompt-editor` (`@plate/prompt-editor`), `platejs/ai/memory` (`@plate/agent-memory`), `platejs/ai/workspace` (`@plate/workspace-ai-drawer`), `platejs/ai/automations` (`@plate/agent-automations`).
- **MCP Apps & media:** `platejs/labs/mcp-apps`, `platejs/labs/explainer` (`@plate/live-block`), `platejs/labs/format-blocks`, `platejs/labs/doc-audio`, `platejs/labs/meeting-docs`.

## Streaming drafts and WebMCP

- **Reviewable drafts:** `AuthoredPlugin` (`agent.executeSync('editor_edit', ...)` or `authoredPropose(editor, (tx) => rewriteContent(tx, nodes))`) or `createBranch(editor)` + `agent.commitBranch(...)`.
- **Zero-pollution streaming:** `CopilotPlugin` or `openSpeculativeLane` + `speculativeLanes` (`platejs/core`) skip history/CRDT oplogs until `promote()`.
- **WebMCP:** `useWebMCP` (`platejs/ai/react`) or `registerEditorTools` (`platejs/ai`), confined to `'suggest'`.

## Anti-traps

- Build schemas server-side (`getEditorTools(agent)` + `parseEditorEdits`); confine context with `EditorLens` (`defineLens`/`composeLenses`).
- Keep AI provider SDKs/keys in app routes; verify streaming abort, undo/redo, and accept/reject in a real browser.
