import { client, directory, headless, privateDirectory } from './builders.mjs';

export const platejsEntrypointsTZ = {
  'labs/template': headless(directory('template', ['core', 'engine-kit'], [])),
  'labs/workspace': headless(
    directory(
      'workspace/app',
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
        'workspace/values',
      ],
      []
    )
  ),
  'labs/workspace/branch-inbox': headless(
    directory('workspace/branch-inbox', ['workspace/values'], [], {
      edgeSafe: true,
    })
  ),
  'labs/workspace/document-tabs': headless(
    directory('workspace/document-tabs', ['edge-zip', 'workspace/values'], [], {
      edgeSafe: true,
    })
  ),
  'labs/workspace/gitsync': headless(
    directory('workspace/gitsync', ['edge-crypto', 'workspace/values'], [], {
      edgeSafe: true,
    })
  ),
  'labs/workspace/migrator': headless(
    directory(
      'workspace/migrator',
      ['edge-crypto', 'edge-csv', 'edge-zip', 'workspace/values'],
      [],
      { edgeSafe: true }
    )
  ),
  'labs/workspace/query': headless(
    directory(
      'workspace/query',
      ['core', 'labs/lens', 'workspace-core', 'workspace/search'],
      []
    )
  ),
  'labs/workspace/react': client(
    directory(
      'workspace/react',
      [
        'core',
        'labs/workspace',
        'react',
        'react-core',
        'root',
        'workspace-core',
        'workspace/multibuffer',
        'workspace/transclusion',
      ],
      [],
      { peerDependencies: ['react'] }
    )
  ),
  'labs/workspace/server': headless(
    directory(
      'workspace/server',
      ['core', 'labs/lens', 'workspace-core', 'workspace/values'],
      []
    )
  ),
  'labs/workspace/supertags': headless(
    directory('workspace/supertags', ['workspace/values'], [], {
      edgeSafe: true,
    })
  ),
  table: headless(
    directory('features/table', ['core', 'dom'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'table/react': client(
    directory(
      'subpaths/table/react',
      ['core', 'dom', 'react', 'react-core', 'table'],
      [],
      {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      }
    )
  ),
  test: headless(
    directory('test', ['core', 'dom', 'labs/compiler', 'root'], [])
  ),
  timeline: headless(privateDirectory('timeline', ['core'], [])),
  toc: headless(
    privateDirectory(
      'features/toc',
      ['core', 'outline', 'workspace/skeleton'],
      []
    )
  ),
  upload: headless(
    directory('features/upload', ['core', 'dom', 'interchange'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'workspace-core': headless(
    privateDirectory(
      'workspace',
      [
        'core',
        'edge-crypto',
        'interchange',
        'labs/lens',
        'workspace/blobs',
        'workspace/values',
      ],
      []
    )
  ),
  'workspace/blobs': headless(
    privateDirectory('workspace/blobs', ['edge-crypto'], [])
  ),
  'workspace/fs': headless(
    privateDirectory(
      'workspace/fs',
      ['core', 'workspace-core', 'workspace/blobs'],
      []
    )
  ),
  'workspace/history': headless(
    privateDirectory('workspace/history', ['core', 'workspace-core'], [])
  ),
  'workspace/local': headless(
    privateDirectory('workspace/local', ['core', 'workspace-core'], [])
  ),
  'workspace/multibuffer': headless(
    privateDirectory(
      'workspace/multibuffer',
      ['core', 'workspace-core', 'workspace/history'],
      []
    )
  ),
  'workspace/search': headless(
    privateDirectory(
      'workspace/search',
      ['search', 'workspace-core', 'workspace/multibuffer'],
      []
    )
  ),
  'workspace/skeleton': headless(
    privateDirectory('workspace/skeleton', ['core', 'outline'], [])
  ),
  'workspace/synced-block': headless(
    privateDirectory('workspace/synced-block', ['workspace/values'], [], {
      edgeSafe: true,
    })
  ),
  'workspace/transclusion': headless(
    privateDirectory('workspace/transclusion', ['core', 'workspace-core'], [])
  ),
  'workspace/values': headless(
    privateDirectory('workspace/values', ['edge-crypto', 'engine-kit'], [], {
      edgeSafe: true,
    })
  ),
};
