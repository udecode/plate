import { client, directory, headless, privateDirectory } from './builders.mjs';

export const platejsEntrypointsTZ = {
  'labs/template': headless(directory('template', ['core', 'engine-kit'], [])),
  'labs/workspace': headless(
    directory(
      'workspace',
      [
        'core',
        'doc-source',
        'edge-crypto',
        'labs/lens',
        'workspace/blobs',
        'workspace/synced-block',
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
      ['core', 'doc-source', 'labs/lens', 'labs/workspace'],
      []
    )
  ),
  'labs/workspace/react': client(
    directory('workspace/react', ['core', 'doc-source', 'labs/workspace'], [], {
      peerDependencies: ['react'],
    })
  ),
  'labs/workspace/server': headless(
    directory(
      'workspace/server',
      ['core', 'labs/lens', 'labs/workspace', 'workspace/values'],
      []
    )
  ),
  'labs/workspace/supertags': headless(
    directory(
      'workspace/supertags',
      [
        'database/engine',
        'engine-kit',
        'exact-number',
        'frontmatter-cst',
        'workspace/values',
      ],
      [],
      { edgeSafe: true }
    )
  ),
  table: headless(
    directory('features/table', ['core', 'dom', 'kernel-model'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'table/react': client(
    directory(
      'features/table/react',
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
  toc: headless(privateDirectory('features/toc', ['core', 'outline'], [])),
  upload: headless(
    directory('features/upload', ['core', 'dom', 'interchange'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'workspace/blobs': headless(
    privateDirectory('workspace/blobs', ['edge-crypto'], [])
  ),
  'workspace/synced-block': headless(
    privateDirectory('workspace/synced-block', ['workspace/values'], [], {
      edgeSafe: true,
    })
  ),
  'workspace/values': headless(
    privateDirectory('workspace/values', ['edge-crypto', 'engine-kit'], [], {
      edgeSafe: true,
    })
  ),
};
