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
  'format-blocks': headless(
    directory('format-blocks', [], [], { edgeSafe: true })
  ),
  guardrails: headless(directory('guardrails', [], [], { edgeSafe: true })),
  history: headless(directory('history', ['core'], [])),
  html: client(
    directory('html', ['authored', 'core', 'dom', 'interchange'], [], {
      peerDependencies: ['parse5'],
      runtimeProof: 'plate-plugin-client',
    })
  ),
  'html/server': ssr(
    directory('html/server', ['html'], [], {
      runtimeProof: 'plate-html-server',
    })
  ),
  ink: headless(
    directory('features/ink', ['core', 'timeline'], [], {
      peerDependencies: ['perfect-freehand'],
      runtimeProof: 'plate-plugin',
    })
  ),
  'ink/react': client(
    directory(
      'subpaths/ink/react',
      ['core', 'dom', 'history', 'ink', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      }
    )
  ),
  interchange: headless(
    privateDirectory('interchange', ['core', 'lens'], [], { edgeSafe: true })
  ),
  lens: headless(directory('lens', ['core'], [], { edgeSafe: true })),
  lint: headless(
    directory('features/lint', ['core'], [], { runtimeProof: 'plate-plugin' })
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
        'interchange',
        'markdown/live',
      ],
      [],
      {
        peerDependencies: ['remark-parse', 'remark-stringify', 'unified'],
      }
    )
  ),
  'markdown/live': headless(directory('markdown/live', ['core'], [])),
  'markdown/react': client(
    directory(
      'markdown/react',
      ['core', 'markdown', 'markdown/live', 'react', 'react-core'],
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
  migrations: headless(
    directory('migrations', ['core', 'interchange'], [], { edgeSafe: true })
  ),
  'non-printing': headless(
    directory('features/non-printing', ['core'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'non-printing/react': client(
    directory(
      'features/non-printing/react',
      ['core', 'non-printing', 'react', 'react-core'],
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
      ['core', 'dom', 'pagination-core', 'react', 'react-core'],
      [],
      { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
    )
  ),
  playbook: headless(directory('playbook', [], [], { edgeSafe: true })),
  'prompt-editor': headless(
    directory('features/prompt-editor', ['core', 'ai/prompt'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  react: client(
    file(
      'react/index',
      [
        'core',
        'dom',
        'external-text-host',
        'react-core',
        'root',
        'static',
        'virtualized',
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
  virtualized: client(
    directory('subpaths/virtualized/react', ['core', 'dom', 'react-core'], [], {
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
  sync: headless(directory('sync', ['core', 'sync-e2ee'], [])),
  'sync/local': headless(
    file('sync/local/index', ['core', 'sync', 'sync-e2ee'], [])
  ),
  'sync-e2ee': headless(
    privateDirectory('sync/e2ee', [], [], { edgeSafe: true })
  ),
  'sync/cloudflare': headless(
    privateDirectory(
      'sync/cloudflare',
      ['core', 'sync', 'sync-e2ee', 'sync-server-core'],
      []
    )
  ),
  'sync/postgres': headless(
    privateDirectory('sync/postgres', ['core', 'sync', 'sync-server-core'], [])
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
    file(
      'sync/server/index',
      ['sync-server-core', 'sync/cloudflare', 'sync/postgres'],
      []
    )
  ),
  'sync-server-core': headless(
    privateDirectory('sync/server', ['core', 'sync', 'sync-e2ee'], [])
  ),
};
