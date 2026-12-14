import {
  client,
  directory,
  file,
  headless,
  privateDirectory,
  root,
} from './builders.mjs';

export const plitejsEntrypointDag = {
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
    'sync-wire': headless(privateDirectory('sync/wire', ['root', 'telemetry'])),
    sync: headless(directory('sync', ['root', 'sync-wire'])),
    'sync/local': headless(
      directory('sync/local', ['root', 'sync-wire', 'telemetry'])
    ),
    'sync/mesh': headless(
      directory('sync/mesh', ['root', 'sync-wire', 'sync/local', 'sync/server'])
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
      directory('testing', ['root', 'testing-core', 'hyperscript', 'authored'])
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
    template: headless(directory('template', ['root', 'calc', 'interchange'])),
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
      directory('workspace/fs', ['root', 'telemetry', 'sync-wire', 'workspace'])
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
};
