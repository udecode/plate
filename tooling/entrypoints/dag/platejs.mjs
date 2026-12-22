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
  'prompt-editor': [],
  reference: [],
  table: [],
  toc: [],
  upload: [],
});
export const publicFeatureReactEntrypoints = Object.freeze([
  'board',
  'comments',
  'database',
  'dnd',
  'field',
  'footnote',
  'ink',
  'lock',
  'table',
  'toc',
]);
export const publicReactOnlyEntrypoints = Object.freeze(['non-printing']);

export const platejsEntrypointDag = {
  entrypoints: {
    ai: headless(
      directory(
        'features/ai',
        ['authored', 'core', 'ink', 'lens', 'markdown-core'],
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
    'ai/memory': headless(
      directory('ai/memory', ['edge-crypto'], [], { edgeSafe: true })
    ),
    'ai/policy': headless(directory('ai/policy', [], [], { edgeSafe: true })),
    'ai/prompt': headless(directory('ai/prompt', [], [], { edgeSafe: true })),
    'ai/react': client(
      directory('subpaths/ai/react', ['ai', 'core', 'dom', 'react'], [], {
        peerDependencies: ['react', 'react-dom'],
      })
    ),
    'ai/research': headless(
      directory('ai/research', ['edge-crypto'], [], { edgeSafe: true })
    ),
    'ai/starter': headless(directory('ai/starter', [], [], { edgeSafe: true })),
    'ai/workspace': headless(
      directory('ai/workspace', ['edge-cron'], [], { edgeSafe: true })
    ),
    approvals: headless(directory('approvals', [], [], { edgeSafe: true })),
    authored: headless(directory('authored', ['core'], [])),
    'authored/collab': headless(
      directory('subpaths/authored/collab', ['authored', 'core', 'sync'], [])
    ),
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
          runtimeProofPeers: ['platejs/media'],
        }
      )
    ),
    calc: headless(directory('calc', ['core'], [], { edgeSafe: true })),
    callout: headless(
      directory('features/callout', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    citations: headless(directory('citations', [], [], { edgeSafe: true })),
    'code-block/codemirror': client(
      directory(
        'subpaths/code-block-codemirror/react',
        ['dom', 'external-text-host', 'react-core'],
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
    'external-text-host': client(
      privateDirectory(
        'subpaths/code-block-codemirror/react',
        ['core', 'dom', 'react-core'],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    column: headless(
      directory('features/column', ['core', 'features-basic'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    comments: headless(
      directory(
        'features/comments',
        ['core', 'history', 'interchange', 'lens'],
        [],
        {
          runtimeProof: 'plate-plugin',
        }
      )
    ),
    'comments/react': client(
      directory(
        'subpaths/comments/react',
        ['comments', 'core', 'interchange', 'react'],
        [],
        {
          peerDependencies: ['react'],
          runtimeProof: 'plate-plugin-client',
        }
      )
    ),
    compiler: headless(directory('compiler', ['core'], [])),
    context: headless(privateDirectory('subpaths/context', ['core'], [])),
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
    deck: headless(directory('deck', [], [], { edgeSafe: true })),
    details: headless(
      directory('features/details', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    diagnostics: headless(directory('diagnostics', ['core'], [])),
    diff: headless(directory('diff', ['core'], [])),
    dnd: headless(
      directory('features/dnd', ['core', 'dom', 'html', 'lock', 'table'], [], {
        runtimeProof: 'plate-plugin',
      })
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
    docx: headless(
      directory(
        'subpaths/docx',
        ['docx-core', 'docx/export', 'docx/import'],
        []
      )
    ),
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
          'pagination-core',
          'table',
        ],
        []
      )
    ),
    'docx/export': headless(
      privateDirectory(
        'docx/export',
        [
          'authored',
          'comments',
          'core',
          'docx-core',
          'page-chrome',
          'pagination-core',
          'table',
        ],
        [],
        { peerDependencies: ['katex'] }
      )
    ),
    'docx/import': headless(
      privateDirectory(
        'docx/import',
        [
          'authored',
          'comments',
          'core',
          'docx-core',
          'page-chrome',
          'pagination-core',
          'table',
        ],
        []
      )
    ),
    'docx/paste': client(directory('docx/paste', ['core', 'docx-core'], [])),
    dom: client(directory('dom', ['core'], [])),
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
      privateDirectory(
        'features/basic',
        ['authored', 'core', 'dom', 'interchange'],
        []
      )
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
      directory('features/footnote', ['core'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'footnote/react': client(
      directory(
        'subpaths/footnote/react',
        ['core', 'dom', 'footnote', 'pagination-core', 'react'],
        [],
        { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
      )
    ),
    'format-blocks': headless(
      directory('format-blocks', [], [], { edgeSafe: true })
    ),
    guardrails: headless(directory('guardrails', [], [], { edgeSafe: true })),
    history: headless(directory('history', ['core'], [])),
    html: client(
      directory('html', ['authored', 'core', 'dom', 'interchange'], [], {
        runtimeProof: 'plate-plugin-client',
      })
    ),
    'html/server': ssr(
      directory('html/server', ['html'], [], {
        runtimeProof: 'plate-html-server',
      })
    ),
    hyperscript: headless(directory('subpaths/hyperscript', ['core'], [])),
    ink: headless(
      directory('features/ink', ['core', 'timeline'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'ink/react': client(
      directory('subpaths/ink/react', ['core', 'dom', 'ink', 'react'], [], {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      })
    ),
    interchange: headless(
      privateDirectory('interchange', ['core', 'lens'], [])
    ),
    lens: headless(privateDirectory('lens', ['core'], [])),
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
      privateDirectory(
        'markdown',
        ['authored', 'core', 'html', 'interchange'],
        [],
        {
          peerDependencies: ['remark-parse', 'remark-stringify'],
        }
      )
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
    'mcp-apps': headless(directory('mcp-apps', [], [], { edgeSafe: true })),
    media: headless(
      directory('features/media', ['core', 'interchange'], [], {
        runtimeProof: 'plate-plugin',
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
    migrations: headless(directory('migrations', ['core', 'interchange'], [])),
    'non-printing': headless(
      privateDirectory('features/non-printing', ['core'], [])
    ),
    'non-printing/react': client(
      directory(
        'subpaths/non-printing/react',
        ['core', 'non-printing', 'react'],
        [],
        { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
      )
    ),
    outline: headless(privateDirectory('outline', ['core'], [])),
    'page-chrome': headless(
      privateDirectory('page-chrome', ['edge-crypto', 'pagination-core'], [], {
        edgeSafe: true,
      })
    ),
    pagination: headless(
      directory('subpaths/pagination', ['page-chrome', 'pagination-core'], [], {
        edgeSafe: true,
      })
    ),
    'pagination-core': headless(
      privateDirectory('pagination', ['core'], [], { edgeSafe: true })
    ),
    'pagination/react': client(
      directory(
        'subpaths/pagination/react',
        ['core', 'dom', 'footnote', 'pagination-core', 'react', 'react-core'],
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
        [
          'core',
          'dom',
          'external-text-host',
          'react-core',
          'react/virtualized',
          'root',
          'static',
        ],
        [],
        { peerDependencies: ['react', 'react-dom'] }
      )
    ),
    'react-core': client(
      privateDirectory('react', ['core', 'dom'], [], {
        peerDependencies: ['react', 'react-dom'],
      })
    ),
    'react/virtualized': client(
      privateDirectory('subpaths/virtualized/react', ['core', 'dom'], [], {
        peerDependencies: ['react'],
      })
    ),
    reference: headless(
      directory('features/reference', ['core', 'interchange'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    root: headless(
      root(
        [
          'authored',
          'compiler',
          'context',
          'core',
          'features-basic',
          'history',
          'html',
          'interchange',
          'lens',
          'non-printing',
          'table',
        ],
        []
      )
    ),
    search: headless(privateDirectory('search', ['core'], [])),
    'smart-chip': headless(directory('smart-chip', [], [], { edgeSafe: true })),
    spatial: headless(privateDirectory('spatial', [], [])),
    static: ssr(
      directory('static', ['core'], [], { runtimeProof: 'plate-static-html' })
    ),
    sync: headless(directory('sync', ['core', 'history'], [])),
    'sync/cloudflare': headless(
      privateDirectory(
        'sync/cloudflare',
        ['core', 'migrations', 'sync', 'sync-server-core'],
        []
      )
    ),
    'sync/postgres': headless(
      privateDirectory(
        'sync/postgres',
        ['core', 'sync', 'sync-server-core'],
        []
      )
    ),
    'sync/react': client(
      directory('subpaths/sync/react', ['core', 'dom', 'react', 'sync'], [], {
        peerDependencies: ['react'],
      })
    ),
    'sync/server': headless(
      file(
        'sync/server/index',
        ['sync-server-core', 'sync/cloudflare', 'sync/postgres'],
        []
      )
    ),
    'sync-server-core': headless(
      privateDirectory('sync/server', ['core', 'sync'], [])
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
    timeline: headless(privateDirectory('timeline', ['core'], [])),
    toc: headless(
      directory('features/toc', ['core', 'outline', 'workspace/skeleton'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    'toc/react': client(
      directory(
        'subpaths/toc/react',
        ['core', 'details', 'outline', 'pagination-core', 'react', 'toc'],
        [],
        { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
      )
    ),
    upload: headless(
      directory('features/upload', ['core', 'dnd', 'dom', 'interchange'], [], {
        runtimeProof: 'plate-plugin',
      })
    ),
    workspace: headless(
      directory(
        'subpaths/workspace',
        [
          'core',
          'edge-csv',
          'root',
          'workspace-core',
          'workspace/blobs',
          'workspace/fs',
          'workspace/history',
          'workspace/local',
          'workspace/multibuffer',
          'workspace/synced-block',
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
    'workspace/blobs': headless(privateDirectory('workspace/blobs', [], [])),
    'workspace/branch-inbox': headless(
      directory('workspace/branch-inbox', [], [], { edgeSafe: true })
    ),
    'workspace/document-tabs': headless(
      directory('workspace/document-tabs', ['edge-zip'], [], { edgeSafe: true })
    ),
    'workspace/fs': headless(
      privateDirectory(
        'workspace/fs',
        ['core', 'workspace-core', 'workspace/blobs'],
        []
      )
    ),
    'workspace/gitsync': headless(
      directory('workspace/gitsync', ['edge-crypto'], [], { edgeSafe: true })
    ),
    'workspace/history': headless(
      privateDirectory('workspace/history', ['core', 'workspace-core'], [])
    ),
    'workspace/local': headless(
      privateDirectory('workspace/local', ['core', 'workspace-core'], [])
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
      privateDirectory(
        'workspace/multibuffer',
        ['core', 'workspace-core', 'workspace/history'],
        []
      )
    ),
    'workspace/query': headless(
      directory(
        'workspace/query',
        ['core', 'lens', 'workspace-core', 'workspace/search'],
        []
      )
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
      privateDirectory(
        'workspace/search',
        ['search', 'workspace-core', 'workspace/multibuffer'],
        []
      )
    ),
    'workspace/server': headless(
      directory('workspace/server', ['core', 'lens', 'workspace-core'], [])
    ),
    'workspace/skeleton': headless(
      privateDirectory('workspace/skeleton', ['core', 'outline'], [])
    ),
    'workspace/supertags': headless(
      directory('workspace/supertags', [], [], { edgeSafe: true })
    ),
    'workspace/synced-block': headless(
      privateDirectory('workspace/synced-block', [], [], { edgeSafe: true })
    ),
    'workspace/transclusion': headless(
      privateDirectory('workspace/transclusion', ['core', 'workspace-core'], [])
    ),
  },
  fallbackEntrypoint: 'root',
  packageRoot: 'packages/platejs',
  sourceMarker: '/packages/platejs/src/',
  // Keep the headless codecs in the same composite project as their core types.
  sourceOwners: {
    'html/core-html': 'core',
    'html/html-dom.internal': 'core',
    'html/html-inline-style': 'core',
    'html/html-parse': 'core',
    'html/html-scan': 'core',
    'html/static-html': 'core',
    'subpaths/code-block-codemirror/react/external-text-host':
      'external-text-host',
    'subpaths/code-block-codemirror/react/external-text-stage': 'react',
    'subpaths/combobox/react/index': 'react',
    'subpaths/format-painter/react/index': 'react',
    'subpaths/node-view/react/adapter': 'react',
    'subpaths/node-view/react/component': 'react',
    'subpaths/node-view/react/content-hole': 'react',
    'subpaths/node-view/react/dom-spec': 'react',
    'subpaths/node-view/react/host': 'react',
    'subpaths/node-view/react/index': 'react',
    'subpaths/node-view/react/marks': 'react',
    'subpaths/node-view/react/renderers': 'react',
    'subpaths/node-view/react/wrappers': 'react',
    'subpaths/overlays/react/index': 'react',
    'subpaths/overlays/react/managed-slot-host': 'react',
    'subpaths/overlays/react/overlay-layer': 'react',
    'subpaths/overlays/react/view-overlays': 'react',
    'subpaths/pagination/react/unmounted-boundary-events': 'react',
    'subpaths/pagination/react/unmounted-boundary-geometry': 'react',
    'subpaths/pagination/react/unmounted-boundary-projection': 'react',
    'subpaths/pagination/react/unmounted-boundary-runtime': 'react',
    'subpaths/pagination/react/unmounted-boundary-types': 'react',
    'subpaths/preview/react/index': 'react',
    'subpaths/resizable/react/index': 'react',
    'subpaths/roots/react/coordinator': 'react',
    'subpaths/roots/react/nested-roots': 'react',
    'subpaths/roots/react/view-interactions': 'react',
    'subpaths/anchors/react/clip': 'react',
    'subpaths/anchors/react/geometry': 'react',
    'subpaths/anchors/react/hooks': 'react',
    'subpaths/anchors/react/tracking': 'react',
    'subpaths/anchors/react/types': 'react',
    'subpaths/authored/react/view': 'react',
    'subpaths/basic/react/placeholder': 'react',
    'subpaths/basic/react/plugins': 'react',
    'subpaths/code-block/react/external-text': 'react',
    'subpaths/code-block/react/highlight': 'react',
    'subpaths/dnd/react/drop-indicator': 'react',
    'subpaths/dnd/react/node-selection': 'react',
    'subpaths/foreign-surface/react/contains': 'react',
    'subpaths/foreign-surface/react/hooks': 'react',
    'subpaths/history/react/hooks': 'react',
    'subpaths/history/react/port': 'react',
    'subpaths/list/react/markers': 'react',
    'subpaths/navigation/react/feedback': 'react',
    'subpaths/nodes/react/hooks': 'react',
    'subpaths/roots/react/hooks': 'react',
    'subpaths/stats/react/hooks': 'react',
    'subpaths/store/react/hooks': 'react',
    'subpaths/timeline/react/hooks': 'react',
  },
  taskPartitions: singletonPartitions([
    'ai',
    'ai/artifacts',
    'ai/automations',
    'ai/blocks',
    'ai/canvas',
    'ai/memory',
    'ai/policy',
    'ai/prompt',
    'ai/react',
    'ai/research',
    'ai/starter',
    'ai/workspace',
    'approvals',
    'authored',
    'authored/collab',
    'authored/react',
    'board',
    'board/react',
    'calc',
    'callout',
    'citations',
    'code-block/codemirror',
    'external-text-host',
    'column',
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
    'deck',
    'details',
    'diagnostics',
    'diff',
    'dnd',
    'dnd/react',
    'doc-audio',
    'doc-share',
    'docx',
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
    'guardrails',
    'history',
    'html',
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
    'mcp-apps',
    'media',
    'meeting-docs',
    'mention',
    'migrations',
    'non-printing',
    'non-printing/react',
    'outline',
    'page-chrome',
    'pagination',
    'pagination-core',
    'pagination/react',
    'playbook',
    'prompt-editor',
    'react',
    'react-core',
    'react/virtualized',
    'reference',
    'root',
    'search',
    'smart-chip',
    'spatial',
    'static',
    'sync',
    'sync/cloudflare',
    'sync/postgres',
    'sync/react',
    'sync-server-core',
    'sync/server',
    'tabbable/react',
    'table',
    'table/react',
    'template',
    'testing',
    'testing-browser',
    'timeline',
    'toc',
    'toc/react',
    'upload',
    'workspace',
    'workspace-core',
    'workspace/blobs',
    'workspace/branch-inbox',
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
