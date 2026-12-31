import {
  client,
  directory,
  file,
  headless,
  privateDirectory,
  root,
  ssr,
} from './builders.mjs';

export const platejsEntrypointsFS = {
  history: headless(directory('history', ['core'], [])),
  html: client(
    directory(
      'html',
      ['authored', 'core', 'dom', 'html/engine', 'interchange'],
      [],
      { peerDependencies: ['parse5'], runtimeProof: 'plate-plugin-client' }
    )
  ),
  'html/engine': headless(privateDirectory('html/engine', ['core'], [])),
  interchange: headless(
    privateDirectory('interchange', ['core', 'labs/lens', 'safety'], [], {
      edgeSafe: true,
    })
  ),
  'kernel-engine-model': headless(
    privateDirectory('kernel/engine/model', ['kernel-model-types'], [], {
      edgeSafe: true,
    })
  ),
  'kernel-engine-view': client(
    privateDirectory(
      'kernel/engine/view',
      ['kernel-model', 'kernel-view-types'],
      []
    )
  ),
  'kernel-log': headless(
    privateDirectory(
      'kernel/log',
      ['kernel-engine-model', 'kernel-model-types'],
      []
    )
  ),
  'kernel-model': headless(
    privateDirectory(
      'kernel/model',
      ['kernel-engine-model', 'kernel-model-types'],
      [],
      { edgeSafe: true }
    )
  ),
  'kernel-model-types': headless(
    file('kernel/model/types', [], [], { edgeSafe: true, public: false })
  ),
  'kernel-view': client(
    privateDirectory(
      'kernel/view',
      ['kernel-engine-view', 'kernel-view-types'],
      []
    )
  ),
  'kernel-view-types': headless(
    file('kernel/view/types', ['kernel-model'], [], {
      edgeSafe: true,
      public: false,
    })
  ),
  'labs/format-blocks': headless(
    directory('format-blocks', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/guardrails': headless(
    directory('guardrails', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/ink': headless(
    directory('ink', ['authored', 'core', 'timeline'], [], {
      peerDependencies: ['perfect-freehand'],
      runtimeProof: 'plate-plugin',
    })
  ),
  'labs/ink/react': client(
    directory(
      'ink/react',
      ['core', 'dom', 'history', 'labs/ink', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      }
    )
  ),
  'labs/lens': headless(directory('lens', ['core'], [], { edgeSafe: true })),
  'labs/lint': headless(
    directory('features/lint', ['core'], [], { runtimeProof: 'plate-plugin' })
  ),
  'labs/mcp-apps': headless(
    directory('mcp-apps', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/meeting-docs': headless(
    directory('meeting-docs', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/playbook': headless(
    directory('playbook', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/prompt-editor': headless(
    directory('features/prompt-editor', ['agent/prompt', 'core'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'labs/reference': headless(
    directory('features/reference', ['core', 'interchange'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'labs/smart-chip': headless(
    directory('smart-chip', ['engine-kit'], [], { edgeSafe: true })
  ),
  'live-block': headless(
    privateDirectory('live-block', ['engine-kit', 'safety'], [], {
      edgeSafe: true,
    })
  ),
  lock: headless(
    directory('features/lock', ['core'], [], { runtimeProof: 'plate-plugin' })
  ),
  'lock/react': client(
    directory('features/lock/react', ['lock', 'react', 'react-core'], [], {
      runtimeProof: 'plate-plugin-client',
    })
  ),
  markdown: headless(
    directory(
      'markdown',
      [
        'authored',
        'core',
        'edge-crypto',
        'html',
        'html/engine',
        'interchange',
        'markdown/grammar',
        'markdown/live',
      ],
      []
    )
  ),
  'markdown/grammar': headless(
    privateDirectory('markdown/grammar', ['core'], [], {
      peerDependencies: ['entities'],
    })
  ),
  'markdown/live': headless(
    privateDirectory(
      'markdown/live',
      ['core', 'interchange', 'markdown/grammar'],
      []
    )
  ),
  'markdown/react': client(
    directory(
      'markdown/react',
      ['core', 'markdown', 'markdown/live', 'react', 'react-core'],
      [],
      { peerDependencies: ['react'] }
    )
  ),
  math: headless(
    privateDirectory('features/math', ['core', 'html/engine'], [])
  ),
  media: headless(
    directory('features/media', ['core', 'interchange'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  mention: headless(privateDirectory('features/mention', ['core'], [])),
  migrations: headless(
    directory('migrations', ['core', 'interchange'], [], { edgeSafe: true })
  ),
  'non-printing': headless(
    privateDirectory('features/non-printing', ['core'], [])
  ),
  outline: headless(privateDirectory('outline', ['core'], [])),
  'page-chrome': headless(
    privateDirectory(
      'page-chrome',
      ['edge-crypto', 'engine-kit', 'pagination-core'],
      [],
      {
        edgeSafe: true,
      }
    )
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
      ['core', 'dom', 'pagination-core', 'react-core'],
      [],
      { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
    )
  ),
  react: client(
    file(
      'react/index',
      [
        'core',
        'details',
        'dom',
        'footnote',
        'non-printing',
        'outline',
        'pagination-core',
        'pagination/react',
        'react-core',
        'root',
        'static',
        'toc',
        'virtualized',
      ],
      [],
      { peerDependencies: ['react', 'react-dom'] }
    )
  ),
  'react/external-text': client(
    file(
      'subpaths/code-block-codemirror/react/external-text-stage',
      ['dom', 'external-text-host', 'react-core'],
      [],
      { peerDependencies: ['react', 'react-dom'] }
    )
  ),
  'react-core': client(
    privateDirectory(
      'react',
      ['core', 'dom', 'html/engine', 'kernel-view-types'],
      [],
      { peerDependencies: ['react', 'react-dom'] }
    )
  ),
  root: headless(
    root(
      [
        'authored',
        'callout',
        'column',
        'core',
        'date',
        'details',
        'features-basic',
        'find',
        'footnote',
        'history',
        'html',
        'html/engine',
        'interchange',
        'labs/compiler',
        'labs/lens',
        'math',
        'mention',
        'non-printing',
        'table',
        'toc',
      ],
      []
    )
  ),
  safety: headless(privateDirectory('safety', [], [], { edgeSafe: true })),
  search: headless(privateDirectory('search', ['core'], [])),
  spatial: headless(privateDirectory('spatial', [], [])),
  static: ssr(
    directory('static', ['core', 'html/engine'], [], {
      runtimeProof: 'plate-static-html',
    })
  ),
  sync: headless(directory('sync', ['core', 'kernel-log', 'kernel-model'], [])),
  'sync/e2ee': headless(directory('sync/e2ee', [], [], { edgeSafe: true })),
  'sync-server-core': headless(
    privateDirectory('sync/server', ['core', 'kernel-log', 'sync'], [])
  ),
  'sync/cloudflare': headless(
    privateDirectory(
      'sync/cloudflare',
      ['core', 'kernel-log', 'sync', 'sync/e2ee', 'sync-server-core'],
      []
    )
  ),
  'sync/react': client(
    directory(
      'subpaths/sync/react',
      ['core', 'dom', 'react', 'react-core', 'sync'],
      [],
      {
        peerDependencies: ['react'],
      }
    )
  ),
  'sync/server': headless(
    file('sync/server/index', ['sync-server-core', 'sync/cloudflare'], [])
  ),
  virtualized: client(
    directory('subpaths/virtualized/react', ['core', 'dom', 'react-core'], [], {
      peerDependencies: ['react'],
    })
  ),
};
