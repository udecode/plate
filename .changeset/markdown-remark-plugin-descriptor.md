---
'platejs': patch
---

Add `MarkdownRemarkPluginDescriptor` (`{ local?, phase?, plugin, unsafe? }`) to `MarkdownSyncPluggable` to replace runtime `Function.prototype.toString` sniffing for parse-only and local remark plugins, and eliminate redundant full-document fallback serialization and per-block runtime recompilation in `serializeMarkdownPreservingSpans`.

**Migration:** If your custom `MarkdownPlugin` config passes bare `remarkEmoji` directly instead of `MarkdownKit`, wrap it in a descriptor so it stays parse-only, preserves streaming fast paths, and escapes literal shortcodes on serialize:

```ts
MarkdownPlugin.configure({
  initialState: {
    remarkPlugins: [
      {
        local: true,
        phase: 'parse',
        plugin: remarkEmoji,
        unsafe: [
          {
            after: '(?:\\+1|-1|[\\w-]+):',
            character: ':',
            inConstruct: 'phrasing',
          },
        ],
      },
    ],
  },
});
```
