<h1 align="center">
Plate
</h1>

<p align="center">
  The document editor SDK with collaboration, AI, and shadcn/ui.
</p>

<div align="center">
  <a href="https://www.npmjs.com/package/platejs"><img src="https://img.shields.io/npm/dm/platejs.svg" alt="Total Downloads" /></a>
  <a target="_blank" href="https://github.com/udecode/plate/releases/latest"><img src="https://img.shields.io/github/v/release/udecode/plate" alt="Latest Release" /></a>
  <a target="_blank" href="https://discord.gg/mAZRuBzGM3"><img src="https://img.shields.io/badge/chat-on%20discord-7289da.svg?sanitize=true" alt="Discord" /></a>
  <a target="_blank" href="https://github.com/udecode/plate/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
</div>

<p align="center">
  <a href="https://beta.platejs.org/docs">Docs</a> ·
  <a href="https://beta.platejs.org/bench">Benchmarks</a> ·
  <a href="https://beta.platejs.org/create">Starters</a> ·
  <a href="https://beta.platejs.org/pricing">Pro &amp; Business</a>
</p>

## Why Plate

Plate ships as one zero-dependency TypeScript package (`platejs`) with explicit subpaths for browser, React, server, and edge runtimes.

- **Headless core:** Typed plugins, declarative schemas, and direct commands in `platejs` with zero root runtime dependencies.
- **Vanilla DOM and React:** Mount directly to the DOM with `platejs/dom` or render custom blocks in React 19 with `platejs/react`.
- **Real pagination:** Multi-page flow layout, headers, footers, footnotes, and print geometry in `platejs/pagination`.
- **Tracked authored changes:** Suggestion proposals, review decisions, and comments in `platejs/authored` and `platejs/comments`.
- **Local-first offline sync:** IndexedDB, OPFS, and SQLite oplog sync with real-time multiplayer servers in `platejs/sync`.
- **AI workflows:** Selection context, draft proposals, streaming edits, and editor agent tools in `platejs/ai`.
- **Document codecs:** Round-trip Markdown, browser and server HTML, and Word DOCX import and export in `platejs/markdown`, `platejs/html`, and `platejs/docx`.
- **Copy-owned shadcn/ui:** Add editable toolbars, menus, and kits directly into your app with the shadcn CLI.

See live mount, typing, memory, and bundle measurements on the [benchmarks page](https://beta.platejs.org/bench).

## Quick start

Install `platejs@beta`:

```bash
npm install platejs@beta
```

### React

```tsx
import type { NodeJSON } from 'platejs';
import {
  BoldPlugin,
  ItalicPlugin,
  ParagraphPlugin,
  Plate,
  PlateView,
  useCreateEditor,
} from 'platejs/react';

const initialValue: NodeJSON[] = [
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
    plugins: [ParagraphPlugin, BoldPlugin, ItalicPlugin],
  });

  return (
    <Plate editor={editor}>
      <PlateView placeholder="Start typing..." />
    </Plate>
  );
}
```

### Vanilla DOM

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

## Starters and templates

Start a new project with the shadcn CLI or customize one at [beta.platejs.org/create](https://beta.platejs.org/create):

```bash
npx shadcn@latest create https://beta.platejs.org/r/ui-sdk-nova/editor-markdown.json --preset b0 --base ui-sdk
```

| Option | Plate | Plugins | AI | Backend |
| --- | --- | --- | --- | --- |
| [Plate Space, Paper & Agent (Pro)](https://beta.platejs.org/pricing) | ✅ | ✅ | ✅ | ✅ |
| [AI editor starter (`@plate/editor-ai`)](https://beta.platejs.org/create?editor=editor-ai) | ✅ | ✅ | ✅ |  |
| [MIT editor starters (`/create`)](https://beta.platejs.org/create) | ✅ | ✅ |  |  |

## Documentation

Read the guides, API references, and migration docs at [beta.platejs.org/docs](https://beta.platejs.org/docs).

## Versions

New work ships in `platejs@beta`, documented at [beta.platejs.org/docs](https://beta.platejs.org/docs).

`platejs@latest` is v53, built from the `main` branch. `main` takes only security fixes, dependency updates, and pull requests from contributors. When `platejs@beta` replaces the v53 API that a question or report asks about, the team closes it as outdated.

## Contributing

Found a bug or want a feature? File an issue with a reproduction, or open a **Draft PR into `next`** as intake for the team's test harness, as the [contributing guide](CONTRIBUTING.md) explains.

Using a coding agent? Install our public skills (`npx skills add https://beta.platejs.org`) or read [skills/plate/SKILL.md](skills/plate/SKILL.md) and [skills/plate-contribute/SKILL.md](skills/plate-contribute/SKILL.md).

### Contributors

We welcome stars, issue reproductions, and plugin contributions.

[![Star History Chart](https://api.star-history.com/svg?repos=udecode/plate&type=Date)](https://star-history.com/#udecode/plate&Date)

Need help? Join us on [Discord](https://discord.gg/mAZRuBzGM3).

## 中文文档

您可以通过查看我们的[中文文档](tooling/cn/README.md)了解更多关于Plate的信息。如果您需要中文支持，欢迎加入我们的[Discord](https://discord.gg/mAZRuBzGM3)中文频道，我们的社区成员将很乐意用中文为您解答问题。

对于贡献者，我们也提供了[中文贡献指南](tooling/cn/CONTRIBUTING.md)，帮助您参与到Plate的开发中。

## Credits

- **Marijn Haverbeke:** [ProseMirror](https://prosemirror.net/), [CodeMirror](https://codemirror.net/), and [Wordgard](https://github.com/marijnh/wordgard).
- **Ian Storm Taylor:** [Slate](https://github.com/ianstormtaylor/slate).
- **Meta:** [Lexical](https://lexical.dev/).
- **[shadcn/ui](https://ui.shadcn.com/):** Open-code component model and CLI.
- **Third-party notices:** [KaTeX](https://katex.org/), [Excalidraw](https://excalidraw.com/), [perfect-freehand](https://github.com/steveruizok/perfect-freehand), and [Highlight.js](https://highlightjs.org/). See [THIRD_PARTY_NOTICES.md](packages/platejs/THIRD_PARTY_NOTICES.md).

## License

Open-source Plate packages, copied UI kits, and public skills in this repository are licensed under the [MIT License](LICENSE).

Commercial templates, `@plate-pro/*` modules, `@plate-business/*` security modules, and `plate verify` CI are licensed by **UDECODE SRL** under the [Commercial License](https://beta.platejs.org/docs/license) and [Terms of Service](https://beta.platejs.org/terms). See our [Privacy Policy](https://beta.platejs.org/privacy) and [Security](https://beta.platejs.org/security) pages.
