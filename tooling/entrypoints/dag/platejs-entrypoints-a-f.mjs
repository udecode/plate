import { client, directory, headless, privateDirectory } from './builders.mjs';

export const platejsEntrypointsAF = {
  ai: headless(
    directory(
      'features/ai',
      [
        'ai/blocks',
        'authored',
        'core',
        'diff',
        'explainer',
        'ink',
        'lens',
        'markdown',
      ],
      []
    )
  ),
  'ai/artifacts': headless(
    directory('ai/artifacts', ['ai/prompt'], [], { edgeSafe: true })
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
  'ai/policy': headless(
    directory('ai/policy', ['ai/prompt'], [], { edgeSafe: true })
  ),
  'ai/prompt': headless(directory('ai/prompt', [], [], { edgeSafe: true })),
  'ai/react': client(
    directory(
      'subpaths/ai/react',
      ['ai', 'ai/workspace', 'core', 'dom', 'react', 'react-core'],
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
  authored: headless(directory('authored', ['core', 'lens'], [])),
  'authored/collab': headless(
    directory('authored/collab', ['authored', 'core', 'sync'], [])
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
  board: headless(
    directory('features/board', ['core', 'spatial'], [], {
      peerDependencies: ['fractional-indexing', 'perfect-freehand'],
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
      'features/comments/react',
      ['comments', 'core', 'interchange', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      }
    )
  ),
  compiler: headless(directory('compiler', ['core'], [])),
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
      ['core', 'dnd', 'dom', 'react', 'react-core', 'table'],
      [],
      { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
    )
  ),
  'doc-audio': headless(directory('doc-audio', [], [], { edgeSafe: true })),
  'doc-share': headless(directory('doc-share', [], [], { edgeSafe: true })),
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
  'docx/paste': client(
    directory('docx/paste', ['core', 'docx-core', 'html'], [])
  ),
  dom: client(directory('dom', ['core'], [])),
  'e2ee-vault': headless(
    directory('e2ee-vault', ['sync-e2ee'], [], { edgeSafe: true })
  ),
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
    directory('features/field/react', ['field', 'react', 'react-core'], [], {
      runtimeProof: 'plate-plugin-client',
    })
  ),
  find: headless(
    directory('features/find', ['core', 'search'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  footnote: headless(
    directory('features/footnote', ['core', 'lens', 'pagination-core'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
  'footnote/react': client(
    directory(
      'features/footnote/react',
      ['core', 'dom', 'footnote', 'pagination-core', 'react', 'react-core'],
      [],
      { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
    )
  ),
};
