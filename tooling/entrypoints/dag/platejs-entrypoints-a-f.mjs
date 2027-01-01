import {
  client,
  directory,
  file,
  headless,
  privateDirectory,
} from './builders.mjs';

export const platejsEntrypointsAF = {
  agent: headless(
    privateDirectory('agent', ['edge-cron', 'engine-kit', 'safety'], [], {
      edgeSafe: true,
    })
  ),
  'agent/artifacts': headless(
    directory(
      'agent/artifacts',
      ['agent', 'agent/prompt', 'core', 'engine-kit'],
      [],
      { edgeSafe: true }
    )
  ),
  'agent/canvas': headless(
    directory(
      'agent/canvas',
      ['agent', 'engine-kit', 'markdown/grammar', 'safety'],
      []
    )
  ),
  'agent/memory': headless(
    directory(
      'agent/memory',
      ['agent', 'edge-crypto', 'engine-kit', 'safety'],
      [],
      { edgeSafe: true }
    )
  ),
  'agent/policy': headless(
    directory(
      'agent/policy',
      ['agent', 'agent/prompt', 'engine-kit', 'safety'],
      [],
      { edgeSafe: true }
    )
  ),
  'agent/prompt': headless(
    directory('agent/prompt', ['safety'], [], { edgeSafe: true })
  ),
  'agent/react': client(
    directory('agent/react', ['agent', 'agent/policy', 'agent/runs'], [], {
      peerDependencies: ['react'],
    })
  ),
  'agent/research': headless(
    directory(
      'agent/research',
      ['agent', 'edge-crypto', 'engine-kit', 'safety'],
      [],
      { edgeSafe: true }
    )
  ),
  'agent/runs': headless(
    directory(
      'agent/runs',
      ['agent', 'agent/policy', 'edge-crypto', 'engine-kit', 'safety'],
      [],
      { edgeSafe: true }
    )
  ),
  'agent/starter': headless(
    directory('agent/starter', ['agent', 'engine-kit', 'safety'], [], {
      edgeSafe: true,
    })
  ),
  ai: headless(
    directory(
      'ai',
      ['core', 'engine-kit', 'labs/lens', 'live-block', 'safety'],
      []
    )
  ),
  'ai/react': client(
    directory(
      'ai/react',
      ['ai', 'core', 'dom', 'markdown/grammar', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react', 'react-dom'],
      }
    )
  ),
  authored: headless(
    directory('authored', ['core', 'kernel-model', 'labs/lens', 'sync'], [])
  ),
  'authored/react': client(
    directory(
      'authored/react',
      ['authored', 'core', 'dom', 'react', 'react-core'],
      [],
      {
        peerDependencies: ['react'],
        runtimeProof: 'plate-plugin-client',
      }
    )
  ),
  board: headless(
    directory('board', ['core', 'spatial'], [], {
      peerDependencies: ['perfect-freehand'],
      runtimeProof: 'plate-plugin',
      runtimeProofPeers: ['platejs/media'],
    })
  ),
  'board/export': client(
    directory('board/export', ['board', 'core'], [], {
      runtimeProof: 'plate-plugin-client',
    })
  ),
  'board/react': client(
    directory(
      'board/react',
      ['board', 'core', 'dom', 'react', 'react-core', 'root', 'spatial'],
      [],
      {
        peerDependencies: ['react', 'react-dom'],
        runtimeProof: 'plate-plugin-client',
        runtimeProofPeers: ['platejs/media'],
      }
    )
  ),
  callout: headless(privateDirectory('features/callout', ['core'], [])),
  'code-block/codemirror': client(
    directory(
      'features/code-block/react/codemirror',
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
    directory(
      'database',
      [
        'core',
        'database/engine',
        'doc-source',
        'engine-kit',
        'exact-number',
        'history',
        'html/engine',
        'sync',
      ],
      [],
      { runtimeProof: 'plate-plugin' }
    )
  ),
  'database/engine': headless(
    file('database/formula-vm', ['engine-kit', 'exact-number'], [], {
      edgeSafe: true,
      public: false,
    })
  ),
  'database/react': client(
    directory(
      'database/react',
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
      'database/records',
      [
        'database/engine',
        'edge-crypto',
        'edge-csv',
        'edge-xml',
        'edge-zip',
        'engine-kit',
        'exact-number',
        'frontmatter-cst',
        'labs/calc',
      ],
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
      'features/dnd/react',
      ['core', 'dnd', 'dom', 'lock', 'react', 'react-core'],
      [],
      { peerDependencies: ['react'], runtimeProof: 'plate-plugin-client' }
    )
  ),
  docx: headless(
    file('docx/index', ['docx-core', 'docx/export', 'docx/import'], [])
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
        'pagination',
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
        'pagination',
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
        'pagination',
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
  'doc-source': headless(
    file('internal/doc-source', [], [], { edgeSafe: true, public: false })
  ),
  'edge-cron': headless(
    privateDirectory('internal/edge-cron', [], [], { edgeSafe: true })
  ),
  'edge-crypto': headless(
    privateDirectory('internal/edge-crypto', [], [], { edgeSafe: true })
  ),
  'edge-csv': headless(
    privateDirectory('internal/edge-csv', ['engine-kit'], [], {
      edgeSafe: true,
    })
  ),
  'edge-xml': headless(
    privateDirectory('internal/edge-xml', ['engine-kit'], [], {
      edgeSafe: true,
    })
  ),
  'edge-zip': headless(
    privateDirectory('internal/edge-zip', ['engine-kit'], [], {
      edgeSafe: true,
    })
  ),
  'engine-kit': headless(
    privateDirectory('internal/engine-kit', [], [], { edgeSafe: true })
  ),
  'exact-number': headless(
    file('internal/exact-number', [], [], { edgeSafe: true, public: false })
  ),
  'external-text-host': client(
    file(
      'features/code-block/react/codemirror/external-text-host',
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
  find: headless(privateDirectory('features/find', ['core'], [])),
  footnote: headless(
    privateDirectory(
      'features/footnote',
      ['core', 'html/engine', 'labs/lens', 'pagination'],
      []
    )
  ),
  'frontmatter-cst': headless(
    file('internal/frontmatter-cst', ['engine-kit', 'exact-number'], [], {
      edgeSafe: true,
      public: false,
    })
  ),
  'labs/approvals': headless(
    directory('approvals', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/calc': headless(directory('calc', ['core'], [], { edgeSafe: true })),
  'labs/citations': headless(
    directory('citations', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/compiler': headless(directory('compiler', ['core'], [])),
  'labs/database/automations': headless(
    directory(
      'database/automations',
      ['database/engine', 'edge-cron', 'edge-crypto', 'engine-kit'],
      [],
      { edgeSafe: true }
    )
  ),
  'labs/deck': headless(
    directory('deck', ['engine-kit'], [], { edgeSafe: true })
  ),
  'labs/diagnostics': headless(
    directory('features/diagnostics', ['core'], [], {
      runtimeProof: 'plate-plugin',
    })
  ),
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
    directory(
      'explainer',
      ['database/records', 'engine-kit', 'live-block', 'safety'],
      [],
      { edgeSafe: true }
    )
  ),
};
