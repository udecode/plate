---
'plitejs': patch
---

Clean up `plitejs/react` hook exports and drop caller generics from `useElement`

- Rename `useElementPath` to `usePath` (keeps returning `null` outside an element renderer)
- Remove caller type parameter on `useElement(): Element`
- Remove `useOptionalElement`, `useContentRoot`, `ContentRootController`, and `UseContentRootOptions`
- Remove `setDOMTextSyncRendererCapability`, `setRetainedTextFlowRendererCapability`, and `DOMTextSyncRendererCapabilityContext` from public `plitejs/react`
- Remove `any` from `useEditorContext` and `useOptionalEditorContext` return types

**Migration:** Import `usePath` instead of `useElementPath`, remove `<T>` type arguments on `useElement()`, and replace `useContentRoot` with `slots.contentRoot`, `useChildRoot`, and `useRootChrome`.
