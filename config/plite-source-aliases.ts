import path from 'node:path';

import { getWorkspaceSourceEntries } from './workspace-source-entries.mjs';

const workspaceDistEntryFilter = /\/packages\/(?!platejs\/).*\/dist\/.*\.js$/;
const workspaceSpecifierFilter =
  /^(?:@platejs\/|platejs(?:\/|$)|plitejs(?:\/|$))/;
const repoRoot = path.resolve(import.meta.dir, '..');
const sourceEntries = getWorkspaceSourceEntries(repoRoot);
const sourceEntryByDistEntry = new Map(
  sourceEntries.map(({ distEntry, sourceEntry }) => [distEntry, sourceEntry])
);
const sourceEntryBySpecifier = new Map(
  sourceEntries.map(({ sourceEntry, specifier }) => [specifier, sourceEntry])
);

const plateHtmlParserSourceEntry = path.join(
  repoRoot,
  'packages/platejs/src/lib/plugins/html/htmlAstBackend.internal.ts'
);
const plateMarkdownPeersSourceEntry = path.join(
  repoRoot,
  'packages/platejs/src/markdown/lib/internal/markdownPeers.static.internal.ts'
);

Bun.plugin({
  name: 'plite-source-aliases',
  setup(build) {
    build.onResolve({ filter: /^#html-parser$/ }, () => ({
      path: plateHtmlParserSourceEntry,
    }));
    build.onResolve({ filter: /^#markdown-peers$/ }, () => ({
      path: plateMarkdownPeersSourceEntry,
    }));
    build.onResolve({ filter: workspaceSpecifierFilter }, (args) => {
      const sourceEntry = sourceEntryBySpecifier.get(args.path);

      if (sourceEntry) return { path: sourceEntry };

      return undefined;
    });
    build.onLoad({ filter: workspaceDistEntryFilter }, (args) => {
      const sourceEntry = sourceEntryByDistEntry.get(args.path);

      if (!sourceEntry || sourceEntry === args.path) return undefined;

      return {
        contents: `export * from ${JSON.stringify(sourceEntry)};`,
        loader: 'js',
      };
    });
  },
});
