import path from 'node:path';

import { getWorkspaceSourceEntries } from './workspace-source-entries.mjs';

const workspaceDistEntryFilter = /\/packages\/(?!platejs\/).*\/dist\/.*\.js$/;
const workspaceSpecifierFilter = /^(?:@platejs\/|platejs(?:\/|$))/;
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
  'packages/platejs/src/html/server-parser.ts'
);
const plateDndPlatformSourceEntry = path.join(
  repoRoot,
  'packages/platejs/src/features/dnd/dnd-pointer.ts'
);
const plateHtmlPlatformSourceEntry = path.join(
  repoRoot,
  'packages/platejs/src/html/browser-platform.ts'
);
const plateE2eSourceEntry = path.join(
  repoRoot,
  'tooling/e2e/playwright/index.ts'
);
const plateDeviceSourceEntry = path.join(repoRoot, 'tooling/device/index.ts');

Bun.plugin({
  name: 'plate-source-aliases',
  setup(build) {
    build.onResolve({ filter: /^#html-parser$/ }, () => ({
      path: plateHtmlParserSourceEntry,
    }));
    build.onResolve({ filter: /^#dnd-platform-source$/ }, () => ({
      path: plateDndPlatformSourceEntry,
    }));
    build.onResolve({ filter: /^#html-platform-source$/ }, () => ({
      path: plateHtmlPlatformSourceEntry,
    }));
    build.onResolve({ filter: /^#plate-e2e$/ }, () => ({
      path: plateE2eSourceEntry,
    }));
    build.onResolve({ filter: /^#plate-device$/ }, () => ({
      path: plateDeviceSourceEntry,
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
