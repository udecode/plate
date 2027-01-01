# Plate (`platejs`)

The document editor SDK with collaboration, AI, and shadcn/ui.

Plate ships as a single package with zero root runtime dependencies, typed plugins, headless codecs, real pagination, tracked authored changes, local-first offline sync, and copy-owned shadcn/ui components.

- [Documentation](https://beta.platejs.org/docs)
- [Benchmarks](https://beta.platejs.org/bench)
- [Playground and Blocks](https://beta.platejs.org/blocks)
- [Upgrade from v53](https://beta.platejs.org/docs/migration-v54)
- [GitHub](https://github.com/udecode/plate)
- [Discord](https://discord.gg/mAZRuBzGM3)

## Install

Install `platejs@beta` for headless, Vanilla DOM, or React usage. React usage (`platejs/react` and Plate UI) requires React and React DOM 19.2 or later.

```bash
npm install platejs@beta
```

Add copy-owned Plate UI components and kits with shadcn/ui:

```bash
npx shadcn@latest add @plate/plate-ui
```

## Quick start

### React

Import core plugins and React view components from `platejs/react`, and feature modules from explicit subpaths such as `platejs/table`, `platejs/pagination`, `platejs/markdown`, `platejs/authored`, `platejs/sync`, and `platejs/ai`.

```tsx
import type { NodeJSON } from 'platejs';
import {
  BoldPlugin,
  ItalicPlugin,
  ParagraphPlugin,
  Plate,
  PlateView,
  UnderlinePlugin,
  useCreateEditor,
} from 'platejs/react';

const initialValue: readonly NodeJSON[] = [
  {
    type: 'paragraph',
    children: [
      { text: 'Hello ' },
      { text: 'Plate', bold: true },
      { text: '.' },
    ],
  },
];

export function MyEditor() {
  const editor = useCreateEditor({
    initialValue,
    plugins: [ParagraphPlugin, BoldPlugin, ItalicPlugin, UnderlinePlugin],
  });

  return (
    <Plate editor={editor}>
      <PlateView placeholder="Start typing..." />
    </Plate>
  );
}
```

### Vanilla DOM

Mount a headless editor onto any DOM container without React:

```ts
import { BoldPlugin, createEditor, ParagraphPlugin } from 'platejs';
import { mountEditor } from 'platejs/dom';

const editor = createEditor({
  initialValue: [{ type: 'paragraph', children: [{ text: 'Hello Plate.' }] }],
  plugins: [ParagraphPlugin, BoldPlugin],
});

const mounted = mountEditor(document.getElementById('editor')!, editor);
// Call mounted.destroy() when unmounting.
```

### Direct reads and commands

Read and update committed editor state through direct helpers:

```ts
import { toggleMark, valueOf } from 'platejs';

const value = valueOf(editor);
editor.update((tx) => toggleMark(tx, 'bold'));
```

## Key entrypoints

| Entrypoint | Purpose |
| --- | --- |
| `platejs` | Headless runtime (`createEditor`, `definePlugin`, `defineEditorSchema`), standard block and mark plugins, and direct read/command helpers |
| `platejs/dom` | Vanilla DOM mounting (`mountEditor`), selection geometry, hotkeys, and cursor drawing |
| `platejs/react` | React runtime (`Plate`, `PlateView`, `useCreateEditor`, `nodeView`) and standard React plugins |
| `platejs/static` | Server-safe static rendering (`EditorStatic`, `renderStaticHtml`) without React client hooks |
| `platejs/table` | Tables (`TablePlugin`, `TableRowPlugin`, `TableCellPlugin`) and React bindings in `platejs/table/react` |
| `platejs/pagination` | Page settings (`pageSettingsCodec`) and page breaks, with real multi-page layout in `platejs/pagination/react` |
| `platejs/page-chrome` | Watermarks, line numbers, captions, cross-references, section breaks, and page print compilers |
| `platejs/markdown` | Markdown parsing and serialization (`parseMarkdown`, `serializeMarkdown`, `MarkdownPlugin`) |
| `platejs/html` | Universal HTML parsing and serialization (`HtmlPlugin`, `parseHtml`, `serializeHtml`) across browser, Node.js, and Workers |
| `platejs/docx` | Word DOCX import and export (`importDocx`, `exportDocx`), plus clipboard paste in `platejs/docx/paste` |
| `platejs/authored` | Tracked changes and suggestions (`AuthoredPlugin`), with React hooks in `platejs/authored/react` |
| `platejs/sync` | Real-time multiplayer (`SyncPlugin`), with React bindings in `platejs/sync/react` and server rooms in `platejs/sync/server` |
| `platejs/ai` | AI agent tools, selection context, draft proposals, and streaming edits, with React bindings in `platejs/ai/react` |
| `platejs/board` | Boards (`BoardPlugin`) with shapes, frames and arrows, with the mounted view in `platejs/board/react` and pictures in `platejs/board/export` |
| `platejs/ink` | Handwriting on documents (`InkPlugin`), with the canvas in `platejs/ink/react`, SVG, PNG, static HTML and DOCX output in `platejs/ink/export`, and agent tools in `platejs/ink/ai` |
| `platejs/labs/*` | Experimental and specialized subpaths (such as `platejs/labs/calc` and `platejs/labs/workspace`) outside the core semver surface |

Server, Worker, and Node.js code must import headless entrypoints and never import `/react` subpaths.

## Bundled docs and agent skill

Every `platejs` release ships version-matched Markdown documentation and a coding-agent skill inside the package:

- `node_modules/platejs/dist/docs/llms.txt`: index of all packaged doc pages for the installed version.
- `node_modules/platejs/dist/skills/plate/SKILL.md`: agent reference for setup, plugins, UI sync, and testing.

## CLI and upgrading from v53

Use [`@platejs/cli`](https://www.npmjs.com/package/@platejs/cli) for v53-to-v54 codemods, typed schema generation, document migrations, and three-way Plate UI sync:

```bash
npx @platejs/cli@beta codemod v53-to-v54
```

See the [v54 migration guide](https://beta.platejs.org/docs/migration-v54) for step-by-step upgrade instructions.

## Credits

- **Marijn Haverbeke:** [ProseMirror](https://prosemirror.net/), [CodeMirror](https://codemirror.net/), and [Wordgard](https://github.com/marijnh/wordgard).
- **Ian Storm Taylor:** [Slate](https://github.com/ianstormtaylor/slate).
- **Meta:** [Lexical](https://lexical.dev/).
- **[shadcn/ui](https://ui.shadcn.com/):** Open-code component model and CLI.
- **Third-party notices:** [KaTeX](https://katex.org/), [Excalidraw](https://excalidraw.com/), [perfect-freehand](https://github.com/steveruizok/perfect-freehand), and [Highlight.js](https://highlightjs.org/). See [THIRD_PARTY_NOTICES.md](https://github.com/udecode/plate/blob/next/packages/platejs/THIRD_PARTY_NOTICES.md).

## License

[MIT](https://github.com/udecode/plate/blob/main/LICENSE)
