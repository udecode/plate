# plitejs

Core Plite editor runtime.

Plite owns the document model, canonical changes, paths, points, ranges, transactions, state fields, schema plugins, and pure node/location helper namespaces.

```ts
import { createEditor } from 'plitejs';

const editor = createEditor({
  initialValue: [{ type: 'paragraph', children: [{ text: '' }] }],
});
```

Use `isEditor` when library code needs to validate an unknown value before treating it as an editor.

Use `createEditorView(editor, options)` when framework packages need a root-scoped view over a committed editor. React components create an editor with `useCreateEditor` and read the active editor with `useEditor` from `plitejs/react`.

Read committed state with `editor.read(...)`. Use direct read methods for one-shot reads and the callback form when several reads must share one state view.

```ts
const value = editor.read.value();
const selection = editor.read.selection();
const atBlockStart = editor.read.selection.isAtBlockStart();

const info = editor.read((state) => ({
  text: state.text.string([]),
  value: state.value(),
}));
```

Write document, selection, mark, root, and state-field changes inside `editor.update(...)`. Use direct update methods for one-shot writes and the callback form when a command groups related writes into one commit.

```ts
editor.update.text.insert('Hello');

editor.update((tx) => {
  tx.text.insert(' ');
  tx.text.insert('world');
});
```

Use `defineEditorSchema`, `schema`, `property`, and `target` for declarative document grammar and property laws. Use `definePlugin` and `defineStateField` for state groups, transaction groups, corrections, commit listeners, and mounted runtime APIs.

Declared schemas reject unknown vocabulary by default. Set `unknown: 'preserve'` only when the application intentionally carries undeclared elements and properties; an unknown element must also be admitted by its parent's compiled content grammar.

Use `ContentSlice.closed(...)` with `slice.replace` for closed application content, or a parsed `ContentSlice` so structural openness survives fitting.

```ts
editor.update.slice.replace(
  ContentSlice.closed([{ type: 'paragraph', children: [{ text: 'Hello' }] }])
);
```

Persist state fields and local history effects through `EditorValuePersistence`. Its `decode` and `encode` functions map live and JSON values; `version` and `legacyDecoders` own stored envelope history. Install each standalone effect descriptor once through a plugin's `effectTypes` resource.

```ts
import { defineStateField } from 'plitejs';

const documentTitle = defineStateField({
  key: 'document.title',
  initial: () => 'Untitled',
  persist: {
    decode: (value) => {
      if (typeof value !== 'string') throw new Error('Expected string.');
      return value;
    },
    encode: (value) => value,
    version: 1,
  },
});
```

```ts
import { definePlugin, defineEffect } from 'plitejs';

const refreshIndex = defineEffect({ key: 'search.refresh-index' });

const searchEffects = definePlugin('searchEffects', {
  effectTypes: [refreshIndex],
});
```

Advanced library code can install descriptor-based read middleware and grouped transaction, commit, node, or text listeners through `on`. Diagnostic tooling can configure the debug value scrubber.

Pure data helpers live on namespaces such as `ElementApi`, `LocationApi`, `NodeApi`, `PathApi`, `PointApi`, `RangeApi`, `SelectionApi`, and `TextApi`. Inside a live editor, prefer `editor.read.<group>.<method>()` for one-shot reads, grouped `state.*` reads for custom read logic, `editor.update.<group>.<method>()` for one-shot writes, and grouped `tx.*` writes for composed commands. Plugin `read` factories return callable method trees built once per configuration; methods read live state when invoked.

Authored, calc, compiler, context, diagnostics, diff, DOM, history, hyperscript, interchange, outline, pagination, React, search, spatial, sync, telemetry, template, testing, timeline, worker, and workspace APIs live on explicit `plitejs/*` subpaths (`plitejs/authored`, `plitejs/calc`, `plitejs/compiler`, `plitejs/context`, `plitejs/diagnostics`, `plitejs/diff`, `plitejs/dom`, `plitejs/history`, `plitejs/hyperscript`, `plitejs/interchange`, `plitejs/outline`, `plitejs/pagination`, `plitejs/pagination/react`, `plitejs/react`, `plitejs/react/virtualized`, `plitejs/search`, `plitejs/spatial`, `plitejs/sync`, `plitejs/sync/local`, `plitejs/sync/mesh`, `plitejs/sync/server`, `plitejs/sync/cloudflare`, `plitejs/sync/postgres`, `plitejs/sync/react`, `plitejs/telemetry`, `plitejs/template`, `plitejs/testing`, `plitejs/testing/sim`, `plitejs/timeline`, `plitejs/worker`, `plitejs/workspace`, `plitejs/workspace/blobs`, `plitejs/workspace/context`, `plitejs/workspace/diagnostics`, `plitejs/workspace/fs`, `plitejs/workspace/history`, `plitejs/workspace/local`, `plitejs/workspace/multibuffer`, `plitejs/workspace/query`, `plitejs/workspace/search`, `plitejs/workspace/server`, `plitejs/workspace/skeleton`, `plitejs/workspace/transclusion`, `plitejs/workspace/react`). `/internal` is not public API.

Build anchored overlays directly on `editor.anchor`, `commit.changed.anchors()`, and `DecorationSource`.

## License

[MIT](./LICENSE) (see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for Slate attribution).
