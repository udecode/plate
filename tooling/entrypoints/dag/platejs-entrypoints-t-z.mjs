import { client, directory, headless, privateDirectory } from './builders.mjs';

export const platejsEntrypointsTZ = {
  'tabbable/react': client(
    directory(
      'subpaths/tabbable/react',
      ['core', 'dom', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react'],
      }
    )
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
      [
        'core',
        'details',
        'outline',
        'pagination-core',
        'react',
        'react-core',
        'toc',
      ],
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
        'react-core',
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
};
