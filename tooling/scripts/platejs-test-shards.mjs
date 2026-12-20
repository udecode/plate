import { statSync } from 'node:fs';
import path from 'node:path';

export const PLATEJS_TEST_SHARDS = Object.freeze([
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-core',
    partitions: [
      'calc',
      'compiler',
      'context',
      'core',
      'diagnostics',
      'diff',
      'dom',
      'edge-cron',
      'edge-crypto',
      'edge-csv',
      'edge-zip',
      'history',
      'hyperscript',
      'interchange',
      'lens',
      'migrations',
      'outline',
      'react',
      'react-core',
      'react-virtualized',
      'root',
      'search',
      'spatial',
      'static',
      'tabbable-react',
      'testing',
      'testing-browser',
      'testing-sim',
      'timeline',
      'view',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-standard',
    partitions: [
      'code-block-codemirror',
      'features-basic',
      'html',
      'html-parse5',
      'html-server',
      'markdown',
      'markdown-core',
      'markdown-react',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-board-ink',
    partitions: [
      'board',
      'board-react',
      'ink',
      'ink-react',
      'media',
      'media-react',
      'resizable-react',
      'upload',
      'upload-react',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: ['apps/www/src/__tests__/package-integration/docx/'],
    name: 'platejs-test-tables-docs',
    partitions: [
      'docx-core',
      'docx-export',
      'docx-import',
      'docx-paste',
      'math',
      'math-react',
      'pagination',
      'pagination-react',
      'table',
      'table-react',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-ai',
    partitions: [
      'ai',
      'ai-artifacts',
      'ai-automations',
      'ai-blocks',
      'ai-canvas',
      'ai-demo',
      'ai-memory',
      'ai-policy',
      'ai-prompt',
      'ai-react',
      'ai-research',
      'ai-starter',
      'ai-workspace',
      'approvals',
      'citations',
      'explainer',
      'guardrails',
      'mcp-apps',
      'meeting-docs',
      'playbook',
      'prompt-editor',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-workspace-sync',
    partitions: [
      'authored',
      'authored-react',
      'doc-share',
      'e2ee-vault',
      'sync',
      'sync-cloudflare',
      'sync-local',
      'sync-mesh',
      'sync-postgres',
      'sync-react',
      'sync-server',
      'workspace',
      'workspace-blobs',
      'workspace-branch-inbox',
      'workspace-context',
      'workspace-core',
      'workspace-diagnostics',
      'workspace-document-tabs',
      'workspace-fs',
      'workspace-gitsync',
      'workspace-history',
      'workspace-local',
      'workspace-migrator',
      'workspace-multibuffer',
      'workspace-query',
      'workspace-react',
      'workspace-search',
      'workspace-server',
      'workspace-skeleton',
      'workspace-supertags',
      'workspace-synced-block',
      'workspace-transclusion',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-features',
    partitions: [
      'callout',
      'callout-react',
      'column',
      'column-react',
      'combobox-react',
      'comments',
      'comments-react',
      'database',
      'database-automations',
      'database-react',
      'database-records',
      'date',
      'date-react',
      'deck',
      'details',
      'details-react',
      'dnd',
      'dnd-react',
      'doc-audio',
      'emailpress',
      'field',
      'field-react',
      'find',
      'footnote',
      'footnote-react',
      'format-blocks',
      'format-painter-react',
      'history-lazy',
      'lint',
      'lock',
      'lock-react',
      'mention',
      'mention-react',
      'non-printing',
      'non-printing-react',
      'page-chrome',
      'reference',
      'smart-chip',
      'template',
      'toc',
      'toc-react',
    ],
  }),
]);

export const PLATEJS_TEST_SHARD_NAMES = Object.freeze(
  PLATEJS_TEST_SHARDS.map((shard) => shard.name)
);

const shardsByName = new Map(
  PLATEJS_TEST_SHARDS.map((shard) => [shard.name, shard])
);

export const isPlatejsTestStep = (name) =>
  name === 'platejs-test' || shardsByName.has(name);

// Heavy jsdom/scale suites whose runtime exceeds byte length; keeps the four
// heaviest suites on distinct shards without reading mutable plate-test-times.json.
const VITEST_SHARD_WEIGHT_OVERRIDES = Object.freeze({
  'test/react/android-editable.test.tsx': 300_000,
  'test/react/composition-lease.test.tsx': 300_000,
  'test/react/content-root-node-selection-focus.test.tsx': 120_000,
  'test/react/external-text-contract.test.tsx': 200_000,
  'test/react/use-plite-history-scale.test.tsx': 120_000,
  'test/react/view-carets-native-input.test.tsx': 240_000,
  'test/react/view-carets.test.tsx': 240_000,
});

export const vitestShardFileWeight = (packageRoot, relativeFile) =>
  VITEST_SHARD_WEIGHT_OVERRIDES[relativeFile] ??
  statSync(path.join(packageRoot, relativeFile), { throwIfNoEntry: false })
    ?.size ??
  0;

/**
 * Deterministically assigns sorted test files across `total` shards via
 * longest-processing-time-first (LPT) bin packing and returns shard `index`
 * (1-based) ordered heaviest-first.
 */
export const partitionVitestShard = (files, index, total, weightOf) => {
  const weighted = files
    .map((file) => ({ file, weight: weightOf(file) }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));
  const buckets = Array.from({ length: total }, () => ({
    files: [],
    weight: 0,
  }));
  for (const item of weighted) {
    let lightest = buckets[0];
    for (let i = 1; i < buckets.length; i += 1) {
      if (buckets[i].weight < lightest.weight) lightest = buckets[i];
    }
    lightest.weight += item.weight;
    lightest.files.push(item.file);
  }
  return buckets[index - 1]?.files ?? [];
};
