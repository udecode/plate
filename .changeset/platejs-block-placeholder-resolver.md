---
'platejs': patch
---

Replace `BlockPlaceholderPlugin` `placeholders` and `query` state with a single `placeholder` string or resolver callback, rename `BlockPlaceholderQueryContext` to `BlockPlaceholderContext`, export `BlockPlaceholderResolver`, and suppress double placeholders on single empty container blocks when `EditorContent` has a `placeholder` prop.

**Migration:** Replace `placeholders` and `query` with `placeholder`:

```tsx
BlockPlaceholderPlugin.configure({
  initialState: {
    placeholder: ({ path, type }) =>
      path.length === 1 && type === 'paragraph'
        ? 'Type something...'
        : undefined,
  },
});
```
