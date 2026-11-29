---
'platejs': patch
---

- Remove `skipInitialization`, `shouldNormalizeEditor`, `useCreateEditor({ enabled })`, and unused `PLUGINS.navigationFeedback`. Omit `initialValue` for default or `min: 0` empty-root initialization, call `editor.update.value.repair()` after creation when repair is needed, and conditionally mount the component that calls `useCreateEditor`.
- Unify `CreateEditorOptions` defaults and maker overloads across `platejs` and `platejs/react`, fixing headless `initialValue` callback typing and `lifecycleErrorSink` typing. Conditional plugin tuples (such as `flag ? [Plugin] : []` or `[flag ? A : B]`) and statically disabled plugins (`Plugin.configure({ enabled: false })`) no longer expose absent plugin entries on typed `editor.api`, `editor.read`, or `editor.update`.
