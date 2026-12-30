import {
  client,
  directory,
  file,
  headless,
  privateDirectory,
} from './builders.mjs';

export const platejsEntrypointsAF = {
  ai: headless(
    directory(
      'ai/plugin',
      [
        'ai/blocks',
        'authored',
        'core',
        'diff',
        'engine-kit',
        'labs/explainer',
        'labs/ink',
        'labs/lens',
        'markdown',
      ],
      []
    )
  ),
  'ai/artifacts': headless(
    directory('ai/artifacts', ['ai/prompt', 'engine-kit'], [], {
      edgeSafe: true,
    })
  ),
  'ai/automations': headless(
    directory('ai/automations', ['edge-cron', 'edge-crypto'], [], {
      edgeSafe: true,
    })
  ),
  'ai/blocks': headless(
    directory('ai/blocks', ['ai/prompt', 'engine-kit'], [], { edgeSafe: true })
  ),
  'ai/memory': headless(
    directory('ai/memory', ['edge-crypto', 'engine-kit'], [], {
      edgeSafe: true,
    })
  ),
  'ai/prompt': headless(directory('ai/prompt', [], [], { edgeSafe: true })),
  'ai/react': client(
    directory(
      'ai/react',
      [
        'ai',
        'ai/workspace',
        'core',
        'dom',
        'engine-kit',
        'react',
        'react-core',
      ],
      [],
      {
        peerDependencies: ['react', 'react-dom'],
      }
    )
  ),
  'ai/research': headless(
    directory('ai/research', ['edge-crypto'], [], { edgeSafe: true })
  ),
  'ai/starter': headless(
    directory('ai/starter', ['engine-kit'], [], { edgeSafe: true })
  ),
  'ai/workspace': headless(
    directory('ai/workspace', ['edge-cron', 'engine-kit'], [], {
      edgeSafe: true,
    })
  ),
  authored: headless(
    directory('authored', ['core', 'kernel-model', 'labs/lens', 'sync'], [])
  ),
  'authored/react': client(
    directory(
      'subpaths/authored/react',
      ['authored', 'core', 'dom', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      }
    )
  ),
  callout: headless(privateDirectory('features/callout', ['core'], [])),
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
  column: headless(
    privateDirectory('features/column', ['core', 'features-basic'], [])
  ),
  comments: headless(
    directory(
      'features/comments',
      ['core', 'history', 'interchange', 'labs/lens'],
      [],
      {
        runtimeProof: 'plate-plugin',
      }
    )
  ),
  'comments/react': client(
    directory(
      'features/comments/react',
      ['comments', 'core', 'interchange', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      }
    )
  ),
  core: headless(
    directory('core', ['kernel-model', 'kernel-view-types'], [], {
      edgeSafe: true,
    })
  ),
  database: headless(
    directory('features/database', ['core', 'history', 'html/engine'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'database/react': client(
    directory(
      'features/database/react',
      ['core', 'database', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      }
    )
  ),
  'database/records': headless(
    directory(
      'features/database/records',
      ['edge-crypto', 'edge-csv', 'edge-zip', 'engine-kit', 'labs/calc'],
      [],
      { edgeSafe: true }
    )
  ),
  date: headless(privateDirectory('features/date', ['core'], [])),
  details: headless(privateDirectory('features/details', ['core'], [])),
  diff: headless(directory('diff', ['core'], [])),
  dnd: headless(
    directory('features/dnd', ['core', 'dom', 'html', 'lock', 'table'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'dnd/react': client(
    directory(
      'subpaths/dnd/react',
      ['core', 'dnd', 'dom', 'react', 'react-core'],
      [],
      { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
    )
  ),
  docx: headless(
    directory('subpaths/docx', ['docx-core', 'docx/export', 'docx/import'], [])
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
        'html/engine',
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
      []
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
  'docx/paste': client(
    directory(
      'docx/paste',
      ['core', 'docx-core', 'html', 'html/engine', 'interchange'],
      []
    )
  ),
  dom: client(directory('dom', ['core', 'kernel-view'], [])),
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
  'engine-kit': headless(
    privateDirectory('internal/engine-kit', [], [], { edgeSafe: true })
  ),
  'external-text-host': client(
    file(
      'subpaths/code-block-codemirror/react/external-text-host',
      ['core', 'dom', 'react-core'],
      [],
      { peerDependencies: ['react', 'react-dom'], public: false }
    )
  ),
  'features-basic': headless(
    privateDirectory(
      'features/basic',
      ['authored', 'core', 'dom', 'html/engine', 'interchange'],
      []
    )
  ),
  field: headless(
    directory('features/field', ['core', 'lock'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'field/react': client(
    directory('features/field/react', ['field', 'react', 'react-core'], [], {
      runtimeProof: 'plate-plugin-client',
    })
  ),
  find: headless(privateDirectory('features/find', ['core', 'search'], [])),
  footnote: headless(
    privateDirectory(
      'features/footnote',
      ['core', 'html/engine', 'labs/lens', 'pagination-core'],
      []
    )
  ),
  'labs/ai/canvas': headless(
    directory('ai/canvas', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/ai/policy': headless(
    directory('ai/policy', ['ai/prompt', 'engine-kit'], [], { edgeSafe: true })
  ),
  'labs/approvals': headless(
    directory('approvals', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/board': headless(
    directory('board', ['core', 'spatial'], [], {
      peerDependencies: ['fractional-indexing', 'perfect-freehand'],
      runtimeProof: 'plate-plugin',
      runtimeProofPeers: ['platejs/media'],
    })
  ),
  'labs/board/react': client(
    directory(
      'board/react',
      [
        'core',
        'dom',
        'labs/board',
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
  'labs/calc': headless(directory('calc', ['core'], [], { edgeSafe: true })),
  'labs/citations': headless(
    directory('citations', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/compiler': headless(directory('compiler', ['core'], [])),
  'labs/database/automations': headless(
    directory(
      'features/database/automations',
      ['edge-cron', 'edge-crypto', 'engine-kit'],
      [],
      { edgeSafe: true }
    )
  ),
  'labs/deck': headless(
    directory('deck', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/diagnostics': headless(directory('diagnostics', ['core'], [])),
  'labs/doc-audio': headless(
    directory('doc-audio', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/doc-share': headless(
    directory('doc-share', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/e2ee-vault': headless(
    directory('e2ee-vault', ['engine-kit', 'sync/e2ee'], [], { edgeSafe: true })
  ),
  'labs/emailpress': headless(
    directory('emailpress', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/explainer': headless(
    directory('explainer', ['database/records', 'engine-kit'], [], {
      edgeSafe: true,
    })
  ),
};
