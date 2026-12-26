// Disjoint 9-lane Wave 1 write-set definitions and glob matching helpers.

export const FROZEN_PATTERNS = Object.freeze([
  'benchmarks/**',
  'packages/platejs/scripts/r2/contracts.spec.ts',
  'packages/platejs/src/core/contracts.ts',
  'packages/platejs/src/core/op-adapter.ts',
  'packages/platejs/src/core/op.ts',
  'packages/platejs/src/core/plugin-points.ts',
  'packages/platejs/src/core/ports.ts',
  'packages/platejs/src/core/public-types.ts',
  'packages/platejs/src/core/public.ts',
  'packages/platejs/src/core/types.ts',
  'packages/platejs/src/dom/contracts.ts',
  'packages/platejs/src/dom/index.ts',
  'packages/platejs/src/dom/types.ts',
  'packages/platejs/src/features/table/contracts.ts',
  'packages/platejs/src/react/contracts.ts',
  'packages/platejs/src/react/index.ts',
  'packages/platejs/src/react/plate-view.tsx',
  'tooling/scripts/check-lanes.mjs',
]);

export const LANE_MAP = Object.freeze({
  codecs: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/conversion-*',
      'packages/platejs/scripts/markdown-*',
      'packages/platejs/src/html/**',
      'packages/platejs/src/interchange/**',
      'packages/platejs/src/markdown/**',
      'packages/platejs/src/static/**',
      'packages/platejs/src/subpaths/markdown/**',
      'packages/platejs/src/subpaths/root/**',
      'packages/platejs/test/core-markdown-*',
      'packages/platejs/test/editor-html-*',
      'packages/platejs/test/list-indent-html-*',
      'packages/platejs/test/markdown-*',
      'packages/platejs/test/parseHtmlSliceContent*',
    ]),
  }),
  input: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/input-*',
      'packages/platejs/scripts/native-*',
      'packages/platejs/src/dom/composing-key.ts',
      'packages/platejs/src/dom/editable-keydown.internal.ts',
      'packages/platejs/src/dom/host/**',
      'packages/platejs/src/dom/hotkey-match.internal.ts',
      'packages/platejs/src/dom/hotkeys.spec.tsx',
      'packages/platejs/src/dom/hotkeys.ts',
      'packages/platejs/src/dom/ime-runtime.ts',
      'packages/platejs/src/dom/input-helpers.ts',
      'packages/platejs/src/dom/input-host.ts',
      'packages/platejs/src/dom/input/**',
      'packages/platejs/src/dom/intents.ts',
      'packages/platejs/src/dom/pointer.ts',
      'packages/platejs/test/react-scattered-ime-*',
    ]),
  }),
  kits: Object.freeze({
    exclude: Object.freeze([
      'apps/www/src/registry/components/editor/book-studio*',
      'apps/www/src/registry/components/editor/page-chrome*',
      'apps/www/src/registry/components/editor/page-ruler*',
      'apps/www/src/registry/components/editor/page-setup*',
    ]),
    include: Object.freeze([
      'apps/www/src/registry/components/editor/*-static.tsx',
      'apps/www/src/registry/components/editor/code-block*',
      'apps/www/src/registry/components/editor/emoji*',
      'apps/www/src/registry/components/editor/equation-*',
      'apps/www/src/registry/components/editor/lazy-*',
      'apps/www/src/registry/components/editor/math*',
      'apps/www/src/registry/components/editor/plugins*',
      'apps/www/src/registry/components/editor/table*',
      'packages/platejs/scripts/code-block-*',
      'packages/platejs/src/features/code-block/**',
      'packages/platejs/src/features/math/**',
      'packages/platejs/src/subpaths/code-block-codemirror/**',
      'packages/platejs/src/subpaths/code-block/**',
    ]),
  }),
  log: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/op-*',
      'packages/platejs/scripts/persistence-*',
      'packages/platejs/src/authored/**',
      'packages/platejs/src/diff/**',
      'packages/platejs/src/e2ee-vault/**',
      'packages/platejs/src/history/**',
      'packages/platejs/src/lens/**',
      'packages/platejs/src/subpaths/authored/**',
      'packages/platejs/src/subpaths/history/**',
      'packages/platejs/src/subpaths/sync/**',
      'packages/platejs/src/subpaths/timeline/**',
      'packages/platejs/src/sync/**',
      'packages/platejs/src/timeline/**',
      'packages/platejs/test/diff-*',
      'packages/platejs/test/lens-*',
      'packages/platejs/test/linear-history*',
      'packages/platejs/test/local-sync-*',
      'packages/platejs/test/lock-sync-*',
      'packages/platejs/test/propose-only-*',
      'packages/platejs/test/sync-**',
      'packages/platejs/test/sync/**',
      'packages/platejs/test/undeclared-record-*',
      'packages/platejs/test/waitForSyncCondition*',
    ]),
  }),
  pagination: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'apps/plite/**',
      'apps/www/src/registry/blocks/editor-paged/**',
      'apps/www/src/registry/components/editor/book-studio*',
      'apps/www/src/registry/components/editor/page-chrome*',
      'apps/www/src/registry/components/editor/page-ruler*',
      'apps/www/src/registry/components/editor/page-setup*',
      'content/docs/guides/pagination.cn.mdx',
      'content/docs/guides/pagination.mdx',
      'packages/platejs/scripts/docx-*',
      'packages/platejs/scripts/pagination-*',
      'packages/platejs/src/docx/**',
      'packages/platejs/src/dom/fragments.ts',
      'packages/platejs/src/features/footnote/**',
      'packages/platejs/src/features/toc/**',
      'packages/platejs/src/page-chrome/**',
      'packages/platejs/src/pagination/**',
      'packages/platejs/src/react/pagination-*',
      'packages/platejs/src/subpaths/docx/**',
      'packages/platejs/src/subpaths/pagination/**',
      'packages/platejs/src/subpaths/toc/**',
      'packages/platejs/src/subpaths/virtualized/**',
      'packages/platejs/type-tests/pagination-*',
    ]),
  }),
  react: Object.freeze({
    exclude: Object.freeze(['packages/platejs/src/react/pagination-*']),
    include: Object.freeze([
      'packages/platejs/scripts/plate-react-*',
      'packages/platejs/src/react/**',
      'packages/platejs/src/subpaths/anchors/**',
      'packages/platejs/src/subpaths/decorations/**',
      'packages/platejs/src/subpaths/editor/**',
      'packages/platejs/src/subpaths/foreign-surface/**',
      'packages/platejs/src/subpaths/nodes/**',
      'packages/platejs/src/subpaths/preview/**',
      'packages/platejs/src/subpaths/resizable/**',
      'packages/platejs/src/subpaths/roots/**',
      'packages/platejs/src/subpaths/stats/**',
      'packages/platejs/src/subpaths/store/**',
      'packages/platejs/test/ax-w8-*',
      'packages/platejs/test/react-subpath-*',
      'packages/platejs/type-tests/external-text-*',
      'packages/platejs/type-tests/render-text-*',
      'packages/platejs/type-tests/root-slot-*',
    ]),
  }),
  state: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/editor-fsm-*',
      'packages/platejs/scripts/state-*',
      'packages/platejs/src/core/**',
      'packages/platejs/test/ax-w3-*',
      'packages/platejs/test/block-constraints*',
      'packages/platejs/test/compiled-elements*',
    ]),
  }),
  table: Object.freeze({
    exclude: Object.freeze([]),
    include: Object.freeze([
      'packages/platejs/scripts/table-*',
      'packages/platejs/src/features/table/**',
      'packages/platejs/src/subpaths/table/**',
    ]),
  }),
  view: Object.freeze({
    exclude: Object.freeze([
      'packages/platejs/src/dom/composing-key.ts',
      'packages/platejs/src/dom/editable-keydown.internal.ts',
      'packages/platejs/src/dom/fragments.ts',
      'packages/platejs/src/dom/hotkey-match.internal.ts',
      'packages/platejs/src/dom/hotkeys.ts',
      'packages/platejs/src/dom/ime-runtime.ts',
      'packages/platejs/src/dom/input-helpers.ts',
      'packages/platejs/src/dom/input-host.ts',
      'packages/platejs/src/dom/intents.ts',
      'packages/platejs/src/dom/pointer.ts',
    ]),
    include: Object.freeze([
      'packages/platejs/scripts/geometry-*',
      'packages/platejs/scripts/view-*',
      'packages/platejs/src/dom/*.ts',
      'packages/platejs/src/dom/render/**',
      'packages/platejs/src/dom/roots/**',
    ]),
  }),
});

export const byLex = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const LANE_NAMES = Object.freeze(Object.keys(LANE_MAP).sort(byLex));

const globCache = new Map();

export function globToRegExp(pattern) {
  const cached = globCache.get(pattern);
  if (cached) return cached;
  let re = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  const compiled = new RegExp(re, 'u');
  globCache.set(pattern, compiled);
  return compiled;
}

export const toPosixPath = (p) => p.replaceAll('\\', '/').replace(/^\.\//u, '');

export function matchesAny(patterns, relPath) {
  const normalized = toPosixPath(relPath);
  return patterns.some((pattern) => globToRegExp(pattern).test(normalized));
}

export function isFrozenPath(relPath, frozenPatterns = FROZEN_PATTERNS) {
  return matchesAny(frozenPatterns, relPath);
}

export function matchesLane(
  laneDef,
  relPath,
  frozenPatterns = FROZEN_PATTERNS
) {
  const normalized = toPosixPath(relPath);
  if (isFrozenPath(normalized, frozenPatterns)) return false;
  if (!matchesAny(laneDef.include, normalized)) return false;
  if (laneDef.exclude?.length && matchesAny(laneDef.exclude, normalized)) {
    return false;
  }
  return true;
}
