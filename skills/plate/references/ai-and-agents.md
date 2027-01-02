# Connecting runtime AI agents and WebMCP

Docs: `dist/docs/ai.md`, `ai-agents.md`, `copilot.md`, `prompt-editor.md`, `live-block.md`.

## `platejs/ai` subpaths

- **Core (`ai.md`, `ai-agents.md`):** `platejs/ai` (`createEditorAI`, `suggestOnly`, `registerEditorTools`, `createBaseLiveBlockPlugin`, `createLiveBlockAgentAdapter`, `serializeAIEditContext`, `resolveAIVisibleView`); for server-side room agents, run an ephemeral headless `createEditor` on `loopbackTransport(server, { grant })` with `AuthoredPlugin` + `SyncPlugin` + `createEditorAI`, wait for `syncWhenSynced`, check `syncStatus(peer).kept`, and call `peer.destroy()`.
- **React & WebMCP (`ai.md`, `copilot.md`):** `platejs/ai/react` (`AIPlugin`, `aiOpen`, `aiClose`, `aiStart`, `aiSet`, `aiFinish`, `aiAccept`, `aiReject`, `CopilotPlugin`, `useInlineAI`, `useEditorAI`, `useAICaret`, `useWebMCP`).
- **Blocks, canvas, policy:** `platejs/ai` (`@plate/ai-block`, `@plate/live-block`), `platejs/agent/starter`, `platejs/agent/artifacts`, `platejs/agent/canvas`, `platejs/agent/policy` (`@plate/page-ai-menu`), `platejs/agent/research`.
- **Prompt, memory, workspace:** `platejs/agent/prompt`, `platejs/labs/prompt-editor` (`@plate/prompt-editor`), `platejs/agent/memory` (`@plate/agent-memory`), `platejs/agent/runs` (`@plate/workspace-ai-drawer`, `@plate/agent-automations`, `AIToolActivity`), `platejs/agent/react` (`useWorkspaceAiSession`).
- **MCP Apps & media:** `platejs/labs/mcp-apps`, `platejs/labs/explainer` (`@plate/live-block`), `platejs/labs/format-blocks`, `platejs/labs/doc-audio`, `platejs/labs/meeting-docs`.

## Streaming drafts and WebMCP

- **Reviewable drafts:** `createEditorAI(editor, options).draft(target)` or `AIPlugin` (`aiStart`, `aiSet`, `aiFinish`, `aiAccept`, `aiReject`) with `AuthoredPlugin` (`delivery: 'suggest'`), or direct `ai.edit(edits, { delivery: 'suggest' })`.
- **Zero-pollution streaming:** `CopilotPlugin` or `openSpeculativeLane` + `speculativeLanes` (`platejs`) skip history/CRDT oplogs until `promote()`.
- **WebMCP:** `useWebMCP` (`platejs/ai/react`) or `registerEditorTools` (`platejs/ai`), confined to `'suggest'` via `suggestOnly`.

## Anti-traps

- Build model tool schemas from `createEditorAI(schemaEditor, options).tools` (`{ name, description, effect, input }`); confine context with `AIVisibilityLens` (`defineLens`/`composeLenses`) and default-deny `allowMediaUrl`.
- Keep AI provider SDKs/keys in app routes; verify streaming abort, undo/redo, and accept/reject in a real browser.
