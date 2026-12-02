---
'platejs': patch
---

- Forward `schema.roots` in `definePlugin` (`PluginSchemaDeclaration`) so plugins can declare closed-schema named secondary document roots alongside element-owned `contentRoots`.
- Add optional `enabled` and `matchRoot` props to `PaginationContentProps` in `platejs/pagination/react` so multi-root documents can paginate matched named roots (such as document tabs) with zero-remount Pageless/Paged toggling while keeping unmatched sub-roots unpaginated.
