# Connecting runtime AI agents and WebMCP

Read `node_modules/platejs/dist/docs/ai.md`, `ai-agents.md`, `copilot.md`, `prompt-editor.md`, and `live-block.md` first.

## Granular `platejs/ai` subpath router

| Need | Subpaths & key APIs | Docs |
| --- | --- | --- |
| **Core agent tools** | `platejs/ai` (`createEditorAgent`, `getEditorTools`, `parseEditorEdits`, `resolveAIContextRecords`, `createSyncServerAgent`, `registerEditorTools`) | `ai.md`, `ai-agents.md` |
| **React AI & WebMCP** | `platejs/ai/react` (`AIPlugin`, `CopilotPlugin`, `useWebMCP`) | `ai.md`, `copilot.md` |
| **Starter & artifacts** | `platejs/ai/starter`, `platejs/ai/artifacts` | `ai-agents.md` |
| **AI blocks** | `platejs/ai/blocks` (`@plate/ai-block`, `@plate/page-ai-menu`) | `ai.md` |
| **Canvas, policy, research** | `platejs/ai/canvas`, `platejs/ai/policy`, `platejs/ai/research` | `board.md`, `ai-agents.md`, `deep-research.md` |
| **Prompt & memory** | `platejs/ai/prompt`, `platejs/prompt-editor` (`@plate/prompt-editor`), `platejs/ai/memory` (`@plate/agent-memory`) | `prompt-editor.md`, `agent-memory.md` |
| **Workspace AI & tasks** | `platejs/ai/workspace` (`@plate/workspace-ai-drawer`), `platejs/ai/automations` (`@plate/agent-automations`) | `ai-agents.md`, `agent-automations.md` |
| **MCP Apps & media** | `platejs/mcp-apps`, `platejs/explainer` (`@plate/live-block`), `platejs/format-blocks`, `platejs/doc-audio`, `platejs/meeting-docs` | `agents/mcp.md`, `live-block.md`, `format-blocks.md` |

## Streaming drafts and WebMCP

- **Reviewable drafts:** apply edits as `AuthoredPlugin` proposals (`agent.executeSync('editor_edit', ...)`) or stage via `createBranch(confinedView)` + `agent.commitBranch(...)`.
- **Zero-pollution streaming:** use `CopilotPlugin` or `openSpeculativeLane` (`platejs`) + `useSpeculativeLanes` (`platejs/react`) so previews stay out of history and CRDT oplogs until `promote()`.
- **WebMCP:** expose structured tools via `useWebMCP` (`platejs/ai/react`) or `registerEditorTools` (`platejs/ai`), confined to `'suggest'`.

## Anti-traps

- **Build schemas server-side:** generate tools via `getEditorTools(agent)` and validate with `parseEditorEdits`; never trust client schemas or prompts.
- **Confine context with lenses:** pass an `EditorLens` (`defineLens` / `composeLenses`) so private blocks never enter model context.
- **Keep AI SDKs in app routes:** `platejs` stays vendor-neutral; store provider SDKs and keys in app code.
- **Verify in a real browser:** test streaming abort, undo/redo, and accept/reject transitions.
