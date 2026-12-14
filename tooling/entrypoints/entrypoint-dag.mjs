import path from 'node:path';

export const entrypointRuntimes = Object.freeze(['headless', 'ssr', 'client']);
const entrypointRuntimeSet = new Set(entrypointRuntimes);

const withRuntime = (runtime) => (entrypoint) => ({
  ...entrypoint,
  runtime,
});

const headless = withRuntime('headless');
const ssr = withRuntime('ssr');
const client = withRuntime('client');

const directory = (
  source,
  dependencies = [],
  externalDependencies = [],
  options = {}
) => ({
  dependencies,
  externalDependencies,
  peerDependencies: [],
  public: true,
  source,
  sourceKind: 'directory',
  ...options,
});

const file = (
  source,
  dependencies = [],
  externalDependencies = [],
  options = {}
) => ({
  dependencies,
  externalDependencies,
  peerDependencies: [],
  public: true,
  source,
  sourceKind: 'file',
  ...options,
});

const root = (dependencies = [], externalDependencies = [], options = {}) => ({
  dependencies,
  externalDependencies,
  peerDependencies: [],
  public: true,
  source: null,
  sourceKind: 'root',
  ...options,
});

const privateDirectory = (
  source,
  dependencies = [],
  externalDependencies = [],
  options = {}
) =>
  directory(source, dependencies, externalDependencies, {
    public: false,
    ...options,
  });

const privateRoot = (
  dependencies = [],
  externalDependencies = [],
  options = {}
) => root(dependencies, externalDependencies, { public: false, ...options });

export const rootFeatureDependencies = Object.freeze({
  'basic-nodes': [],
  'basic-styles': [],
  'code-block': ['dom'],
  indent: ['standard/basic-nodes', 'standard/basic-styles'],
  link: [],
  list: ['standard/basic-nodes', 'standard/basic-styles', 'standard/indent'],
});

export const publicFeatureDependencies = Object.freeze({
  board: [],
  callout: [],
  column: [],
  comments: [],
  database: [],
  date: [],
  details: ['standard/basic-nodes'],
  dnd: ['lock', 'table'],
  upload: ['dom'],
  field: ['lock'],
  find: ['search'],
  footnote: [],
  ink: [],
  lint: ['diagnostics'],
  lock: [],
  media: ['dom'],
  mention: [],
  'non-printing': [],
  'prompt-editor': ['mention'],
  reference: [],
  table: ['authored', 'dom'],
  toc: ['standard/basic-nodes', 'outline', 'pagination'],
});

export const publicFeatureReactEntrypoints = Object.freeze([
  'board',
  'callout',
  'column',
  'comments',
  'database',
  'date',
  'details',
  'dnd',
  'upload',
  'field',
  'footnote',
  'ink',
  'lock',
  'media',
  'mention',
  'non-printing',
  'table',
  'toc',
]);

export const publicReactOnlyEntrypoints = Object.freeze([
  'combobox',
  'format-painter',
  'resizable',
]);

const standardReactDependencies = {
  board: ['dom', 'spatial', 'static'],
  database: ['authored'],
  dnd: ['dom', 'table'],
  'format-painter': ['standard/basic-styles'],
  ink: ['dom'],
  table: ['authored', 'dom'],
  toc: ['outline', 'pagination/react'],
};

const standardReactPeerDependencies = {
  'basic-nodes': ['react'],
  board: ['react', 'react-dom'],
  combobox: ['react'],
  comments: ['react'],
  database: ['react'],
  'format-painter': ['react'],
  ink: ['react'],
  list: ['react'],
  lock: ['react'],
  'non-printing': ['react'],
  resizable: ['react'],
  table: ['react'],
  details: ['react'],
  dnd: ['react'],
  footnote: ['react'],
  toc: ['react'],
};

const rootReactFeatures = [
  'basic-nodes',
  'basic-styles',
  'code-block',
  'indent',
  'link',
  'list',
];

const rootFeatureEntrypoints = Object.fromEntries([
  ...Object.entries(rootFeatureDependencies).map(([name, dependencies]) => [
    `standard/${name}`,
    headless(
      privateDirectory(`features/${name}`, ['core', ...dependencies], [])
    ),
  ]),
  ...rootReactFeatures.map((name) => [
    `standard/${name}/react`,
    client(
      privateDirectory(
        `react/features/${name}`,
        [
          'core',
          'react-core',
          `standard/${name}`,
          ...(standardReactDependencies[name] ?? []),
        ],
        [],
        { peerDependencies: standardReactPeerDependencies[name] ?? [] }
      )
    ),
  ]),
]);

const runtimeProofPeers = Object.freeze({ board: ['media'] });

const runtimeProofPeersOf = (name, suffix) =>
  runtimeProofPeers[name]
    ? {
        runtimeProofPeers: runtimeProofPeers[name].map(
          (peer) => `platejs/${peer}${suffix}`
        ),
      }
    : {};

