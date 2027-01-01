import {
  client,
  directory,
  file,
  headless,
  privateDirectory,
} from './builders.mjs';

export const platejsEntrypointsTZ = {
  'labs/template': headless(directory('template', ['core', 'engine-kit'], [])),
  'labs/workspace': headless(
    directory(
      'workspace',
      [
        'core',
        'doc-source',
        'edge-crypto',
        'engine-kit',
        'labs/lens',
        'workspace/blobs',
        'workspace/frontmatter-fields',
        'workspace/synced-block',
      ],
      []
    )
  ),
  'labs/workspace/branch-inbox': headless(
    directory('workspace/branch-inbox', ['engine-kit'], [], {
      edgeSafe: true,
    })
  ),
  'labs/workspace/document-tabs': headless(
    directory('workspace/document-tabs', ['edge-zip', 'engine-kit'], [], {
      edgeSafe: true,
    })
  ),
  'labs/workspace/gitsync': headless(
    directory(
      'workspace/gitsync',
      [
        'edge-crypto',
        'engine-kit',
        'frontmatter-cst',
        'workspace/frontmatter-fields',
      ],
      [],
      { edgeSafe: true }
    )
  ),
  'labs/workspace/migrator': headless(
    directory(
      'workspace/migrator',
      [
        'edge-crypto',
        'edge-csv',
        'edge-zip',
        'engine-kit',
        'workspace/frontmatter-fields',
      ],
      [],
      { edgeSafe: true }
    )
  ),
  'labs/workspace/query': headless(
    directory(
      'workspace/query',
      ['core', 'doc-source', 'engine-kit', 'labs/lens', 'labs/workspace'],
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
      ['core', 'engine-kit', 'labs/lens', 'labs/workspace'],
      []
    )
  ),
  'labs/workspace/supertags': headless(
    directory(
      'workspace/supertags',
      ['database/engine', 'engine-kit', 'exact-number', 'frontmatter-cst'],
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
  toc: headless(privateDirectory('features/toc', ['core', 'outline'], [])),
  upload: headless(
    directory('features/upload', ['core', 'dom', 'interchange'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'workspace/blobs': headless(
    privateDirectory('workspace/blobs', ['edge-crypto'], [])
  ),
  'workspace/frontmatter-fields': headless(
    file(
      'workspace/frontmatter-fields.internal',
      ['engine-kit', 'frontmatter-cst'],
      [],
      { edgeSafe: true, public: false }
    )
  ),
  'workspace/synced-block': headless(
    privateDirectory('workspace/synced-block', ['engine-kit'], [], {
      edgeSafe: true,
    })
  ),
};
