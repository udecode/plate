---
'platejs': patch
---

Promote AI agents to first-class collaborative authors in `platejs/ai` and `platejs/ai/react`: unify `editor_suggest_edit` into `editor_edit` with decoupled `access: 'suggest' | 'edit'`, enforce an unconditional `'suggest'` ceiling across WebMCP contexts, publish anchor-mapped live agent presence (`presence`, `setPresence`, `subscribePresence`, `useEditorAgentPresence`, `useEditorAgentCaretGeometry`), and wire `createSyncServerAgent` to `server.setPresence` leases.
