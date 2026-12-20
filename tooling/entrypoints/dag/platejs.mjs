import {
  client,
  directory,
  headless,
  privateDirectory,
  root,
  singletonPartitions,
  ssr,
} from './builders.mjs';

export const rootFeatureDependencies = Object.freeze({
  'basic-nodes': [],
  'basic-styles': [],
  'code-block': [],
  indent: [],
  link: [],
  list: [],
});
export const publicFeatureDependencies = Object.freeze({
  board: [],
  callout: [],
  column: [],
  comments: [],
  database: [],
  date: [],
  details: [],
  dnd: [],
  field: [],
  find: [],
  footnote: [],
  ink: [],
  lint: [],
  lock: [],
  media: [],
  mention: [],
  'non-printing': [],
  'prompt-editor': [],
  reference: [],
  table: [],
  toc: [],
  upload: [],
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
  'field',
  'footnote',
  'ink',
  'lock',
  'media',
  'mention',
  'non-printing',
  'table',
  'toc',
  'upload',
]);
export const publicReactOnlyEntrypoints = Object.freeze([
  'combobox',
  'format-painter',
  'resizable',
]);

export const platejsEntrypointDag = {
  entrypoints: {
    ai: headless(
      directory(
        'features/ai',
        ['authored', 'core', 'ink', 'lens', 'markdown-core', 'view'],
        []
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
        'subpaths/ai/react',
        ['ai', 'core', 'dom', 'react', 'view'],
        [],
        {
          peerDependencies: ['react', 'react-dom'],
        }
      )
    ),
    'ai/research': headless(
      directory('ai/research', ['edge-crypto'], [], { edgeSafe: true })
    ),
    'ai/starter': headless(directory('ai/starter', [], [], { edgeSafe: true })),
    'ai/workspace': headless(
      directory('ai/workspace', ['edge-cron'], [], { edgeSafe: true })
    ),
    approvals: headless(directory('approvals', [], [], { edgeSafe: true })),
    authored: headless(directory('authored', ['core', 'sync', 'view'], [])),
    'authored/react': client(
      directory('subpaths/authored/react', ['authored', 'core', 'react'], [], {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      })
    ),
    board: headless(
      directory('features/board', ['core', 'spatial'], [], {
        runtimeProof: 'plate-plugin',
        runtimeProofPeers: ['platejs/media'],
      })
    ),
    'board/react': client(
      directory(
        'subpaths/board/react',
        [
          'board',
          'core',
          'dom',
          'react',
          'react-core',
          'root',
          'spatial',
          'static',
          'upload',
        ],
        [],
        {
          peerDependencies: ['react', 'react-dom'],
          runtimeProof: 'plate-plugin-client',
          runtimeProofPeers: ['platejs/media/react'],
        }
      )
    ),
    calc: headless(directory('calc', ['core'], [], { edgeSafe: true })),
    callout: headless(
      directory('features/callout', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'callout/react': client(
      directory('subpaths/callout/react', ['callout', 'react'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    citations: headless(directory('citations', [], [], { edgeSafe: true })),
    'code-block/codemirror': client(
      directory(
        'subpaths/code-block-codemirror/react',
        ['dom', 'react-core'],
        [],
        {
          peerDependencies: [
            '@codemirror/language',
            '@codemirror/state',
            '@codemirror/view',
          ],
        }
      )
    ),
    column: headless(
      directory('features/column', ['core', 'features-basic'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'column/react': client(
      directory('subpaths/column/react', ['column', 'react'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    'combobox/react': client(
      directory('subpaths/combobox/react', ['core', 'react'], [], {
        peerDependencies: ['react'],
      })
    ),
    comments: headless(
      directory('features/comments', ['core', 'lens'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'comments/react': client(
      directory('subpaths/comments/react', ['comments', 'core', 'react'], [], {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      })
    ),
    compiler: headless(directory('compiler', ['core'], [])),
    context: headless(directory('subpaths/context', ['core'], [])),
    core: headless(directory('core', [], [], { edgeSafe: true })),
    database: headless(
      directory('features/database', ['core', 'history'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'database/automations': headless(
      directory(
        'features/database/automations',
        ['edge-cron', 'edge-crypto'],
        [],
        { edgeSafe: true }
      )
    ),
    'database/react': client(
      directory('subpaths/database/react', ['database', 'react'], [], {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      })
    ),
    'database/records': headless(
      directory(
        'features/database/records',
        ['calc', 'edge-crypto', 'edge-csv', 'edge-zip'],
        [],
        { edgeSafe: true }
      )
    ),
    date: headless(
      directory('features/date', ['core'], [], { runtimeProof: 'plate-plugin' })
    ),
    'date/react': client(
      directory('subpaths/date/react', ['date', 'react'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    deck: headless(directory('deck', [], [], { edgeSafe: true })),
    details: headless(
      directory('features/details', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'details/react': client(
      directory('subpaths/details/react', ['details', 'react'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    diagnostics: headless(directory('diagnostics', ['core'], [])),
    diff: headless(directory('diff', ['core'], [])),
    dnd: headless(
      directory(
        'features/dnd',
        ['core', 'dom', 'html', 'lock', 'table', 'view'],
        [],
        {
          runtimeProof: 'plate-plugin',
        }
      )
    ),
    'dnd/react': client(
      directory(
        'subpaths/dnd/react',
        ['core', 'dnd', 'dom', 'react', 'table'],
        [],
        { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
      )
    ),
    'doc-audio': headless(directory('doc-audio', [], [], { edgeSafe: true })),
    'doc-share': headless(directory('doc-share', [], [], { edgeSafe: true })),
    'docx-core': headless(
      privateDirectory(
        'docx',
        [
          'authored',
          'comments',
          'core',
          'edge-zip',
          'html',
          'interchange',
          'page-chrome',
          'pagination',
          'table',
          'view',
        ],
        []
      )
    ),
    'docx/export': headless(
      directory(
        'docx/export',
        [
          'authored',
          'comments',
          'core',
          'docx-core',
          'page-chrome',
          'pagination',
          'table',
        ],
        [],
        { peerDependencies: ['katex'] }
      )
    ),
    'docx/import': headless(
      directory(
        'docx/import',
        [
          'authored',
          'comments',
          'core',
          'docx-core',
          'page-chrome',
          'pagination',
          'table',
        ],
        []
      )
    ),
    'docx/paste': client(directory('docx/paste', ['core', 'docx-core'], [])),
    dom: client(directory('dom', ['core', 'view'], [])),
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
    'features-basic': headless(
      privateDirectory('features/basic', ['core', 'dom'], [])
    ),
    field: headless(
      directory('features/field', ['core', 'lock'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'field/react': client(
      directory('subpaths/field/react', ['field', 'react'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    find: headless(
      directory('features/find', ['core', 'search'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    footnote: headless(
      directory('features/footnote', ['core', 'view'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'footnote/react': client(
      directory(
        'subpaths/footnote/react',
        ['core', 'dom', 'footnote', 'pagination', 'react'],
        [],
        { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
      )
    ),
    'format-blocks': headless(
      directory('format-blocks', [], [], { edgeSafe: true })
    ),
    'format-painter/react': client(
      directory('subpaths/format-painter/react', ['core', 'react'], [], {
        peerDependencies: ['react'],
      })
    ),
    guardrails: headless(directory('guardrails', [], [], { edgeSafe: true })),
    history: headless(directory('history', ['core'], [])),
    'history/lazy': headless(directory('history/lazy', ['history'], [])),
    html: client(
      directory('html', ['authored', 'core', 'dom'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    'html/parse5': client(directory('html/parse5', ['html/server'], [])),
    'html/server': ssr(
      directory('html/server', ['html'], [], {
        runtimeProof: 'plate-html-server',
      })
    ),
    hyperscript: headless(directory('subpaths/hyperscript', ['core'], [])),
    ink: headless(
      directory('features/ink', ['core', 'view'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'ink/react': client(
      directory('subpaths/ink/react', ['core', 'dom', 'ink', 'react'], [], {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      })
    ),
    interchange: headless(directory('interchange', ['core', 'lens'], [])),
    lens: headless(directory('lens', ['core', 'view'], [])),
    lint: headless(
      directory('features/lint', ['core'], [], { runtimeProof: 'plate-plugin' })
    ),
    lock: headless(
      directory('features/lock', ['core'], [], { runtimeProof: 'plate-plugin' })
    ),
    'lock/react': client(
      directory('subpaths/lock/react', ['lock', 'react'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    markdown: headless(directory('subpaths/markdown', ['markdown-core'], [])),
    'markdown-core': headless(
      privateDirectory('markdown', ['authored', 'core', 'interchange'], [], {
        peerDependencies: ['remark-parse', 'remark-stringify', 'unified'],
      })
    ),
    'markdown/react': client(
      directory(
        'subpaths/markdown/react',
        ['core', 'markdown-core', 'react'],
        [],
        { peerDependencies: ['react'] }
      )
    ),
    math: headless(directory('features/math', ['core'], [])),
    'math/react': client(
      directory('subpaths/math/react', ['math', 'react'], [])
    ),
    'mcp-apps': headless(directory('mcp-apps', [], [], { edgeSafe: true })),
    media: headless(
      directory('features/media', ['core', 'interchange', 'view'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'media/react': client(
      directory('subpaths/media/react', ['core', 'media', 'react'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    'meeting-docs': headless(
      directory('meeting-docs', [], [], { edgeSafe: true })
    ),
    mention: headless(
      directory('features/mention', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'mention/react': client(
      directory('subpaths/mention/react', ['mention', 'react'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    migrations: headless(directory('migrations', ['core', 'interchange'], [])),
    'non-printing': headless(
      directory('features/non-printing', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'non-printing/react': client(
      directory(
        'subpaths/non-printing/react',
        ['core', 'non-printing', 'react'],
        [],
        { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
      )
    ),
    outline: headless(directory('outline', ['core'], [])),
    'page-chrome': headless(
      directory('page-chrome', ['edge-crypto', 'pagination'], [], {
        edgeSafe: true,
      })
    ),
    pagination: headless(
      directory('pagination', ['core'], [], { edgeSafe: true })
    ),
    'pagination/react': client(
      directory(
        'subpaths/pagination/react',
        ['core', 'dom', 'footnote', 'pagination', 'react', 'react-core'],
        [],
        { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
      )
    ),
    playbook: headless(directory('playbook', [], [], { edgeSafe: true })),
    'prompt-editor': headless(
      directory('features/prompt-editor', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    react: client(
      directory(
        'subpaths/react',
        ['core', 'dom', 'react-core', 'root', 'static', 'view'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'react-core': client(
      privateDirectory('react', ['core', 'dom', 'view'], [], {
        peerDependencies: ['react', 'react-dom'],
      })
    ),
    'react/virtualized': client(
      directory('subpaths/react/virtualized', ['core', 'dom'], [], {
        peerDependencies: ['react'],
      })
    ),
    reference: headless(
      directory('features/reference', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'resizable/react': client(
      directory('subpaths/resizable/react', ['react'], [], {
        peerDependencies: ['react'],
      })
    ),
    root: headless(
      root(
        [
          'authored',
          'compiler',
          'core',
          'features-basic',
          'history',
          'html',
          'interchange',
          'lens',
          'view',
        ],
        []
      )
    ),
    search: headless(directory('search', ['core'], [])),
    'smart-chip': headless(directory('smart-chip', [], [], { edgeSafe: true })),
    spatial: headless(directory('spatial', [], [])),
    static: ssr(
      directory('static', ['core'], [], { runtimeProof: 'plate-static-html' })
    ),
    sync: headless(directory('sync', ['core', 'history'], [])),
    'sync/cloudflare': headless(
      directory(
        'sync/cloudflare',
        ['core', 'migrations', 'sync', 'sync/local', 'sync/server'],
        []
      )
    ),
    'sync/local': headless(directory('sync/local', ['core', 'sync'], [])),
    'sync/mesh': headless(directory('sync/mesh', ['sync'], [])),
    'sync/postgres': headless(
      directory('sync/postgres', ['core', 'sync', 'sync/server'], [])
    ),
    'sync/react': client(
      directory('subpaths/sync/react', ['core', 'dom', 'react', 'sync'], [], {
        peerDependencies: ['react'],
      })
    ),
    'sync/server': headless(
      directory('sync/server', ['core', 'sync', 'sync/local'], [])
    ),
    'tabbable/react': client(
      directory('subpaths/tabbable/react', ['core', 'dom', 'react'], [], {
        peerDependencies: ['react'],
      })
    ),
    table: headless(
      directory('features/table', ['core', 'dom'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'table/react': client(
      directory('subpaths/table/react', ['core', 'dom', 'react', 'table'], [], {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      })
    ),
    template: headless(directory('template', ['core'], [])),
    testing: headless(
      directory(
        'subpaths/testing',
        ['core', 'hyperscript', 'testing-browser'],
        []
      )
    ),
    'testing-browser': client(privateDirectory('testing', ['core', 'dom'], [])),
    'testing/sim': headless(directory('subpaths/testing/sim', [], [])),
    timeline: headless(directory('timeline', ['core'], [])),
    toc: headless(
      directory('features/toc', ['core', 'outline', 'view'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'toc/react': client(
      directory(
        'subpaths/toc/react',
        [
          'core',
          'details',
          'outline',
          'pagination',
          'pagination/react',
          'react',
          'toc',
        ],
        [],
        { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
      )
    ),
    upload: headless(
      directory('features/upload', ['core', 'dom', 'interchange', 'view'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'upload/react': client(
      directory('subpaths/upload/react', ['core', 'react', 'upload'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    view: headless(privateDirectory('view', ['core'], [], { edgeSafe: true })),
    workspace: headless(
      directory(
        'subpaths/workspace',
        [
          'core',
          'edge-csv',
          'root',
          'workspace-core',
          'workspace/transclusion',
        ],
        []
      )
    ),
    'workspace-core': headless(
      privateDirectory(
        'workspace',
        ['authored', 'core', 'interchange', 'lens', 'workspace/blobs'],
        []
      )
    ),
    'workspace/blobs': headless(directory('workspace/blobs', [], [])),
    'workspace/branch-inbox': headless(
      directory('workspace/branch-inbox', [], [], { edgeSafe: true })
    ),
    'workspace/context': headless(
      directory('workspace/context', ['workspace-core'], [])
    ),
    'workspace/diagnostics': headless(
      directory('workspace/diagnostics', ['diagnostics'], [])
    ),
    'workspace/document-tabs': headless(
      directory('workspace/document-tabs', ['edge-zip'], [], { edgeSafe: true })
    ),
    'workspace/fs': headless(
      directory(
        'workspace/fs',
        ['core', 'workspace-core', 'workspace/blobs'],
        []
      )
    ),
    'workspace/gitsync': headless(
      directory('workspace/gitsync', ['edge-crypto'], [], { edgeSafe: true })
    ),
    'workspace/history': headless(
      directory('workspace/history', ['core', 'workspace-core'], [])
    ),
    'workspace/local': headless(
      directory('workspace/local', ['core', 'workspace-core'], [])
    ),
    'workspace/migrator': headless(
      directory(
        'workspace/migrator',
        ['edge-crypto', 'edge-csv', 'edge-zip'],
        [],
        { edgeSafe: true }
      )
    ),
    'workspace/multibuffer': headless(
      directory(
        'workspace/multibuffer',
        ['core', 'workspace-core', 'workspace/history'],
        []
      )
    ),
    'workspace/query': headless(
      directory('workspace/query', ['core', 'lens', 'workspace-core'], [])
    ),
    'workspace/react': client(
      directory(
        'subpaths/workspace/react',
        [
          'core',
          'react',
          'root',
          'workspace',
          'workspace-core',
          'workspace/multibuffer',
          'workspace/transclusion',
        ],
        [],
        { peerDependencies: ['react'] }
      )
    ),
    'workspace/search': headless(
      directory(
        'workspace/search',
        [
          'search',
          'workspace-core',
          'workspace/multibuffer',
          'workspace/query',
        ],
        []
      )
    ),
    'workspace/server': headless(
      directory('workspace/server', ['core', 'lens', 'workspace-core'], [])
    ),
    'workspace/skeleton': headless(
      directory('workspace/skeleton', ['core', 'outline'], [])
    ),
    'workspace/supertags': headless(
      directory('workspace/supertags', [], [], { edgeSafe: true })
    ),
    'workspace/synced-block': headless(
      directory('workspace/synced-block', [], [], { edgeSafe: true })
    ),
    'workspace/transclusion': headless(
      directory('workspace/transclusion', ['core', 'workspace-core'], [])
    ),
  },
  fallbackEntrypoint: 'root',
  packageRoot: 'packages/platejs',
  sourceMarker: '/packages/platejs/src/',
  // Keep the headless codecs in the same composite project as their core types.
  sourceOwners: {
    'framework/editor-api': 'core',
    'html/core-html': 'core',
    'html/html-dom.internal': 'core',
    'html/html-inline-style': 'core',
    'html/html-parse': 'core',
    'html/html-scan': 'core',
  },
  taskPartitions: singletonPartitions([
    'ai',
    'ai/artifacts',
    'ai/automations',
    'ai/blocks',
    'ai/canvas',
    'ai/demo',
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
    'calc',
    'callout',
    'callout/react',
    'citations',
    'code-block/codemirror',
    'column',
    'column/react',
    'combobox/react',
    'comments',
    'comments/react',
    'compiler',
    'context',
    'core',
    'database',
    'database/automations',
    'database/react',
    'database/records',
    'date',
    'date/react',
    'deck',
    'details',
    'details/react',
    'diagnostics',
    'diff',
    'dnd',
    'dnd/react',
    'doc-audio',
    'doc-share',
    'docx-core',
    'docx/export',
    'docx/import',
    'docx/paste',
    'dom',
    'e2ee-vault',
    'edge-cron',
    'edge-crypto',
    'edge-csv',
    'edge-zip',
    'emailpress',
    'explainer',
    'features-basic',
    'field',
    'field/react',
    'find',
    'footnote',
    'footnote/react',
    'format-blocks',
    'format-painter/react',
    'guardrails',
    'history',
    'history/lazy',
    'html',
    'html/parse5',
    'html/server',
    'hyperscript',
    'ink',
    'ink/react',
    'interchange',
    'lens',
    'lint',
    'lock',
    'lock/react',
    'markdown',
    'markdown-core',
    'markdown/react',
    'math',
    'math/react',
    'mcp-apps',
    'media',
    'media/react',
    'meeting-docs',
    'mention',
    'mention/react',
    'migrations',
    'non-printing',
    'non-printing/react',
    'outline',
    'page-chrome',
    'pagination',
    'pagination/react',
    'playbook',
    'prompt-editor',
    'react',
    'react-core',
    'react/virtualized',
    'reference',
    'resizable/react',
    'root',
    'search',
    'smart-chip',
    'spatial',
    'static',
    'sync',
    'sync/cloudflare',
    'sync/local',
    'sync/mesh',
    'sync/postgres',
    'sync/react',
    'sync/server',
    'tabbable/react',
    'table',
    'table/react',
    'template',
    'testing',
    'testing-browser',
    'testing/sim',
    'timeline',
    'toc',
    'toc/react',
    'upload',
    'upload/react',
    'view',
    'workspace',
    'workspace-core',
    'workspace/blobs',
    'workspace/branch-inbox',
    'workspace/context',
    'workspace/diagnostics',
    'workspace/document-tabs',
    'workspace/fs',
    'workspace/gitsync',
    'workspace/history',
    'workspace/local',
    'workspace/migrator',
    'workspace/multibuffer',
    'workspace/query',
    'workspace/react',
    'workspace/search',
    'workspace/server',
    'workspace/skeleton',
    'workspace/supertags',
    'workspace/synced-block',
    'workspace/transclusion',
  ]),
};
