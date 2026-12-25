---
'platejs': patch
---

Unify `platejs/react` on native `nodeView`, `markView`, `overlay`, `ViewFeature`, and `withReactExtensions`, and remove the legacy `toReactPlugin`, `registryWidgetAdapter`, `overlays`, and `EditorViewStages` React adapter APIs.

**Migration:**

- Replace `toReactPlugin(Base, { component })` and `.withComponent(Comp)` with `nodeView({ type, spec, component, hydrate })`, `markView({ mark, spec, component })`, or `.configure({ component })`.
- Replace `toReactPlugin(Base, { slots, decorate, ... })` and legacy React `.configure({ slots, on, inject, render, editOnly, lifecycle })` overrides with `withReactExtensions(Base, () => [...])` and explicit facet providers (`provide(slotFacet, ...)`, `provide(injectFacet, ...)`, `provide(editOnlyFacet, ...)`, `provide(lifecycleFacet, ...)`, `keymap(...)`, `onEvent(...)`).
- Replace `stages={[nestedRoots(), overlays()]}` and `EditorViewStages` with `features={[nestedRoots(), decorations()]}` and `EditorViewFeatures`. `decorations()` preserves external text/HTML drop handling (deduplicated with `DndPlugin`); use `externalDrop()` from `platejs/dnd/react` for standalone drop handling without `decorations()` or `DndPlugin`.
- Replace `registryWidgetAdapter(...)` with `nodeViews(...)` when ad-hoc `components` maps or custom `externalTextLabels` are needed.
