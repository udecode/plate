---
'platejs': patch
---

Resolve `HtmlPlugin` and `platejs/html` to a native inert `DOMParser` / `<template>` backend under the `"browser"` export condition (keeping CSS style inlining, full-tree sanitization, `[data-editor="true"]` root rules, and byte/node/depth limits while dropping `parse5` and `entities` from browser bundles; `workerd`, `worker`, `node`, and `default` stay on `parse5`). In browser builds, `parseHtml` and `editor.api.html.parse` omit `html-parser-recovery` diagnostics and report tree-path locations for `html-unsafe-content`; import `platejs/html/parse5` when you need `parse5` recovery diagnostics and UTF-16 code-unit source locations in the browser.
