---
'platejs': patch
---

- Add optional library-agnostic structured-block payloads (`blocks`, `EditorBlockToolSchema`, `EditorBlockToolAdapter`, `EditorReadBlock.data`) to `getEditorTools`, `createEditorAgent`, `createSyncServerAgent`, `registerEditorTools`, and `useEditorAgent` while preserving WebMCP `'suggest'` confinement and default-deny `allowRemoteMediaUrl` checks
- Allow Plate `definePlugin` schemas to declare typed `schema.records` sets and enforce `BaseLockPlugin` admission checks on locked document-scoped record mutations
