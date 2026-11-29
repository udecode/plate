---
'platejs': patch
---

Replace `AIChatPlugin`, `useAIChat`, `AIChatRequestContext`, and `findQuotedSpan` with a zero-AI-SDK `platejs/ai` core (`getEditorTools`, `createEditorAgent`, `registerEditorTools`, `createAIDraftSession`, `AIPlugin`, `useEditorAgent`, `useWebMCP`) and remove `ai`, `@ai-sdk/react`, and `fastest-levenshtein` peer dependencies from `platejs`.

- Add framework-agnostic document tools (`editor_read` with `outline` and visibility-filtered `includeSelection`, `editor_find`, `editor_suggest_edit` with `mode` and atomic multi-block/table-cell `edits`, `editor_list_suggestions`, `editor_withdraw_suggestion`, opt-in `editor_list_comments` with bounded plain-text `messages` and `changeId`, opt-in `editor_comment` targeting a `blockId`, `changeId`, or unresolved `threadId` reply, and opt-in `editor_debug_inspect`) backed by `writePolicy: 'propose-only'`, required recursive visibility filtering, default-deny remote media guards, and revision checks.
- Add `registerEditorTools` and `useWebMCP` to expose multiplexed WebMCP tools (including optional `title`) per `(modelContext, prefix)` with `allow` gating, origin-grant matching, and abort teardown.
- Add `createAIDraftSession` and `AIPlugin` (`PLUGINS.ai`) for detached streaming generation, provisional selection rewrites that land one minimal-diff suggestion on finish or stop, `<Locked>` placeholder rewrites via `editor.api.markdown.parsePlaceholders`, pinned table-cell rewrites, and cross-block comment range matching without `fastest-levenshtein`.
- Require `filter` on `serializeAIEditContext` and `serializeAISelectionMarkdown`, and pass `projection: 'proposed'` conditionally when `AuthoredPlugin` is installed.
- Retarget `CopilotPlugin` suppression to `AIPlugin` store state (`status === 'streaming'`, `status === 'reviewing'`, or `open`), and allow `CopilotCompleteOptions.body` to accept a `() => Record<string, unknown>` function resolved on each completion request.

**Migration:** Replace `AIChatPlugin` and `useAIChat` with `AIPlugin`, `createEditorAgent`, and your own AI SDK `useChat` transport, remove `ai` / `@ai-sdk/react` / `fastest-levenshtein` peer expectations on `platejs`, and pass `filter` to `serializeAIEditContext` and `serializeAISelectionMarkdown`:

```tsx
import { AIPlugin, useEditorAgent, useWebMCP } from 'platejs/ai/react';

const plugins = [AIPlugin];
```
