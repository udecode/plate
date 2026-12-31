import { statSync } from 'node:fs';
import path from 'node:path';

export const PLATEJS_TEST_SHARDS = Object.freeze([
  Object.freeze({
    cores: 6,
    extraOwns: [],
    name: 'platejs-test-core',
    partitions: [
      'core',
      'diff',
      'dom',
      'edge-cron',
      'edge-crypto',
      'edge-csv',
      'edge-zip',
      'engine-kit',
      'external-text-host',
      'history',
      'interchange',
      'kernel-engine-model',
      'kernel-engine-view',
      'kernel-log',
      'kernel-model',
      'kernel-model-types',
      'kernel-view',
      'kernel-view-types',
      'labs-calc',
      'labs-compiler',
      'labs-diagnostics',
      'labs-lens',
      'outline',
      'react',
      'react-core',
      'react-external-text',
      'search',
      'spatial',
      'test',
      'timeline',
      'virtualized',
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
      'html-engine',
      'markdown',
      'markdown-grammar',
      'markdown-live',
      'markdown-react',
      'migrations',
      'root',
      'static',
    ],
  }),
  Object.freeze({
    cores: 6,
    extraOwns: [],
    name: 'platejs-test-board-ink',
    partitions: [
      'labs-board',
      'labs-board-react',
      'labs-ink',
      'labs-ink-react',
      'media',
      'upload',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: ['apps/www/src/__tests__/package-integration/docx/'],
    name: 'platejs-test-tables-docs',
    partitions: [
      'docx',
      'docx-core',
      'docx-export',
      'docx-import',
      'docx-paste',
      'math',
      'pagination',
      'pagination-core',
      'pagination-react',
      'table',
      'table-react',
    ],
    shardTask: 'test:shard:tables-docs',
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-ai',
    partitions: [
      'agent',
      'agent-artifacts',
      'agent-canvas',
      'agent-memory',
      'agent-policy',
      'agent-prompt',
      'agent-react',
      'agent-research',
      'agent-runs',
      'agent-starter',
      'ai',
      'ai-react',
      'labs-approvals',
      'labs-citations',
      'labs-explainer',
      'labs-guardrails',
      'labs-mcp-apps',
      'labs-meeting-docs',
      'labs-playbook',
      'labs-prompt-editor',
      'live-block',
      'safety',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-workspace-sync',
    partitions: [
      'authored',
      'authored-react',
      'labs-doc-share',
      'labs-e2ee-vault',
      'labs-workspace',
      'labs-workspace-branch-inbox',
      'labs-workspace-document-tabs',
      'labs-workspace-gitsync',
      'labs-workspace-migrator',
      'labs-workspace-query',
      'labs-workspace-react',
      'labs-workspace-server',
      'labs-workspace-supertags',
      'sync',
      'sync-cloudflare',
      'sync-e2ee',
      'sync-react',
      'sync-server-core',
      'sync-server',
      'workspace-blobs',
      'workspace-core',
      'workspace-fs',
      'workspace-history',
      'workspace-local',
      'workspace-multibuffer',
      'workspace-search',
      'workspace-skeleton',
      'workspace-synced-block',
      'workspace-transclusion',
      'workspace-values',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'platejs-test-features',
    partitions: [
      'callout',
      'column',
      'comments',
      'comments-react',
      'database',
      'database-react',
      'database-records',
      'date',
      'details',
      'dnd',
      'dnd-react',
      'field',
      'field-react',
      'find',
      'footnote',
      'labs-database-automations',
      'labs-deck',
      'labs-doc-audio',
      'labs-emailpress',
      'labs-format-blocks',
      'labs-lint',
      'labs-reference',
      'labs-smart-chip',
      'labs-template',
      'lock',
      'lock-react',
      'mention',
      'non-printing',
      'page-chrome',
      'toc',
    ],
    shardTask: 'test:shard:features',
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