const publicFeatureEntrypoints = Object.fromEntries([
  ...Object.entries(publicFeatureDependencies).map(([name, dependencies]) => [
    name,
    headless(
      directory(`features/${name}`, ['core', ...dependencies], [], {
        ...runtimeProofPeersOf(name, ''),
        runtimeProof: 'plate-plugin',
      })
    ),
  ]),
  ...publicFeatureReactEntrypoints.map((name) => [
    `${name}/react`,
    client(
      directory(
        `react/features/${name}`,
        [
          'core',
          'react-core',
          name,
          ...(standardReactDependencies[name] ?? []),
        ],
        [],
        {
          peerDependencies: standardReactPeerDependencies[name] ?? [],
          ...runtimeProofPeersOf(name, '/react'),
          runtimeProof: 'plate-plugin-client',
        }
      )
    ),
  ]),
  ...publicReactOnlyEntrypoints.map((name) => [
    `${name}/react`,
    client(
      directory(
        `react/features/${name}`,
        ['core', 'react-core', ...(standardReactDependencies[name] ?? [])],
        [],
        {
          peerDependencies: standardReactPeerDependencies[name] ?? [],
        }
      )
    ),
  ]),
]);

const singletonPartitions = (entrypointNames) =>
  Object.fromEntries(
    entrypointNames.map((entrypointName) => [
      entrypointName.replaceAll('/', '-'),
      [entrypointName],
    ])
  );

