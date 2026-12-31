---
'platejs': patch
---

- Replace `createEditorAgent` with `createEditorAI` and require an explicit `lens` option (`'allow-all'` or a visibility lens) on `createEditorAI`, `useEditorAI`, `AIPlugin`, and `CopilotPlugin`
- Replace `AIPlugin` imperative actions with 7 verbs (`aiOpen`, `aiClose`, `aiStart`, `aiSet`, `aiFinish`, `aiAccept`, `aiReject`) and remove the `MarkdownPlugin` peer requirement from `CopilotPlugin`
- Add `authoredPropose({ on })` proposal scoping and return a `'changed'` refusal from `authoredAccept` when intervening edits alter a suggestion's target text
- Rehome non-editor agent engines from `platejs/ai/*` and `platejs/labs/ai/*` into 9 `platejs/agent/*` subpaths (`artifacts`, `canvas`, `memory`, `policy`, `prompt`, `react`, `research`, `runs`, `starter`)
- Require `activeEditor` on `useWorkspaceAiSession` and remove `createSyncServerAgent` and `platejs/ai/blocks`
- Preserve text of unsupported block types during Markdown import instead of dropping them

**Migration:** Replace server-side `createSyncServerAgent` calls with an ephemeral `createEditor` + `SyncPlugin` peer over `loopbackTransport` using `createEditorAI`:

```ts
import { createEditor } from 'platejs';
import { createEditorAI } from 'platejs/ai';
import { AuthoredPlugin } from 'platejs/authored';
import { loopbackTransport, SyncPlugin } from 'platejs/sync';

const peer = createEditor({
  plugins: [
    AuthoredPlugin,
    SyncPlugin.configure({
      room,
      transport: loopbackTransport(server, { token: 'ai-agent' }),
    }),
  ],
  userId: 'ai-agent',
});
const ai = createEditorAI(peer, {
  access: 'suggest',
  authorId: 'ai-agent',
  lens: 'allow-all',
});
```
