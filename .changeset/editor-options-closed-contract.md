---
'platejs': patch
---

- Unify `CreateEditorOptions` across `platejs/core`, `platejs`, and `platejs/react` to one non-generic 10-key closed interface (`id`, `initialSelection`, `initialValue`, `lifecycleErrorSink`, `maxLength`, `plugins`, `readOnly`, `schema`, `unknownRecords`, `userId`) and refuse unknown own or inherited keys with a `TypeError` without invoking getters.
- Remove unlisted `value`, `selection`, `history`, `session`, internal preset options, `EditorWithPlugins`, React `[key: string]: unknown`, and legacy React navigation-feedback switches from `createEditor` and `useCreateEditor`.
- Preserve non-enumerable options and class `#private` getters, enforce single-read option extraction, resolve fallback default plugins after plugin `build()`, and apply document validation and persisted-envelope selection to callback `initialValue`.