export const entrypointDags = {
  platejs: {
    entrypoints: {
      compiler: headless(directory('compiler', ['core'], ['plitejs/compiler'])),
      ai: headless(
        directory(
          'ai',
          [
            'ai/artifacts',
            'authored',
            'comments',
            'context',
            'core',
            'ink',
            'markdown',
            'standard/list',
            'table',
          ],
          [],
          {
            peerDependencies: [],
          }
        )
      ),
      'ai/artifacts': headless(
        directory('ai/artifacts', [], [], { edgeSafe: true })
      ),
      'ai/automations': headless(
        directory('ai/automations', ['edge-cron', 'edge-crypto'], [], {
          edgeSafe: true,
        })
      ),
      'ai/blocks': headless(directory('ai/blocks', [], [], { edgeSafe: true })),
      'ai/canvas': headless(directory('ai/canvas', [], [], { edgeSafe: true })),
      'ai/demo': headless(directory('ai/demo', [], [], { edgeSafe: true })),
      'ai/memory': headless(
        directory('ai/memory', ['edge-crypto'], [], { edgeSafe: true })
      ),
      'ai/policy': headless(directory('ai/policy', [], [], { edgeSafe: true })),
      'ai/prompt': headless(directory('ai/prompt', [], [], { edgeSafe: true })),
      'ai/react': client(
        directory(
          'ai/react',
          [
            'ai',
            'authored',
            'core',
            'ink/react',
            'markdown',
            'prompt-editor',
            'react-core',
            'table',
          ],
          [],
          { peerDependencies: ['react'] }
        )
      ),
      'ai/research': headless(
        directory('ai/research', ['edge-crypto'], [], { edgeSafe: true })
      ),
      'ai/starter': headless(
        directory('ai/starter', [], [], { edgeSafe: true })
      ),
      'ai/workspace': headless(
        directory('ai/workspace', ['edge-cron'], [], { edgeSafe: true })
      ),
      authored: headless(directory('authored', ['core'], ['plitejs/authored'])),
      'authored/react': client(
        directory('react/authored', ['authored', 'core', 'react-core'], [], {
          peerDependencies: ['react'],
          runtimeProof: 'plate-plugin-client',
        })
      ),
      core: headless(
        privateRoot(
          ['dom', 'history', 'interchange'],
          ['plitejs', 'plitejs/compiler', 'plitejs/internal']
        )
      ),
      'code-block/codemirror': client(
        directory('code-block/codemirror', ['react-core'], [], {
          peerDependencies: [
            '@codemirror/language',
            '@codemirror/state',
            '@codemirror/view',
          ],
        })
      ),
      diff: headless(
        directory('diff', [], ['plitejs/diff'], {
          peerDependencies: ['diff-match-patch-ts'],
        })
      ),
      dom: client(directory('dom', [], ['plitejs/dom'])),
      'docx/paste': client(
        directory('docx/paste', ['core', 'docx-html', 'docx-internal'])
      ),
      'docx-internal': headless(
        privateDirectory('docx/internal', [
          'authored',
          'core',
          'edge-zip',
          'page-chrome',
          'pagination',
        ])
      ),
      'docx/export': headless(
        directory(
          'docx/export',
          [
            'authored',
            'standard/basic-nodes',
            'comments',
            'core',
            'docx-internal',
            'page-chrome',
            'pagination',
            'standard/list',
            'table',
          ],
          [],
          {
            peerDependencies: ['katex'],
          }
        )
      ),
      'docx/import': headless(
        directory('docx/import', [
          'authored',
          'comments',
          'core',
          'docx-internal',
          'pagination',
        ])
      ),
      'database/automations': headless(
        directory(
          'features/database/automations',
          ['edge-cron', 'edge-crypto'],
          [],
          {
            edgeSafe: true,
          }
        )
      ),
      'database/records': headless(
        directory(
          'features/database/records',
          ['calc', 'edge-crypto', 'edge-csv', 'edge-zip'],
          [],
          {
            edgeSafe: true,
          }
        )
      ),
      'docx-html': client(privateDirectory('docx/html', ['core'])),
      approvals: headless(directory('approvals', [], [], { edgeSafe: true })),
      citations: headless(directory('citations', [], [], { edgeSafe: true })),
      deck: headless(directory('deck', [], [], { edgeSafe: true })),
      'doc-audio': headless(directory('doc-audio', [], [], { edgeSafe: true })),
      'doc-share': headless(directory('doc-share', [], [], { edgeSafe: true })),
      'e2ee-vault': headless(
        directory('e2ee-vault', [], [], { edgeSafe: true })
      ),
      'edge-cron': headless(
        privateDirectory('internal/edge-cron', [], [], { edgeSafe: true })
      ),
      'edge-crypto': headless(
        privateDirectory('internal/edge-crypto', [], [], { edgeSafe: true })
      ),
      'edge-csv': headless(
        privateDirectory('internal/edge-csv', [], [], { edgeSafe: true })
      ),
      'edge-zip': headless(
        privateDirectory('internal/edge-zip', [], [], { edgeSafe: true })
      ),
      emailpress: headless(directory('emailpress', [], [], { edgeSafe: true })),
      explainer: headless(
        directory('explainer', ['database/records'], [], { edgeSafe: true })
      ),
      'format-blocks': headless(
        directory('format-blocks', [], [], { edgeSafe: true })
      ),
      guardrails: headless(directory('guardrails', [], [], { edgeSafe: true })),
      'mcp-apps': headless(directory('mcp-apps', [], [], { edgeSafe: true })),
      'meeting-docs': headless(
        directory('meeting-docs', [], [], { edgeSafe: true })
      ),
      'page-chrome': headless(
        directory('page-chrome', ['edge-crypto'], ['plitejs/pagination'], {
          edgeSafe: true,
        })
      ),
      playbook: headless(directory('playbook', [], [], { edgeSafe: true })),
      'smart-chip': headless(
        directory('smart-chip', [], [], { edgeSafe: true })
      ),
      template: headless(
        directory('template', ['edge-csv'], ['plitejs/template'])
      ),
      history: headless(directory('history', [], ['plitejs/history'])),
      'history/lazy': headless(directory('history/lazy', ['history'], [])),
      calc: headless(
        directory('calc', [], ['plitejs/calc'], { edgeSafe: true })
      ),
      context: headless(directory('context', [], ['plitejs/context'])),
      diagnostics: headless(
        directory('diagnostics', [], ['plitejs/diagnostics'])
      ),
      outline: headless(directory('outline', [], ['plitejs/outline'])),
      search: headless(directory('search', [], ['plitejs/search'])),
      spatial: headless(directory('spatial', [], ['plitejs/spatial'])),
      telemetry: headless(directory('telemetry', [], ['plitejs/telemetry'])),
      timeline: headless(directory('timeline', [], ['plitejs/timeline'])),
      worker: headless(directory('worker', [], ['plitejs/worker'])),
      html: client(
        directory('html', ['core'], [], {
          runtimeProof: 'plate-plugin-client',
        })
      ),
      'html/parse5': client(directory('html/parse5', ['core'])),
      'html/server': ssr(
        directory('html/server', ['core'], [], {
          peerDependencies: ['linkedom'],
          runtimeProof: 'plate-html-server',
        })
      ),
      hyperscript: headless(
        directory('hyperscript', [], ['plitejs/hyperscript'])
      ),
      interchange: headless(
        directory('interchange', [], ['plitejs/interchange'])
      ),
      markdown: headless(
        directory(
          'markdown',
          ['authored', 'core', 'edge-crypto', 'standard/list', 'workspace/fs'],
          [],
          {
            peerDependencies: ['remark-parse', 'remark-stringify', 'unified'],
          }
        )
      ),
      'markdown/react': client(
        directory('markdown/react', ['core', 'markdown', 'react-core'], [], {
          peerDependencies: ['react'],
        })
      ),
      math: headless(directory('math', ['core'])),
      'math/react': client(
        directory('math/react', ['core', 'math', 'react-core'])
      ),
      migrations: headless(
        directory('migrations', [
          'authored',
          'board',
          'callout',
          'column',
          'core',
          'date',
          'details',
          'dom',
          'footnote',
          'history',
          'math',
          'media',
          'mention',
          'standard/basic-nodes',
          'standard/basic-styles',
          'standard/code-block',
          'standard/indent',
          'standard/link',
          'standard/list',
          'table',
          'toc',
        ])
      ),
      pagination: headless(
        directory('pagination', ['core'], ['plitejs/pagination'])
      ),
      'pagination/react': client(
        directory(
          'pagination/react',
          ['core', 'pagination', 'react-core'],
          ['plitejs/pagination/react'],
          {
            peerDependencies: ['react', 'react-dom'],
            runtimeProof: 'plate-plugin-client',
          }
        )
      ),
      'react-core': client(
        privateDirectory(
          'react',
          ['core', 'dom', 'history', 'static'],
          ['plitejs/react'],
          { peerDependencies: ['react', 'react-dom'] }
        )
      ),
      'react/virtualized': client(
        file('react/virtualized', [], ['plitejs/react/virtualized'], {
          peerDependencies: ['react', 'react-dom'],
        })
      ),
      react: client(
        file('react/index', [
          'react-core',
          'root-shared',
          ...rootReactFeatures.map((name) => `standard/${name}/react`),
        ])
      ),
      root: headless(file('index', ['root-shared'])),
      'root-shared': headless(
        file(
          'root',
          [
            'authored',
            'core',
            ...Object.keys(rootFeatureDependencies).map(
              (name) => `standard/${name}`
            ),
          ],
          [],
          { public: false }
        )
      ),
      static: ssr(
        directory('static', ['authored', 'core'], ['plitejs/react'], {
          peerDependencies: ['react', 'react-dom'],
          runtimeProof: 'plate-static-html',
        })
      ),
      sync: headless(directory('sync', ['core'], ['plitejs/sync'])),
      'sync/local': headless(
        directory('sync/local', ['core'], ['plitejs/sync/local'])
      ),
      'sync/mesh': headless(directory('sync/mesh', [], ['plitejs/sync/mesh'])),
      'sync/server': headless(
        directory('sync/server', [], ['plitejs/sync/server'])
      ),
      'sync/cloudflare': headless(
        directory('sync/cloudflare', [], ['plitejs/sync/cloudflare'])
      ),
      'sync/postgres': headless(
        directory('sync/postgres', [], ['plitejs/sync/postgres'])
      ),
      'sync/react': client(
        directory(
          'sync/react',
          ['core', 'react-core', 'sync'],
          ['plitejs/sync/react'],
          {
            peerDependencies: ['react'],
          }
        )
      ),
      testing: headless(directory('testing', [], ['plitejs/testing'])),
      'testing/sim': headless(
        directory('testing/sim', [], ['plitejs/testing/sim'])
      ),
      workspace: headless(
        directory(
          'workspace',
          ['core', 'edge-csv', 'reference'],
          ['plitejs/workspace']
        )
      ),
      'workspace/blobs': headless(
        directory('workspace/blobs', ['upload'], ['plitejs/workspace/blobs'])
      ),
      'workspace/context': headless(
        directory('workspace/context', [], ['plitejs/workspace/context'])
      ),
      'workspace/diagnostics': headless(
        directory(
          'workspace/diagnostics',
          [],
          ['plitejs/workspace/diagnostics']
        )
      ),
      'workspace/fs': headless(
        directory('workspace/fs', [], ['plitejs/workspace/fs'])
      ),
      'workspace/history': headless(
        directory('workspace/history', [], ['plitejs/workspace/history'])
      ),
      'workspace/local': headless(
        directory('workspace/local', [], ['plitejs/workspace/local'])
      ),
      'workspace/multibuffer': headless(
        directory(
          'workspace/multibuffer',
          [],
          ['plitejs/workspace/multibuffer']
        )
      ),
      'workspace/search': headless(
        directory('workspace/search', [], ['plitejs/workspace/search'])
      ),
      'workspace/skeleton': headless(
        directory('workspace/skeleton', [], ['plitejs/workspace/skeleton'])
      ),
      'workspace/transclusion': headless(
        directory(
          'workspace/transclusion',
          [],
          ['plitejs/workspace/transclusion']
        )
      ),
      'workspace/branch-inbox': headless(
        directory('workspace/branch-inbox', [], [], { edgeSafe: true })
      ),
      'workspace/document-tabs': headless(
        directory('workspace/document-tabs', ['edge-zip'], [], {
          edgeSafe: true,
        })
      ),
      'workspace/gitsync': headless(
        directory('workspace/gitsync', ['edge-crypto'], [], { edgeSafe: true })
      ),
      'workspace/migrator': headless(
        directory(
          'workspace/migrator',
          ['edge-crypto', 'edge-csv', 'edge-zip'],
          [],
          {
            edgeSafe: true,
          }
        )
      ),
      'workspace/query': headless(
        directory('workspace/query', [], ['plitejs/workspace/query'])
      ),
      'workspace/server': headless(
        directory('workspace/server', [], ['plitejs/workspace/server'])
      ),
      'workspace/supertags': headless(
        directory('workspace/supertags', [], [], { edgeSafe: true })
      ),
      'workspace/synced-block': headless(
        directory('workspace/synced-block', [], [], { edgeSafe: true })
      ),
      'workspace/react': client(
        directory(
          'workspace/react',
          ['core', 'react-core', 'workspace'],
          ['plitejs/workspace/react'],
          {
            peerDependencies: ['react'],
          }
        )
      ),
      ...rootFeatureEntrypoints,
      ...publicFeatureEntrypoints,
      'tabbable/react': client(
        directory('tabbable/react', ['core', 'dom', 'react-core'], [], {
          peerDependencies: ['react', 'tabbable'],
        })
      ),
    },
    fallbackEntrypoint: 'core',
    packageRoot: 'packages/platejs',
    sourceMarker: '/packages/platejs/src/',
    taskPartitions: {
      core: ['core'],
      migrations: ['migrations'],
      proxies: [
        'calc',
        'context',
        'diagnostics',
        'diff',
        'dom',
        'history',
        'hyperscript',
        'interchange',
        'outline',
        'search',
        'spatial',
        'telemetry',
        'timeline',
        'worker',
        'workspace/context',
        'workspace/diagnostics',
        'workspace/fs',
        'workspace/history',
        'workspace/local',
        'workspace/multibuffer',
        'workspace/search',
        'workspace/skeleton',
        'workspace/transclusion',
      ],
      pagination: ['pagination'],
      'pagination-react': ['pagination/react'],
      react: ['react'],
      'react-core': ['react-core'],
      'react-virtualized': ['react/virtualized'],
      root: ['root', 'root-shared'],
      static: ['static'],
      ...singletonPartitions([
        ...Object.keys(rootFeatureDependencies).map(
          (name) => `standard/${name}`
        ),
        ...rootReactFeatures.map((name) => `standard/${name}/react`),
        ...Object.keys(publicFeatureDependencies),
        ...publicFeatureReactEntrypoints.map((name) => `${name}/react`),
        ...publicReactOnlyEntrypoints.map((name) => `${name}/react`),
        'ai',
        'ai/artifacts',
        'ai/automations',
        'ai/blocks',
        'ai/canvas',
        'ai/demo',
        'history/lazy',
        'ai/memory',
        'ai/policy',
        'ai/prompt',
        'ai/react',
        'ai/research',
        'ai/starter',
        'ai/workspace',
        'approvals',
        'authored',
        'authored/react',
        'board',
        'board/react',
        'citations',
        'code-block/codemirror',
        'compiler',
        'database/automations',
        'database/records',
        'deck',
        'doc-audio',
        'doc-share',
        'docx/export',
        'docx/import',
        'docx/paste',
        'docx-html',
        'docx-internal',
        'e2ee-vault',
        'edge-cron',
        'edge-crypto',
        'edge-csv',
        'edge-zip',
        'emailpress',
        'explainer',
        'format-blocks',
        'guardrails',
        'html',
        'html/parse5',
        'html/server',
        'markdown',
        'markdown/react',
        'math',
        'math/react',
        'mcp-apps',
        'meeting-docs',
        'page-chrome',
        'playbook',
        'smart-chip',
        'sync',
        'sync/cloudflare',
        'sync/local',
        'sync/mesh',
        'sync/postgres',
        'sync/react',
        'sync/server',
        'tabbable/react',
        'template',
        'testing',
        'testing/sim',
        'workspace',
        'workspace/blobs',
        'workspace/branch-inbox',
        'workspace/document-tabs',
        'workspace/gitsync',
        'workspace/migrator',
        'workspace/query',
        'workspace/react',
        'workspace/server',
        'workspace/supertags',
        'workspace/synced-block',
      ]),
    },
  },
  plitejs: {
    entrypoints: {
      authored: headless(directory('authored', ['root', 'diff'])),
      calc: headless(directory('calc', ['telemetry'], [], { edgeSafe: true })),
      compiler: headless(directory('compiler', ['root'])),
      context: headless(directory('context', ['root'])),
      diagnostics: headless(directory('diagnostics', ['root'])),
      diff: headless(
        directory('diff', ['root'], [], {
          peerDependencies: ['diff-match-patch-ts'],
        })
      ),
      dom: client(directory('dom', ['root'])),
      history: headless(directory('history', ['root'])),
      hyperscript: headless(directory('hyperscript', ['root'])),
      internal: headless(file('internal/index', ['root'])),
      pagination: headless(
        directory('pagination', ['root', 'telemetry'], [], { edgeSafe: true })
      ),
      'pagination/react': client(
        directory(
          'pagination/react',
          ['root', 'pagination', 'react', 'telemetry'],
          [],
          {
            peerDependencies: ['react', 'react-dom'],
          }
        )
      ),
      react: client(
        directory('react', ['root', 'dom', 'timeline'], [], {
          peerDependencies: ['react', 'react-dom'],
        })
      ),
      'react/virtualized': client(
        file(
          'react/virtualized',
          ['root', 'react', 'react-virtualized-core'],
          [],
          {
            peerDependencies: ['react', 'react-dom'],
          }
        )
      ),
      'react-virtualized-core': client(
        privateDirectory('react/virtualized', ['root', 'react'], [], {
          peerDependencies: ['react', 'react-dom'],
        })
      ),
      root: headless(root(['telemetry'], [], { edgeSafe: true })),
      'sync-wire': headless(
        privateDirectory('sync/wire', ['root', 'telemetry'])
      ),
      sync: headless(directory('sync', ['root', 'sync-wire'])),
      'sync/local': headless(
        directory('sync/local', ['root', 'sync-wire', 'telemetry'])
      ),
      'sync/mesh': headless(
        directory('sync/mesh', [
          'root',
          'sync-wire',
          'sync/local',
          'sync/server',
        ])
      ),
      'sync/server': headless(
        directory('sync/server', ['root', 'sync-wire', 'telemetry'])
      ),
      'sync/cloudflare': headless(
        directory('sync/cloudflare', [
          'root',
          'sync-wire',
          'sync/local',
          'sync/server',
        ])
      ),
      'sync/postgres': headless(
        directory('sync/postgres', ['root', 'sync/server'])
      ),
      'sync/react': client(
        directory('sync/react', ['root', 'react', 'sync'], [], {
          peerDependencies: ['react'],
        })
      ),
      telemetry: headless(directory('telemetry', [], [], { edgeSafe: true })),
      'testing-core': headless(privateDirectory('testing/core', ['root'])),
      testing: headless(
        directory('testing', [
          'root',
          'testing-core',
          'hyperscript',
          'authored',
        ])
      ),
      'testing/sim': headless(
        directory('testing/sim', [
          'root',
          'telemetry',
          'testing-core',
          'sync-wire',
          'sync',
          'sync/local',
          'sync/server',
          'workspace',
          'workspace/server',
        ])
      ),
      interchange: headless(directory('interchange', ['root'])),
      outline: headless(directory('outline', ['root'])),
      search: headless(directory('search', ['root', 'telemetry'])),
      spatial: headless(directory('spatial', ['root'])),
      template: headless(
        directory('template', ['root', 'calc', 'interchange'])
      ),
      timeline: headless(directory('timeline', ['root'])),
      worker: headless(directory('worker', ['root', 'sync-wire'])),
      workspace: headless(
        directory('workspace', ['root', 'telemetry', 'sync-wire'])
      ),
      'workspace/blobs': headless(
        directory('workspace/blobs', [
          'root',
          'telemetry',
          'sync-wire',
          'sync/local',
          'workspace',
          'workspace/fs',
        ])
      ),
      'workspace/context': headless(
        directory('workspace/context', [
          'root',
          'context',
          'workspace',
          'workspace/history',
        ])
      ),
      'workspace/diagnostics': headless(
        directory('workspace/diagnostics', [
          'root',
          'diagnostics',
          'workspace',
          'workspace/history',
          'workspace/multibuffer',
        ])
      ),
      'workspace/fs': headless(
        directory('workspace/fs', [
          'root',
          'telemetry',
          'sync-wire',
          'workspace',
        ])
      ),
      'workspace/history': headless(
        directory('workspace/history', [
          'root',
          'context',
          'sync-wire',
          'workspace',
        ])
      ),
      'workspace/local': headless(
        directory('workspace/local', ['root', 'sync-wire', 'workspace'])
      ),
      'workspace/multibuffer': headless(
        directory('workspace/multibuffer', [
          'root',
          'workspace',
          'workspace/history',
        ])
      ),
      'workspace/query': headless(
        directory('workspace/query', ['root', 'sync-wire', 'workspace'])
      ),
      'workspace/search': headless(
        directory('workspace/search', [
          'root',
          'search',
          'workspace',
          'workspace/history',
          'workspace/multibuffer',
          'workspace/skeleton',
        ])
      ),
      'workspace/server': headless(
        directory('workspace/server', ['root', 'workspace', 'sync-wire'])
      ),
      'workspace/skeleton': headless(
        directory('workspace/skeleton', [
          'root',
          'telemetry',
          'sync-wire',
          'workspace',
        ])
      ),
      'workspace/transclusion': headless(
        directory('workspace/transclusion', ['root', 'workspace'])
      ),
      'workspace/react': client(
        directory(
          'workspace/react',
          [
            'root',
            'react',
            'workspace',
            'workspace/query',
            'workspace/skeleton',
            'workspace/transclusion',
            'workspace/multibuffer',
            'diagnostics',
          ],
          [],
          {
            peerDependencies: ['react'],
          }
        )
      ),
    },
    packageRoot: 'packages/plitejs',
    sourceMarker: '/packages/plitejs/src/',
    taskPartitions: {
      authored: ['authored'],
      calc: ['calc'],
      context: ['context'],
      core: ['compiler', 'internal', 'root'],
      diagnostics: ['diagnostics'],
      diff: ['diff'],
      dom: ['dom'],
      history: ['history'],
      interchange: ['interchange'],
      outline: ['outline'],
      pagination: ['pagination'],
      'pagination-react': ['pagination/react'],
      react: ['react'],
      'react-virtualized': ['react/virtualized', 'react-virtualized-core'],
      search: ['search'],
      spatial: ['spatial'],
      template: ['template'],
      sync: [
        'sync-wire',
        'sync',
        'sync/local',
        'sync/mesh',
        'sync/server',
        'sync/cloudflare',
        'sync/postgres',
        'sync/react',
      ],
      telemetry: ['telemetry'],
      testing: ['hyperscript', 'testing-core', 'testing'],
      'testing-sim': ['testing/sim'],
      timeline: ['timeline'],
      worker: ['worker'],
      workspace: [
        'workspace',
        'workspace/blobs',
        'workspace/context',
        'workspace/diagnostics',
        'workspace/fs',
        'workspace/history',
        'workspace/local',
        'workspace/multibuffer',
        'workspace/query',
        'workspace/search',
        'workspace/server',
        'workspace/skeleton',
        'workspace/transclusion',
        'workspace/react',
      ],
    },
  },
  '@platejs/test': {
    entrypoints: {
      device: headless(
        privateDirectory('device', ['playwright', 'root'], [], {
          peerDependencies: ['@playwright/test'],
        })
      ),
      playwright: headless(
        directory('playwright', ['root'], ['platejs', 'platejs/testing'], {
          peerDependencies: ['@playwright/test'],
        })
      ),
      react: client(
        directory('react', [], ['platejs/react'], {
          peerDependencies: ['@testing-library/react', 'react', 'react-dom'],
        })
      ),
      root: headless(
        root([], ['platejs', 'platejs/compiler', 'platejs/testing'])
      ),
    },
    packageRoot: 'packages/test',
    sourceMarker: '/packages/test/src/',
    taskPartitions: {
      device: ['device'],
      playwright: ['playwright'],
      react: ['react'],
      root: ['root'],
    },
  },
};

