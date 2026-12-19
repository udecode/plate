import {
  client,
  directory,
  file,
  headless,
  privateDirectory,
  root,
  singletonPartitions,
  ssr,
} from './builders.mjs';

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

export const platejsEntrypointDag = {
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
          'ai/workspace',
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
    'ai/starter': headless(directory('ai/starter', [], [], { edgeSafe: true })),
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
      root(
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
    'e2ee-vault': headless(directory('e2ee-vault', [], [], { edgeSafe: true })),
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
    'smart-chip': headless(directory('smart-chip', [], [], { edgeSafe: true })),
    template: headless(
      directory('template', ['edge-csv'], ['plitejs/template'])
    ),
    history: headless(directory('history', [], ['plitejs/history'])),
    'history/lazy': headless(directory('history/lazy', ['history'], [])),
    calc: headless(directory('calc', [], ['plitejs/calc'], { edgeSafe: true })),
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
    lens: headless(directory('lens', ['core'], [])),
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
    'static/react': ssr(
      directory('static/react', ['authored', 'core'], ['plitejs/react'], {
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
        ['core', 'edge-csv', 'reference', 'workspace/transclusion'],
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
      directory('workspace/diagnostics', [], ['plitejs/workspace/diagnostics'])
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
      directory('workspace/multibuffer', [], ['plitejs/workspace/multibuffer'])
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
    'vnext/authored': headless(
      privateDirectory('vnext/authored', ['vnext/core', 'vnext/sync'], [])
    ),
    'vnext/calc': headless(privateDirectory('vnext/calc', ['vnext/core'], [])),
    'vnext/compiler': headless(
      privateDirectory('vnext/compiler', ['vnext/core'], [])
    ),
    'vnext/core': headless(privateDirectory('vnext/core', [], [])),
    'vnext/diagnostics': headless(
      privateDirectory('vnext/diagnostics', ['vnext/core'], [])
    ),
    'vnext/diff': headless(privateDirectory('vnext/diff', ['vnext/core'], [])),
    'vnext/docx': headless(
      privateDirectory(
        'vnext/docx',
        [
          'vnext/authored',
          'vnext/core',
          'vnext/features/table',
          'vnext/html',
          'vnext/interchange',
        ],
        []
      )
    ),
    'vnext/docx/export': headless(
      privateDirectory('vnext/docx/export', ['vnext/core', 'vnext/docx'], [])
    ),
    'vnext/docx/import': headless(
      privateDirectory('vnext/docx/import', ['vnext/core', 'vnext/docx'], [])
    ),
    'vnext/docx/paste': headless(
      privateDirectory('vnext/docx/paste', ['vnext/core', 'vnext/docx'], [])
    ),
    'vnext/dom': client(privateDirectory('vnext/dom', ['vnext/core'], [])),
    'vnext/features/ai': headless(
      privateDirectory(
        'vnext/features/ai',
        [
          'vnext/authored',
          'vnext/core',
          'vnext/features/ink',
          'vnext/lens',
          'vnext/markdown',
        ],
        []
      )
    ),
    'vnext/features/basic': headless(
      privateDirectory(
        'vnext/features/basic',
        ['vnext/core', 'vnext/interchange'],
        []
      )
    ),
    'vnext/features/board': headless(
      privateDirectory(
        'vnext/features/board',
        ['vnext/core', 'vnext/spatial'],
        []
      )
    ),
    'vnext/features/callout': headless(
      privateDirectory('vnext/features/callout', ['vnext/core'], [])
    ),
    'vnext/features/column': headless(
      privateDirectory('vnext/features/column', ['vnext/core'], [])
    ),
    'vnext/features/comments': headless(
      privateDirectory('vnext/features/comments', ['vnext/core'], [])
    ),
    'vnext/features/database': headless(
      privateDirectory('vnext/features/database', ['vnext/core'], [])
    ),
    'vnext/features/date': headless(
      privateDirectory('vnext/features/date', ['vnext/core'], [])
    ),
    'vnext/features/details': headless(
      privateDirectory('vnext/features/details', ['vnext/core'], [])
    ),
    'vnext/features/dnd': headless(
      privateDirectory(
        'vnext/features/dnd',
        ['vnext/core', 'vnext/features/lock', 'vnext/features/table'],
        []
      )
    ),
    'vnext/features/field': headless(
      privateDirectory(
        'vnext/features/field',
        ['vnext/core', 'vnext/features/lock'],
        []
      )
    ),
    'vnext/features/find': headless(
      privateDirectory(
        'vnext/features/find',
        ['vnext/core', 'vnext/search'],
        []
      )
    ),
    'vnext/features/footnote': headless(
      privateDirectory('vnext/features/footnote', ['vnext/core'], [])
    ),
    'vnext/features/ink': headless(
      privateDirectory('vnext/features/ink', ['vnext/core'], [])
    ),
    'vnext/features/lint': headless(
      privateDirectory(
        'vnext/features/lint',
        ['vnext/core', 'vnext/diagnostics'],
        []
      )
    ),
    'vnext/features/lock': headless(
      privateDirectory('vnext/features/lock', ['vnext/core'], [])
    ),
    'vnext/features/math': headless(
      privateDirectory('vnext/features/math', ['vnext/core'], [])
    ),
    'vnext/features/media': headless(
      privateDirectory(
        'vnext/features/media',
        ['vnext/core', 'vnext/interchange'],
        []
      )
    ),
    'vnext/features/mention': headless(
      privateDirectory('vnext/features/mention', ['vnext/core'], [])
    ),
    'vnext/features/non-printing': headless(
      privateDirectory('vnext/features/non-printing', ['vnext/core'], [])
    ),
    'vnext/features/prompt-editor': headless(
      privateDirectory('vnext/features/prompt-editor', ['vnext/core'], [])
    ),
    'vnext/features/reference': headless(
      privateDirectory('vnext/features/reference', ['vnext/core'], [])
    ),
    'vnext/features/table': headless(
      privateDirectory('vnext/features/table', ['vnext/core'], [])
    ),
    'vnext/features/toc': headless(
      privateDirectory(
        'vnext/features/toc',
        ['vnext/core', 'vnext/outline'],
        []
      )
    ),
    'vnext/features/upload': headless(
      privateDirectory(
        'vnext/features/upload',
        ['vnext/core', 'vnext/interchange'],
        []
      )
    ),
    'vnext/history': headless(
      privateDirectory('vnext/history', ['vnext/core'], [])
    ),
    'vnext/html': headless(
      privateDirectory(
        'vnext/html',
        ['vnext/authored', 'vnext/core', 'vnext/interchange'],
        []
      )
    ),
    'vnext/html/parse5': headless(
      privateDirectory('vnext/html/parse5', ['vnext/html/server'], [])
    ),
    'vnext/html/server': headless(
      privateDirectory('vnext/html/server', ['vnext/html'], [])
    ),
    'vnext/interchange': headless(
      privateDirectory('vnext/interchange', ['vnext/core'], [])
    ),
    'vnext/lens': headless(privateDirectory('vnext/lens', ['vnext/core'], [])),
    'vnext/markdown': headless(
      privateDirectory(
        'vnext/markdown',
        ['vnext/authored', 'vnext/core', 'vnext/interchange'],
        []
      )
    ),
    'vnext/migrations': headless(
      privateDirectory(
        'vnext/migrations',
        ['vnext/core', 'vnext/interchange'],
        []
      )
    ),
    'vnext/outline': headless(
      privateDirectory('vnext/outline', ['vnext/core'], [])
    ),
    'vnext/pagination': headless(
      privateDirectory('vnext/pagination', ['vnext/core'], [])
    ),
    'vnext/react': client(
      privateDirectory('vnext/react', ['vnext/core', 'vnext/dom'], [], {
        peerDependencies: ['react', 'react-dom'],
      })
    ),
    'vnext/search': headless(
      privateDirectory('vnext/search', ['vnext/core'], [])
    ),
    'vnext/spatial': headless(privateDirectory('vnext/spatial', [], [])),
    'vnext/static': headless(
      privateDirectory('vnext/static', ['vnext/core'], [])
    ),
    'vnext/subpaths/ai/react': client(
      privateDirectory(
        'vnext/subpaths/ai/react',
        ['vnext/core', 'vnext/features/ai', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/authored/react': client(
      privateDirectory(
        'vnext/subpaths/authored/react',
        ['vnext/authored', 'vnext/core', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/board/react': client(
      privateDirectory(
        'vnext/subpaths/board/react',
        [
          'vnext/core',
          'vnext/dom',
          'vnext/features/board',
          'vnext/features/upload',
          'vnext/interchange',
          'vnext/spatial',
          'vnext/static',
          'vnext/subpaths/react',
          'vnext/subpaths/root',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/callout/react': client(
      privateDirectory(
        'vnext/subpaths/callout/react',
        ['vnext/features/callout', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/code-block-codemirror/react': client(
      privateDirectory(
        'vnext/subpaths/code-block-codemirror/react',
        ['vnext/dom', 'vnext/react'],
        [],
        {
          peerDependencies: [
            '@codemirror/language',
            '@codemirror/state',
            '@codemirror/view',
            'react',
            'react-dom',
          ],
        }
      )
    ),
    'vnext/subpaths/column/react': client(
      privateDirectory(
        'vnext/subpaths/column/react',
        ['vnext/features/column', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/combobox/react': client(
      privateDirectory(
        'vnext/subpaths/combobox/react',
        ['vnext/core', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/comments/react': client(
      privateDirectory(
        'vnext/subpaths/comments/react',
        ['vnext/core', 'vnext/features/comments', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/context': headless(
      privateDirectory('vnext/subpaths/context', ['vnext/core'], [])
    ),
    'vnext/subpaths/database/react': client(
      privateDirectory(
        'vnext/subpaths/database/react',
        ['vnext/features/database', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/date/react': client(
      privateDirectory(
        'vnext/subpaths/date/react',
        ['vnext/features/date', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/details/react': client(
      privateDirectory(
        'vnext/subpaths/details/react',
        ['vnext/features/details', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/dnd/react': client(
      privateDirectory(
        'vnext/subpaths/dnd/react',
        [
          'vnext/core',
          'vnext/dom',
          'vnext/features/dnd',
          'vnext/features/table',
          'vnext/subpaths/react',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/field/react': client(
      privateDirectory(
        'vnext/subpaths/field/react',
        ['vnext/features/field', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/footnote/react': client(
      privateDirectory(
        'vnext/subpaths/footnote/react',
        [
          'vnext/core',
          'vnext/dom',
          'vnext/features/footnote',
          'vnext/pagination',
          'vnext/subpaths/react',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/format-painter/react': client(
      privateDirectory(
        'vnext/subpaths/format-painter/react',
        ['vnext/core', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/hyperscript': headless(
      privateDirectory('vnext/subpaths/hyperscript', ['vnext/core'], [])
    ),
    'vnext/subpaths/ink/react': client(
      privateDirectory(
        'vnext/subpaths/ink/react',
        [
          'vnext/core',
          'vnext/dom',
          'vnext/features/ink',
          'vnext/subpaths/react',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/lock/react': client(
      privateDirectory(
        'vnext/subpaths/lock/react',
        ['vnext/features/lock', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/markdown': headless(
      privateDirectory('vnext/subpaths/markdown', ['vnext/markdown'], [])
    ),
    'vnext/subpaths/markdown/react': client(
      privateDirectory(
        'vnext/subpaths/markdown/react',
        ['vnext/core', 'vnext/markdown', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/math/react': client(
      privateDirectory(
        'vnext/subpaths/math/react',
        ['vnext/features/math', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/media/react': client(
      privateDirectory(
        'vnext/subpaths/media/react',
        ['vnext/core', 'vnext/features/media', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/mention/react': client(
      privateDirectory(
        'vnext/subpaths/mention/react',
        ['vnext/features/mention', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/non-printing/react': client(
      privateDirectory(
        'vnext/subpaths/non-printing/react',
        ['vnext/core', 'vnext/features/non-printing', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/pagination/react': client(
      privateDirectory(
        'vnext/subpaths/pagination/react',
        [
          'vnext/core',
          'vnext/features/footnote',
          'vnext/pagination',
          'vnext/react',
          'vnext/subpaths/react',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/react': client(
      privateDirectory(
        'vnext/subpaths/react',
        [
          'vnext/core',
          'vnext/dom',
          'vnext/react',
          'vnext/static',
          'vnext/subpaths/root',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/react/virtualized': client(
      privateDirectory(
        'vnext/subpaths/react/virtualized',
        ['vnext/core', 'vnext/dom'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/resizable/react': client(
      privateDirectory(
        'vnext/subpaths/resizable/react',
        ['vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/root': headless(
      privateDirectory(
        'vnext/subpaths/root',
        [
          'vnext/authored',
          'vnext/compiler',
          'vnext/core',
          'vnext/features/basic',
          'vnext/history',
          'vnext/html',
          'vnext/interchange',
          'vnext/lens',
        ],
        []
      )
    ),
    'vnext/subpaths/sync/react': client(
      privateDirectory(
        'vnext/subpaths/sync/react',
        ['vnext/core', 'vnext/subpaths/react', 'vnext/sync'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/tabbable/react': client(
      privateDirectory(
        'vnext/subpaths/tabbable/react',
        ['vnext/core', 'vnext/dom', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/table/react': client(
      privateDirectory(
        'vnext/subpaths/table/react',
        [
          'vnext/core',
          'vnext/dom',
          'vnext/features/table',
          'vnext/subpaths/react',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/telemetry': headless(
      privateDirectory('vnext/subpaths/telemetry', ['vnext/core'], [])
    ),
    'vnext/subpaths/testing': headless(
      privateDirectory(
        'vnext/subpaths/testing',
        ['vnext/core', 'vnext/subpaths/hyperscript'],
        []
      )
    ),
    'vnext/subpaths/toc/react': client(
      privateDirectory(
        'vnext/subpaths/toc/react',
        [
          'vnext/core',
          'vnext/features/details',
          'vnext/features/toc',
          'vnext/outline',
          'vnext/pagination',
          'vnext/subpaths/pagination/react',
          'vnext/subpaths/react',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/upload/react': client(
      privateDirectory(
        'vnext/subpaths/upload/react',
        ['vnext/core', 'vnext/features/upload', 'vnext/subpaths/react'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/subpaths/worker': headless(
      privateDirectory('vnext/subpaths/worker', ['vnext/core'], [])
    ),
    'vnext/subpaths/workspace/react': client(
      privateDirectory(
        'vnext/subpaths/workspace/react',
        ['vnext/core', 'vnext/subpaths/react', 'vnext/workspace'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'vnext/sync': headless(
      privateDirectory('vnext/sync', ['vnext/core', 'vnext/history'], [])
    ),
    'vnext/template': headless(
      privateDirectory('vnext/template', ['vnext/core'], [])
    ),
    'vnext/timeline': headless(
      privateDirectory('vnext/timeline', ['vnext/core'], [])
    ),
    'vnext/workspace': headless(
      privateDirectory(
        'vnext/workspace',
        [
          'vnext/authored',
          'vnext/core',
          'vnext/diagnostics',
          'vnext/interchange',
          'vnext/outline',
          'vnext/search',
        ],
        []
      )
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
      'lens',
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
    static: ['static', 'static/react'],
    vnext: [
      'vnext/authored',
      'vnext/calc',
      'vnext/compiler',
      'vnext/core',
      'vnext/diagnostics',
      'vnext/diff',
      'vnext/docx',
      'vnext/docx/export',
      'vnext/docx/import',
      'vnext/docx/paste',
      'vnext/dom',
      'vnext/features/ai',
      'vnext/features/basic',
      'vnext/features/board',
      'vnext/features/callout',
      'vnext/features/column',
      'vnext/features/comments',
      'vnext/features/database',
      'vnext/features/date',
      'vnext/features/details',
      'vnext/features/dnd',
      'vnext/features/field',
      'vnext/features/find',
      'vnext/features/footnote',
      'vnext/features/ink',
      'vnext/features/lint',
      'vnext/features/lock',
      'vnext/features/math',
      'vnext/features/media',
      'vnext/features/mention',
      'vnext/features/non-printing',
      'vnext/features/prompt-editor',
      'vnext/features/reference',
      'vnext/features/table',
      'vnext/features/toc',
      'vnext/features/upload',
      'vnext/history',
      'vnext/html',
      'vnext/html/parse5',
      'vnext/html/server',
      'vnext/interchange',
      'vnext/lens',
      'vnext/markdown',
      'vnext/migrations',
      'vnext/outline',
      'vnext/pagination',
      'vnext/react',
      'vnext/search',
      'vnext/spatial',
      'vnext/static',
      'vnext/subpaths/ai/react',
      'vnext/subpaths/authored/react',
      'vnext/subpaths/board/react',
      'vnext/subpaths/callout/react',
      'vnext/subpaths/code-block-codemirror/react',
      'vnext/subpaths/column/react',
      'vnext/subpaths/combobox/react',
      'vnext/subpaths/comments/react',
      'vnext/subpaths/context',
      'vnext/subpaths/database/react',
      'vnext/subpaths/date/react',
      'vnext/subpaths/details/react',
      'vnext/subpaths/dnd/react',
      'vnext/subpaths/field/react',
      'vnext/subpaths/footnote/react',
      'vnext/subpaths/format-painter/react',
      'vnext/subpaths/hyperscript',
      'vnext/subpaths/ink/react',
      'vnext/subpaths/lock/react',
      'vnext/subpaths/markdown',
      'vnext/subpaths/markdown/react',
      'vnext/subpaths/math/react',
      'vnext/subpaths/media/react',
      'vnext/subpaths/mention/react',
      'vnext/subpaths/non-printing/react',
      'vnext/subpaths/pagination/react',
      'vnext/subpaths/react',
      'vnext/subpaths/react/virtualized',
      'vnext/subpaths/resizable/react',
      'vnext/subpaths/root',
      'vnext/subpaths/sync/react',
      'vnext/subpaths/tabbable/react',
      'vnext/subpaths/table/react',
      'vnext/subpaths/telemetry',
      'vnext/subpaths/testing',
      'vnext/subpaths/toc/react',
      'vnext/subpaths/upload/react',
      'vnext/subpaths/worker',
      'vnext/subpaths/workspace/react',
      'vnext/sync',
      'vnext/template',
      'vnext/timeline',
      'vnext/workspace',
    ],
    ...singletonPartitions([
      ...Object.keys(rootFeatureDependencies).map((name) => `standard/${name}`),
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
};
