# Plate (`platejs`)

Modular rich-text editor framework for React, built on a single-package v54 architecture with typed plugins, declarative schemas, headless codecs, real-time sync, and copy-owned shadcn/ui components.

- [Documentation](https://platejs.org/docs)
- [Playground and Blocks](https://platejs.org/blocks)
- [Upgrade from v53](https://platejs.org/docs/migration-v54)
- [GitHub](https://github.com/udecode/plate)
- [Discord](https://discord.gg/mAZRuBzGM3)

## Install

Requires React and React DOM 19.2 or later for `platejs/react` and Plate UI.

```bash
npm install platejs
```

To add copy-owned Plate UI components and kits with shadcn/ui:

```bash
npx shadcn@latest add @plate/plate-ui
```

## Quick Start

Import core and standard plugins from `platejs` (headless) or `platejs/react` (client). Independent features live on explicit subpaths such as `platejs/table`, `platejs/markdown`, `platejs/comments`, `platejs/sync`, `platejs/ai`, and `platejs/workspace`.

```tsx
import type { Value } from 'platejs';
import {
  BoldPlugin,
  EditorContent,
  EditorRoot,
  ItalicPlugin,
  UnderlinePlugin,
  useCreateEditor,
} from 'platejs/react';

const initialValue: Value = [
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
    plugins: [BoldPlugin, ItalicPlugin, UnderlinePlugin],
  });

  return (
    <EditorRoot editor={editor}>
      <EditorContent placeholder="Start typing..." />
    </EditorRoot>
  );
}
```

Read and update committed editor state through direct helpers:

```ts
import { boldToggle, valueGet } from 'platejs';

const value = valueGet(editor);
boldToggle(editor);
```

## Key Entrypoints

| Entrypoint | Purpose |
| --- | --- |
| `platejs` | Headless editor runtime, `createEditor`, `definePlugin`, schemas, and standard base plugins |
| `platejs/react` | React runtime (`EditorRoot`, `EditorContent`, `useCreateEditor`) and standard React plugins |
| `platejs/static` | Server-safe static rendering without React client hooks |
| `platejs/markdown`, `platejs/html` | Markdown and HTML serialization and deserialization |
| `platejs/docx`, `platejs/docx/paste` | Word DOCX import, export, and clipboard paste |
| `platejs/table`, `platejs/comments`, `platejs/dnd`, `platejs/mention` | Headless feature plugins. Use `nodeView`, `markView`, and `withReactExtensions` from `platejs/react` to bind React views and extensions. |
| `platejs/sync`, `platejs/workspace`, `platejs/ai` | Real-time collaboration, multi-document workspaces, and AI tooling |

Server and Node.js code must import headless entrypoints and never import `/react` subpaths.

## Bundled Docs and Agent Skill

Every `platejs` release ships version-matched Markdown documentation and a coding-agent skill inside the package:

- `node_modules/platejs/dist/docs/llms.txt`: index of all packaged doc pages for the installed version.
- `node_modules/platejs/dist/skills/plate/SKILL.md`: agent reference for setup, plugins, UI sync, and testing.

## CLI and Upgrading from v53

Use [`@platejs/cli`](https://www.npmjs.com/package/@platejs/cli) for v53-to-v54 codemods, typed schema generation, document migrations, and three-way Plate UI sync:

```bash
npx @platejs/cli codemod v53-to-v54
```

## License

[MIT](https://github.com/udecode/plate/blob/main/LICENSE)