const sourceExtension = /\.(?:[cm]?[jt]sx?)$/u;

export const normalizePath = (value) => value.replaceAll('\\', '/');

export const normalizeSourcePath = (value) =>
  normalizePath(value).replace(sourceExtension, '');

export const dependencyName = (specifier) =>
  specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];

const isWithinSourceRoot = (relativePath) =>
  relativePath !== '..' && !relativePath.startsWith('../');

export const assertEntrypointDags = (dags = entrypointDags) => {
  const runtimeProofs = {
    client: new Set(['plate-plugin-client']),
    headless: new Set(['plate-plugin']),
    ssr: new Set(['plate-html-server', 'plate-static-html']),
  };

  for (const [packageName, definition] of Object.entries(dags)) {
    const { entrypoints } = definition;

    if (!entrypoints.root || entrypoints.root.public === false) {
      throw new Error(`${packageName} must define one root entrypoint.`);
    }

    const taskSlugs = new Set();
    const partitionedEntrypoints = new Set();

    for (const [entrypointName, entrypoint] of Object.entries(entrypoints)) {
      const taskSlug = entrypointTaskSlug(entrypointName);

      if (!entrypointRuntimeSet.has(entrypoint.runtime)) {
        throw new Error(
          `${packageName}/${entrypointName} must declare runtime as ${entrypointRuntimes.join(
            ', '
          )}.`
        );
      }
      if (
        entrypoint.public !== false &&
        entrypoint.runtime === 'ssr' &&
        (typeof entrypoint.runtimeProof !== 'string' ||
          entrypoint.runtimeProof.length === 0)
      ) {
        throw new Error(
          `${packageName}/${entrypointName} must declare an SSR runtime proof.`
        );
      }
      if (
        entrypoint.runtimeProof !== undefined &&
        !runtimeProofs[entrypoint.runtime].has(entrypoint.runtimeProof)
      ) {
        throw new Error(
          `${packageName}/${entrypointName} declares unknown ${entrypoint.runtime} runtime proof ${entrypoint.runtimeProof}.`
        );
      }

      if (taskSlugs.has(taskSlug)) {
        throw new Error(
          `${packageName} entrypoint task slug ${taskSlug} is ambiguous.`
        );
      }
      taskSlugs.add(taskSlug);

      for (const dependency of entrypoint.dependencies) {
        if (!(dependency in entrypoints)) {
          throw new Error(
            `${packageName}/${entrypointName} references unknown entrypoint ${dependency}.`
          );
        }
        if (
          entrypoint.edgeSafe === true &&
          entrypoints[dependency].edgeSafe !== true
        ) {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and cannot depend on non-edgeSafe entrypoint ${dependency}.`
          );
        }
      }

      if (entrypoint.edgeSafe === true) {
        if (entrypoint.runtime !== 'headless') {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and must declare runtime "headless".`
          );
        }
        for (const dependency of entrypoint.externalDependencies) {
          const target = resolvePublicEntrypoint(dependency, dags);
          const targetEntrypoint = target
            ? dags[target.packageName]?.entrypoints[target.entrypointName]
            : undefined;

          if (!target || targetEntrypoint?.edgeSafe !== true) {
            throw new Error(
              `${packageName}/${entrypointName} is edgeSafe and cannot declare non-edgeSafe externalDependency ${dependency}.`
            );
          }
        }
        if ((entrypoint.peerDependencies ?? []).length > 0) {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and cannot declare peerDependencies.`
          );
        }
      }

      for (const dependency of entrypoint.externalDependencies) {
        const target = resolvePublicEntrypoint(dependency, dags);

        if (!target || target.packageName === packageName) {
          throw new Error(
            `${packageName}/${entrypointName} references invalid external entrypoint ${dependency}.`
          );
        }
      }

      for (const dependency of entrypoint.peerDependencies ?? []) {
        if (
          typeof dependency !== 'string' ||
          dependency.length === 0 ||
          dependency.includes('/') !== dependency.startsWith('@')
        ) {
          throw new Error(
            `${packageName}/${entrypointName} references invalid peer dependency ${String(
              dependency
            )}.`
          );
        }
      }
    }

    for (const [partitionName, partitionEntrypoints] of Object.entries(
      definition.taskPartitions
    )) {
      if (partitionEntrypoints.length === 0) {
        throw new Error(
          `${packageName}/${partitionName} task partition is empty.`
        );
      }

      for (const entrypointName of partitionEntrypoints) {
        if (!(entrypointName in entrypoints)) {
          throw new Error(
            `${packageName}/${partitionName} task partition references unknown entrypoint ${entrypointName}.`
          );
        }
        if (partitionedEntrypoints.has(entrypointName)) {
          throw new Error(
            `${packageName}/${entrypointName} belongs to multiple task partitions.`
          );
        }
        partitionedEntrypoints.add(entrypointName);
      }
    }

    for (const entrypointName of Object.keys(entrypoints)) {
      if (!partitionedEntrypoints.has(entrypointName)) {
        throw new Error(
          `${packageName}/${entrypointName} has no task partition.`
        );
      }
    }
  }

  const visiting = new Set();
  const visited = new Set();
  const visit = (packageName, entrypointName) => {
    const nodeId = `${packageName}/${entrypointName}`;

    if (visiting.has(nodeId)) {
      throw new Error(
        `Entrypoint dependencies contain a cycle through ${nodeId}.`
      );
    }
    if (visited.has(nodeId)) return;

    visiting.add(nodeId);

    const entrypoint = dags[packageName].entrypoints[entrypointName];

    for (const dependency of entrypoint.dependencies) {
      visit(packageName, dependency);
    }
    for (const dependency of entrypoint.externalDependencies) {
      const target = resolvePublicEntrypoint(dependency, dags);

      visit(target.packageName, target.entrypointName);
    }

    visiting.delete(nodeId);
    visited.add(nodeId);
  };

  for (const [packageName, definition] of Object.entries(dags)) {
    for (const entrypointName of Object.keys(definition.entrypoints)) {
      visit(packageName, entrypointName);
    }
  }
};

export const entrypointTaskSlug = (entrypointName) =>
  entrypointName.replaceAll('/', '-');

export const partitionSourceHashTask = (partitionName) =>
  `source-hash:partition:${partitionName}`;

export const entrypointTaskPartition = (packageName, entrypointName) => {
  const partition = Object.entries(
    entrypointDags[packageName].taskPartitions
  ).find(([, entrypoints]) => entrypoints.includes(entrypointName))?.[0];

  if (!partition) {
    throw new Error(`${packageName}/${entrypointName} has no task partition.`);
  }

  return partition;
};

export const findPackageSource = (filename) => {
  const normalizedFilename = normalizeSourcePath(filename);

  for (const [packageName, definition] of Object.entries(entrypointDags)) {
    const markerIndex = normalizedFilename.lastIndexOf(definition.sourceMarker);

    if (markerIndex === -1) continue;

    return {
      definition,
      packageName,
      relativePath: normalizedFilename.slice(
        markerIndex + definition.sourceMarker.length
      ),
      sourceRoot: normalizedFilename.slice(
        0,
        markerIndex + definition.sourceMarker.length - 1
      ),
    };
  }

  return null;
};

export const classifyEntrypoint = (definition, relativePath) => {
  const normalizedRelativePath = normalizeSourcePath(relativePath);
  const ownedEntrypoints = Object.entries(definition.entrypoints)
    .filter(([, entrypoint]) => entrypoint.sourceKind !== 'root')
    .toSorted(
      ([, left], [, right]) => right.source.length - left.source.length
    );

  for (const [entrypointName, entrypoint] of ownedEntrypoints) {
    if (
      entrypoint.sourceKind === 'file' &&
      (normalizedRelativePath === entrypoint.source ||
        `${normalizedRelativePath}/index` === entrypoint.source)
    ) {
      return entrypointName;
    }

    if (
      entrypoint.sourceKind === 'directory' &&
      (normalizedRelativePath === entrypoint.source ||
        normalizedRelativePath.startsWith(`${entrypoint.source}/`))
    ) {
      return entrypointName;
    }
  }

  return definition.fallbackEntrypoint ?? 'root';
};

const isEntrypointEntry = (entrypoint, relativePath) => {
  const entry =
    entrypoint.sourceKind === 'root'
      ? 'index'
      : entrypoint.sourceKind === 'file'
        ? entrypoint.source
        : `${entrypoint.source}/index`;

  return [relativePath, path.posix.join(relativePath, 'index')].includes(entry);
};

export const resolveEntrypointEdge = (filename, importSource) => {
  const packageSource = findPackageSource(filename);

  if (!packageSource) return null;

  if (!importSource.startsWith('.')) {
    const target = resolvePublicEntrypoint(importSource);

    if (!target) {
      const peerDependency = dependencyName(importSource);
      const modeledPeers = new Set(
        Object.values(packageSource.definition.entrypoints).flatMap(
          (entrypoint) => entrypoint.peerDependencies ?? []
        )
      );

      if (!modeledPeers.has(peerDependency)) return null;

      return {
        definition: packageSource.definition,
        escapedSourceRoot: false,
        from: classifyEntrypoint(
          packageSource.definition,
          packageSource.relativePath
        ),
        packageName: packageSource.packageName,
        peerImport: true,
        publicImport: false,
        to: peerDependency,
        toPackageName: null,
      };
    }

    return {
      definition: packageSource.definition,
      escapedSourceRoot: false,
      from: classifyEntrypoint(
        packageSource.definition,
        packageSource.relativePath
      ),
      packageName: packageSource.packageName,
      peerImport: false,
      publicImport: true,
      to: target.entrypointName,
      toEntry: true,
      toPackageName: target.packageName,
    };
  }

  const resolvedTarget = normalizeSourcePath(
    path.resolve(path.dirname(filename), importSource)
  );
  const targetRelativePath = path.posix.relative(
    packageSource.sourceRoot,
    resolvedTarget
  );
  const from = classifyEntrypoint(
    packageSource.definition,
    packageSource.relativePath
  );

  if (!isWithinSourceRoot(targetRelativePath)) {
    return {
      definition: packageSource.definition,
      escapedSourceRoot: true,
      from,
      packageName: packageSource.packageName,
      publicImport: false,
      to: null,
      toPackageName: packageSource.packageName,
    };
  }

  const to = classifyEntrypoint(packageSource.definition, targetRelativePath);

  return {
    definition: packageSource.definition,
    escapedSourceRoot: false,
    from,
    packageName: packageSource.packageName,
    peerImport: false,
    publicImport: false,
    to,
    toEntry:
      targetRelativePath !== packageSource.relativePath &&
      isEntrypointEntry(
        packageSource.definition.entrypoints[to],
        targetRelativePath
      ),
    toPackageName: packageSource.packageName,
  };
};

export const resolvePublicEntrypoint = (specifier, dags = entrypointDags) => {
  for (const [packageName, definition] of Object.entries(dags)) {
    if (specifier === packageName) {
      return { entrypointName: 'root', packageName };
    }
    if (!specifier.startsWith(`${packageName}/`)) continue;

    const entrypointName = specifier.slice(packageName.length + 1);

    if (
      entrypointName in definition.entrypoints &&
      definition.entrypoints[entrypointName].public !== false
    ) {
      return { entrypointName, packageName };
    }
  }

  return null;
};

export const getPublicEntrypointRuntimeRows = (dags = entrypointDags) =>
  Object.entries(dags)
    .flatMap(([packageName, definition]) =>
      Object.entries(definition.entrypoints)
        .filter(([, entrypoint]) => entrypoint.public !== false)
        .map(([entrypointName, entrypoint]) => ({
          edgeSafe: entrypoint.edgeSafe === true,
          entrypointName,
          packageName,
          runtime: entrypoint.runtime,
          runtimeProof: entrypoint.runtimeProof,
          runtimeProofPeers: entrypoint.runtimeProofPeers ?? [],
          specifier:
            entrypointName === 'root'
              ? packageName
              : `${packageName}/${entrypointName}`,
        }))
    )
    .sort((left, right) => left.specifier.localeCompare(right.specifier, 'en'));

assertEntrypointDags();
