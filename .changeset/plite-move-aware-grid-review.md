---
'plitejs': patch
---

- Add paired move suggestions (`move` token on `delete`/`insert` marks, `AuthoredChangeKind` `'move'`, `AuthoredChangePart` `kind: 'move'`, sync grant enforcement for `move_node` and paired moves, and zero stray `held` marks on rejected moves)
- Add stored-rectangular table row moves, column moves, and whole-band cell merge/split review classification (`kind: 'grid'` with `action: 'move' | 'merge' | 'split'` and `unit: 'cell'`)
- Replace `ComparisonEffect` `kind: 'placement'` with discriminated `kind: 'move'` (`unit: 'block' | 'inline' | 'row'`, `unit: 'column'`, and unambiguous 1:1 `unit: 'text'`)

**Migration:** Replace `effect.kind === 'placement'` checks with `effect.kind === 'move'`:

```ts
if (effect.kind === 'move') {
  if (effect.unit === 'column') {
    // handle effect.fromIndex -> effect.toIndex
  } else if (effect.unit === 'text') {
    // handle effect.beforeText / effect.afterText
  } else {
    // handle effect.before / effect.after (block | inline | row)
  }
}
```

- Add `expand?: 'after' | 'before' | 'both' | 'none'` to `schema.textProperty` and `exclusive` to `EditorSchemaProperty`, wired across live typing, authored suggestions, and three-way `merge()`
- Store dropped `unique: true` inline-split values in `CutTag.kept` instead of parking `FormatTag` entries
