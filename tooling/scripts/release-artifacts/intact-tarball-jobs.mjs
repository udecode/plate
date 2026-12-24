import { deepStrictEqual } from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { DOCS_DIR, PLATE_SKILL_PATH } from '../build-package-docs.mjs';
import { resolveEsbuildStrict } from '../vnext-esbuild.mjs';
import { materializeResolvedDependencyClosureAsync } from './peer-proofs.mjs';
import {
  cloneDirectoryAsync,
  ensureDirectory,
  getOptionalPeerNames,
  nodeBinary,
  readJson,
  repoRoot,
  resolvePackageTarget,
  runCommandAsync,
  writeJson,
} from './release-utils.mjs';
import { runTypeScriptConsumerAsync } from './runners.mjs';

export const V53_STARTER_FIXTURE_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'v53-starter'
);

export const EXTERNAL_IMPORT_FIXTURE_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'external-import'
);

export const EXTERNAL_CORPUS_EXPORTS = [
  { maxGzipBytes: 1024, name: 'detectDocumentFormat' },
  { maxGzipBytes: 12_800, name: 'importBlockNote' },
  { maxGzipBytes: 12_800, name: 'importEditorJs' },
  { maxGzipBytes: 12_800, name: 'importLexical' },
  { maxGzipBytes: 12_800, name: 'importProseMirror' },
  { maxGzipBytes: 12_800, name: 'importQuillDelta' },
  { maxGzipBytes: 12_800, name: 'importSlate' },
  { maxGzipBytes: 12_800, name: 'importTiptap' },
];

export const EXTERNAL_CORPUS_FORBIDDEN_INPUTS = [
  'core/schema-dsl',
  'core/schema',
  'core/plugins',
  'core/kit',
  'migrate-v54',
  'migratePlateV54',
  'Excalidraw',
  'migration-builtins',
  'migration-schema',
  'document-migrations',
  'fractional-indexing',
  'node:',
  '/react',
  'parse5',
];

export const EXTERNAL_CORPUS_FORBIDDEN_DOM_RE =
  /(?:^|[^\w.$])(?:window|HTMLElement|DOMParser|setHTMLUnsafe)\b|(?:^|[^\w.$])document\b(?!\s*:)|\bglobalThis\s*\.\s*(?:document|window|DOMParser|HTMLElement)\b|\.(?:createElement|innerHTML|outerHTML|setHTMLUnsafe)\b|['"](?:innerHTML|outerHTML|setHTMLUnsafe)['"]/u;

export const EXTERNAL_CORPUS_EXPECTED_DOCS = {
  blocknote: {
    children: [
      {
        children: [{ text: 'BlockNote Corpus' }],
        id: 'bn-c-h1',
        level: 1,
        textAlign: 'center',
        type: 'heading',
      },
      {
        children: [
          { bold: true, text: 'Styled ' },
          { italic: true, strikethrough: true, text: 'Mix ' },
          {
            children: [{ text: 'BlockNote' }],
            type: 'link',
            url: 'https://blocknotejs.org',
          },
          { text: '' },
        ],
        id: 'bn-c-p1',
        type: 'paragraph',
      },
      {
        checked: true,
        children: [{ text: 'BlockNote task' }],
        id: 'bn-c-li',
        indent: 1,
        listType: 'task',
        type: 'paragraph',
      },
    ],
  },
  editorjs: {
    children: [
      {
        children: [{ text: 'Editor.js Corpus' }],
        id: 'ej-c-h1',
        level: 2,
        textAlign: 'center',
        type: 'heading',
      },
      {
        children: [
          { bold: true, text: 'Rich' },
          { text: ' ' },
          { italic: true, strikethrough: true, text: 'Mix' },
          { text: ' ' },
          {
            children: [{ text: 'Editor.js' }],
            type: 'link',
            url: 'https://editorjs.io',
          },
          { text: ' text' },
        ],
        id: 'ej-c-p1',
        type: 'paragraph',
      },
      {
        children: [{ text: 'Editor.js item' }],
        indent: 1,
        listType: 'bulleted',
        type: 'paragraph',
      },
      {
        children: [{ text: 'echo ok' }],
        id: 'ej-c-code',
        language: 'bash',
        type: 'codeBlock',
      },
    ],
  },
  lexical: {
    children: [
      {
        children: [{ text: 'Lexical Corpus' }],
        level: 1,
        textAlign: 'center',
        type: 'heading',
      },
      {
        children: [
          { bold: true, color: '#2563eb', text: 'Bold' },
          { text: ' ' },
          { italic: true, strikethrough: true, text: 'Mix' },
          { text: ' ' },
          {
            children: [{ text: 'Lexical' }],
            type: 'link',
            url: 'https://lexical.dev',
          },
          { text: '' },
        ],
        type: 'paragraph',
      },
      {
        checked: true,
        children: [{ text: 'Lexical task' }],
        indent: 1,
        listType: 'task',
        type: 'paragraph',
      },
    ],
  },
  prosemirror: {
    children: [
      {
        children: [{ text: 'ProseMirror Corpus' }],
        level: 2,
        textAlign: 'center',
        type: 'heading',
      },
      {
        children: [
          { bold: true, text: 'Strong' },
          { text: ' ' },
          { italic: true, strikethrough: true, text: 'Mix' },
          { text: ' and ' },
          {
            children: [{ text: 'ProseMirror' }],
            type: 'link',
            url: 'https://prosemirror.net',
          },
          { text: '' },
        ],
        type: 'paragraph',
      },
      {
        children: [
          {
            children: [{ text: 'Quoted prose' }],
            type: 'paragraph',
          },
        ],
        type: 'blockquote',
      },
      {
        children: [{ text: 'Second step' }],
        indent: 1,
        listStart: 2,
        listType: 'numbered',
        type: 'paragraph',
      },
      {
        children: [{ text: '' }],
        type: 'horizontalRule',
      },
    ],
  },
  quill: {
    children: [
      {
        children: [{ text: 'Quill Corpus' }],
        level: 1,
        textAlign: 'center',
        type: 'heading',
      },
      {
        children: [
          { bold: true, text: 'Bold' },
          { text: ' ' },
          { italic: true, strikethrough: true, text: 'Mix' },
          { text: ' ' },
          {
            children: [{ text: 'Quill' }],
            type: 'link',
            url: 'https://quilljs.com',
          },
          { text: '' },
        ],
        type: 'paragraph',
      },
      {
        children: [{ text: 'Quill bullet' }],
        indent: 1,
        listType: 'bulleted',
        type: 'paragraph',
      },
      {
        children: [{ text: 'const n = 1;' }],
        language: 'ts',
        type: 'codeBlock',
      },
    ],
  },
  slate: {
    children: [
      {
        children: [{ text: 'Slate Corpus' }],
        id: 'sl-c-h1',
        level: 1,
        textAlign: 'center',
        type: 'heading',
      },
      {
        children: [
          { bold: true, text: 'Bold' },
          { text: ' ' },
          { italic: true, strikethrough: true, text: 'Mix' },
          { text: ' ' },
          {
            children: [{ text: 'Slate' }],
            type: 'link',
            url: 'https://slatejs.org',
          },
          { text: '' },
        ],
        id: 'sl-c-p1',
        type: 'paragraph',
      },
      {
        checked: true,
        children: [{ text: 'Slate task' }],
        id: 'sl-c-todo',
        indent: 1,
        listType: 'task',
        type: 'paragraph',
      },
      {
        children: [
          {
            children: [
              {
                children: [
                  {
                    children: [{ text: 'Col' }],
                    type: 'paragraph',
                  },
                ],
                header: true,
                type: 'tableCell',
              },
              {
                children: [
                  {
                    children: [{ text: 'Val' }],
                    type: 'paragraph',
                  },
                ],
                type: 'tableCell',
              },
            ],
            type: 'tableRow',
          },
        ],
        columnWidths: [140, 220],
        id: 'sl-c-tbl',
        type: 'table',
      },
    ],
  },
  tiptap: {
    children: [
      {
        children: [{ text: 'Tiptap Corpus' }],
        level: 1,
        textAlign: 'center',
        type: 'heading',
      },
      {
        children: [
          { text: 'Hello ' },
          { bold: true, text: 'bold' },
          { text: ' ' },
          { italic: true, strikethrough: true, text: 'mix' },
          { text: ' ' },
          {
            children: [{ text: 'Plate' }],
            type: 'link',
            url: 'https://platejs.org',
          },
          { text: ' ' },
          {
            children: [{ text: '' }],
            label: 'Ada',
            ref: 'ada',
            type: 'mention',
          },
          { text: '' },
        ],
        type: 'paragraph',
      },
      {
        children: [{ text: 'Tiptap item' }],
        indent: 1,
        listType: 'bulleted',
        type: 'paragraph',
      },
      {
        children: [
          {
            children: [
              {
                children: [
                  {
                    children: [{ text: 'Name' }],
                    type: 'paragraph',
                  },
                ],
                header: true,
                type: 'tableCell',
              },
              {
                children: [
                  {
                    children: [{ text: 'Plate' }],
                    type: 'paragraph',
                  },
                ],
                type: 'tableCell',
              },
            ],
            type: 'tableRow',
          },
        ],
        columnWidths: [120, 200],
        type: 'table',
      },
      {
        children: [{ text: 'export const ok = true;' }],
        language: 'ts',
        type: 'codeBlock',
      },
      {
        alt: 'Tiptap diagram',
        children: [{ text: '' }],
        type: 'image',
        url: 'https://cdn.platejs.org/tiptap.png',
        width: 480,
      },
    ],
  },
};

export function stripAutoGeneratedIds(node) {
  if (Array.isArray(node)) return node.map(stripAutoGeneratedIds);
  if (node && typeof node === 'object') {
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === 'id' && typeof value === 'string' && /^n\d+$/u.test(value)) {
        continue;
      }
      out[key] = stripAutoGeneratedIds(value);
    }
    return out;
  }
  return node;
}

export function assertExternalCorpusBundleMetrics({
  activeInputs,
  code,
  gzipBytes,
  maxGzipBytes,
  name,
  rawBytes,
}) {
  const leakedInputs = activeInputs.filter((inputPath) =>
    EXTERNAL_CORPUS_FORBIDDEN_INPUTS.some((token) => inputPath.includes(token))
  );
  if (leakedInputs.length > 0) {
    throw new Error(
      `Packed platejs/migrations export ${name} leaked forbidden closure inputs: ${leakedInputs.join(', ')}`
    );
  }
  const domMatch = EXTERNAL_CORPUS_FORBIDDEN_DOM_RE.exec(code);
  if (domMatch) {
    throw new Error(
      `Packed platejs/migrations export ${name} references forbidden DOM API "${domMatch[0]}"`
    );
  }
  if (gzipBytes > maxGzipBytes) {
    throw new Error(
      `Packed platejs/migrations export ${name} exceeded gzip budget: ${gzipBytes} B > ${maxGzipBytes} B (raw ${rawBytes} B)`
    );
  }
}

export async function auditExternalCorpusExportsAsync({
  entryPath,
  resolveDir,
  exportsList = EXTERNAL_CORPUS_EXPORTS,
}) {
  const esbuild = resolveEsbuildStrict(repoRoot);
  if (!esbuild) {
    throw new Error(
      'Unable to resolve esbuild for intact external corpus metafile audit.'
    );
  }

  const exportMetrics = [];
  for (const { maxGzipBytes, name } of exportsList) {
    const buildResult = await esbuild.build({
      bundle: true,
      format: 'esm',
      metafile: true,
      minify: true,
      stdin: {
        contents: `export { ${name} } from ${JSON.stringify(entryPath)};`,
        loader: 'js',
        resolveDir,
      },
      treeShaking: true,
      write: false,
    });

    const outputFile = buildResult.outputFiles[0];
    const code = outputFile.text;
    const rawBytes = outputFile.contents.length;
    const gzipBytes = gzipSync(outputFile.contents).length;
    const metaOutput = Object.values(buildResult.metafile.outputs)[0];
    const activeInputs = Object.entries(metaOutput.inputs)
      .filter(([, info]) => info.bytesInOutput > 0)
      .map(([inputPath]) => inputPath);

    assertExternalCorpusBundleMetrics({
      activeInputs,
      code,
      gzipBytes,
      maxGzipBytes,
      name,
      rawBytes,
    });

    exportMetrics.push({ gzipBytes, maxGzipBytes, name, rawBytes });
  }

  return exportMetrics;
}

export function assertExternalCorpusResults({
  fixtureDirectory = EXTERNAL_IMPORT_FIXTURE_DIR,
  migrationsModule,
}) {
  const load = (name) =>
    JSON.parse(readFileSync(join(fixtureDirectory, `${name}.json`), 'utf-8'));

  const cases = [
    { detected: null, fn: migrationsModule.importTiptap, name: 'tiptap' },
    {
      detected: null,
      fn: migrationsModule.importProseMirror,
      name: 'prosemirror',
    },
    {
      detected: 'lexical',
      fn: migrationsModule.importLexical,
      name: 'lexical',
    },
    {
      detected: 'blocknote',
      fn: migrationsModule.importBlockNote,
      name: 'blocknote',
    },
    {
      detected: 'quill',
      fn: migrationsModule.importQuillDelta,
      name: 'quill',
    },
    {
      detected: 'editorjs',
      fn: migrationsModule.importEditorJs,
      name: 'editorjs',
    },
    { detected: null, fn: migrationsModule.importSlate, name: 'slate' },
  ];

  const results = {};
  for (const entry of cases) {
    const raw = load(entry.name);
    const detected = migrationsModule.detectDocumentFormat(raw);
    if (detected !== entry.detected) {
      throw new Error(
        `detectDocumentFormat(${entry.name}) returned ${JSON.stringify(detected)}, expected ${JSON.stringify(entry.detected)}`
      );
    }
    const result = entry.fn(raw, { lossPolicy: 'reject' });
    if (result.ok !== true) {
      throw new Error(
        `${entry.name} import failed under reject: ${JSON.stringify(result.diagnostics)}`
      );
    }
    if (result.diagnostics.length !== 0) {
      throw new Error(
        `${entry.name} emitted unexpected diagnostics on clean fixture: ${JSON.stringify(result.diagnostics)}`
      );
    }
    const actualNormalized = stripAutoGeneratedIds(result.document);
    const expected = EXTERNAL_CORPUS_EXPECTED_DOCS[entry.name];
    try {
      deepStrictEqual(actualNormalized, expected);
    } catch {
      throw new Error(
        `${entry.name} imported document mismatch.\nExpected: ${JSON.stringify(expected)}\nReceived: ${JSON.stringify(actualNormalized)}`
      );
    }
    results[entry.name] = result.document;
  }

  return results;
}

async function installIntactPackedPackagesAsync({
  directory,
  packageNames,
  packedPackages,
  stagedDepCache,
  typePackages = ['@types/node'],
}) {
  ensureDirectory(join(directory, 'node_modules'));
  const packedByName = new Map(
    packedPackages.map((item) => [item.packageJson.name, item])
  );
  const queue = [...packageNames];
  const installed = new Set();
  const copyOps = [];
  const dependencyRequests = typePackages.map((name) => ({
    fromDirectory: repoRoot,
    name,
  }));

  while (queue.length > 0) {
    const packageName = queue.shift();
    if (installed.has(packageName)) continue;
    const packedPackage = packedByName.get(packageName);
    if (!packedPackage) {
      throw new Error(`Missing packed package ${packageName}.`);
    }
    installed.add(packageName);

    const destination = join(
      directory,
      'node_modules',
      ...packageName.split('/')
    );
    copyOps.push({
      destination,
      source: packedPackage.packageDirectory,
    });

    const optionalPeers = getOptionalPeerNames(packedPackage.packageJson);
    const requiredDependencies = new Set([
      ...Object.keys(packedPackage.packageJson.dependencies ?? {}),
      ...Object.keys(packedPackage.packageJson.peerDependencies ?? {}).filter(
        (name) => !optionalPeers.has(name)
      ),
    ]);

    for (const dependencyName of requiredDependencies) {
      if (packedByName.has(dependencyName)) {
        queue.push(dependencyName);
        continue;
      }
      dependencyRequests.push({
        fromDirectory: join(repoRoot, packedPackage.packageContract.directory),
        name: dependencyName,
      });
    }
  }

  // Clone packed packages INTACT (preserving dist/docs/ and skills/plate/).
  await Promise.all(
    copyOps.map(({ destination, source }) =>
      cloneDirectoryAsync(source, destination)
    )
  );

  await materializeResolvedDependencyClosureAsync({
    destinationNodeModules: join(directory, 'node_modules'),
    forbiddenPackages: [],
    requests: dependencyRequests,
    stagedDepCache,
    verifiedPackageDirs: new Set(copyOps.map(({ destination }) => destination)),
  });

  return packedByName;
}

function copyFixtureTreeStrippingSuffix(sourceDir, destinationDir) {
  ensureDirectory(destinationDir);
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const srcPath = join(sourceDir, entry.name);
    const outName = entry.name.endsWith('.fixture')
      ? entry.name.slice(0, -'.fixture'.length)
      : entry.name;
    const dstPath = join(destinationDir, outName);
    if (entry.isDirectory()) {
      copyFixtureTreeStrippingSuffix(srcPath, dstPath);
    } else if (entry.isFile()) {
      copyFileSync(srcPath, dstPath);
    }
  }
}

export async function verifyIntactQuickstartAsync({
  directory,
  packedPackages,
  stagedDepCache,
}) {
  ensureDirectory(directory);
  writeJson(join(directory, 'package.json'), {
    name: 'plate-intact-quickstart-consumer',
    private: true,
    type: 'module',
  });

  const packedByName = await installIntactPackedPackagesAsync({
    directory,
    packageNames: ['platejs'],
    packedPackages,
    stagedDepCache,
  });

  const packedPlate = packedByName.get('platejs');
  const installedPlateDir = join(directory, 'node_modules', 'platejs');
  const installedPkgJson = readJson(join(installedPlateDir, 'package.json'));

  if (installedPkgJson.version !== packedPlate.packageJson.version) {
    throw new Error(
      `Intact quickstart resolved platejs@${installedPkgJson.version}, expected packed version ${packedPlate.packageJson.version}.`
    );
  }

  if (process.env.PLATE_SKIP_PACKAGE_DOCS !== '1') {
    const docsDir = join(installedPlateDir, DOCS_DIR);
    if (!existsSync(docsDir) || !statSync(docsDir).isDirectory()) {
      throw new Error(
        `Intact quickstart missing packed ${DOCS_DIR} directory at ${docsDir}.`
      );
    }
    const docsEntries = readdirSync(docsDir);
    if (docsEntries.length === 0) {
      throw new Error(`Intact quickstart packed ${DOCS_DIR} is empty.`);
    }
  }

  const skillEntry = join(installedPlateDir, PLATE_SKILL_PATH);
  if (!existsSync(skillEntry) || statSync(skillEntry).size === 0) {
    throw new Error(
      `Intact quickstart missing packed skill entry at ${PLATE_SKILL_PATH}.`
    );
  }

  const quickstartSource = [
    "import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';",
    'import {',
    '  BoldPlugin,',
    '  createEditor,',
    '  HeadingPlugin,',
    '  isElementNode,',
    '  ParagraphPlugin,',
    '  serializePlainText,',
    '  textInsert,',
    '  valueGet,',
    "} from 'platejs';",
    '',
    'const editor = createEditor({',
    '  initialValue: [',
    "    { type: 'heading', level: 1, children: [{ text: 'Quickstart' }] },",
    "    { type: 'paragraph', children: [{ text: 'Hello ' }] },",
    '  ],',
    '  plugins: [ParagraphPlugin, HeadingPlugin, BoldPlugin],',
    '});',
    '',
    'editor.update((tx) => {',
    "  textInsert(tx, 'Plate', { at: { path: [1, 0], offset: 6 } });",
    '});',
    '',
    'const doc = valueGet(editor);',
    'strictEqual(doc.children.length, 2);',
    'ok(isElementNode(doc.children[0]));',
    "strictEqual(doc.children[0].type, 'heading');",
    'ok(isElementNode(doc.children[1]));',
    "strictEqual(doc.children[1].type, 'paragraph');",
    "deepStrictEqual(doc.children[1].children, [{ text: 'Hello Plate' }]);",
    '',
    'const serialized = serializePlainText(editor);',
    'strictEqual(serialized.diagnostics.length, 0);',
    "strictEqual(serialized.data, 'Quickstart\\nHello Plate');",
    '',
  ].join('\n');

  writeFileSync(join(directory, 'consumer.ts'), quickstartSource);
  writeFileSync(join(directory, 'quickstart.mjs'), quickstartSource);
  writeJson(join(directory, 'tsconfig.json'), {
    compilerOptions: {
      esModuleInterop: true,
      lib: ['ESNext', 'DOM'],
      module: 'ESNext',
      moduleResolution: 'Bundler',
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: 'ES2022',
      types: ['node'],
    },
    files: ['./consumer.ts'],
  });

  await Promise.all([
    runTypeScriptConsumerAsync(directory, 'tsconfig.json'),
    runCommandAsync(nodeBinary, ['quickstart.mjs'], { cwd: directory }),
  ]);
}

export async function verifyIntactV53StarterFixtureAsync({
  directory,
  fixtureDirectory = V53_STARTER_FIXTURE_DIR,
  packedPackages,
  stagedDepCache,
}) {
  ensureDirectory(directory);
  writeJson(join(directory, 'package.json'), {
    name: 'plate-intact-v53-fixture-runner',
    private: true,
    type: 'module',
  });

  const packedByName = await installIntactPackedPackagesAsync({
    directory,
    packageNames: ['platejs', '@platejs/cli'],
    packedPackages,
    stagedDepCache,
    typePackages: ['@types/node', '@types/react', 'react'],
  });

  const packedCli = packedByName.get('@platejs/cli');
  const installedCliDir = join(directory, 'node_modules', '@platejs', 'cli');
  const installedCliPkg = readJson(join(installedCliDir, 'package.json'));
  const cliBinPath = resolvePackageTarget(
    installedCliDir,
    installedCliPkg.bin?.plate ?? './dist/bin.js'
  );

  if (installedCliPkg.version !== packedCli.packageJson.version) {
    throw new Error(
      `Intact v53 fixture resolved @platejs/cli@${installedCliPkg.version}, expected ${packedCli.packageJson.version}.`
    );
  }

  const projectDir = join(directory, 'project');
  copyFixtureTreeStrippingSuffix(fixtureDirectory, projectDir);

  const editorPath = join(projectDir, 'src', 'editor.tsx');
  const pkgPath = join(projectDir, 'package.json');
  const docPath = join(projectDir, 'data', 'v53-document.json');
  const beforeEditor = readFileSync(editorPath, 'utf-8');

  const parseCodemodJson = (label, stdout) => {
    try {
      return JSON.parse(stdout);
    } catch (error) {
      throw new Error(
        `Packed @platejs/cli codemod v53-to-v54 ${label} did not emit valid JSON on stdout (${error instanceof Error ? error.message : String(error)}):\n${stdout}`,
        { cause: error }
      );
    }
  };

  // Pass 1: run packed @platejs/cli codemod v53-to-v54 --json on the pinned v53 starter.
  const pass1 = await runCommandAsync(
    nodeBinary,
    [
      cliBinPath,
      'codemod',
      'v53-to-v54',
      './src',
      '--force',
      '--no-install',
      '--json',
      '--cwd',
      projectDir,
    ],
    { cwd: projectDir }
  );

  const pass1Json = parseCodemodJson('Pass 1', pass1.stdout);
  if (
    pass1Json?.ok !== true ||
    pass1Json?.codemod !== 'v53-to-v54' ||
    pass1Json?.dryRun !== false ||
    typeof pass1Json?.filesChanged !== 'number' ||
    pass1Json.filesChanged <= 0 ||
    !Array.isArray(pass1Json?.changedFiles) ||
    pass1Json.changedFiles.length !== pass1Json.filesChanged ||
    !Array.isArray(pass1Json?.diagnostics) ||
    pass1Json?.packageJson?.changed !== true
  ) {
    throw new Error(
      `Unexpected Pass 1 --json payload from packed @platejs/cli codemod v53-to-v54:\n${JSON.stringify(pass1Json, null, 2)}`
    );
  }

  const afterPass1Editor = readFileSync(editorPath, 'utf-8');
  const afterPass1PkgRaw = readFileSync(pkgPath, 'utf-8');
  const afterPass1Pkg = JSON.parse(afterPass1PkgRaw);

  if (afterPass1Editor === beforeEditor) {
    throw new Error(
      'Packed @platejs/cli codemod v53-to-v54 made no edits to pinned v53 starter src/editor.tsx.'
    );
  }
  for (const legacyToken of [
    '@platejs/core',
    '@platejs/basic-nodes',
    'usePlateEditor',
    'PlateContent',
  ]) {
    if (afterPass1Editor.includes(legacyToken)) {
      throw new Error(
        `Packed @platejs/cli codemod v53-to-v54 left legacy token "${legacyToken}" in src/editor.tsx.`
      );
    }
  }
  if (!afterPass1Editor.includes("from 'platejs/react'")) {
    throw new Error(
      "Packed @platejs/cli codemod v53-to-v54 did not rewrite imports to 'platejs/react'."
    );
  }
  if (!afterPass1Pkg.dependencies?.platejs) {
    throw new Error(
      'Packed @platejs/cli codemod v53-to-v54 did not add platejs to package.json.'
    );
  }
  if (
    afterPass1Pkg.dependencies?.['@platejs/core'] ||
    afterPass1Pkg.dependencies?.['@platejs/basic-nodes']
  ) {
    throw new Error(
      'Packed @platejs/cli codemod v53-to-v54 left retired @platejs/* packages in package.json.'
    );
  }

  // Pass 2: verify idempotency via --json (0 files changed, empty changedFiles, packageJson.changed === false).
  const pass2 = await runCommandAsync(
    nodeBinary,
    [
      cliBinPath,
      'codemod',
      'v53-to-v54',
      './src',
      '--force',
      '--no-install',
      '--json',
      '--cwd',
      projectDir,
    ],
    { cwd: projectDir }
  );

  const pass2Json = parseCodemodJson('Pass 2', pass2.stdout);
  if (
    pass2Json?.ok !== true ||
    pass2Json?.codemod !== 'v53-to-v54' ||
    pass2Json?.dryRun !== false ||
    pass2Json?.filesChanged !== 0 ||
    !Array.isArray(pass2Json?.changedFiles) ||
    pass2Json.changedFiles.length !== 0 ||
    pass2Json?.packageJson?.changed !== false
  ) {
    throw new Error(
      `Expected idempotent Pass 2 --json payload (filesChanged: 0, changedFiles: [], packageJson.changed: false), received:\n${JSON.stringify(pass2Json, null, 2)}`
    );
  }

  const afterPass2Editor = readFileSync(editorPath, 'utf-8');
  const afterPass2PkgRaw = readFileSync(pkgPath, 'utf-8');

  if (afterPass2Editor !== afterPass1Editor) {
    throw new Error(
      'Packed @platejs/cli codemod v53-to-v54 is not idempotent on src/editor.tsx (Pass 2 modified file).'
    );
  }
  if (afterPass2PkgRaw !== afterPass1PkgRaw) {
    throw new Error(
      'Packed @platejs/cli codemod v53-to-v54 is not idempotent on package.json (Pass 2 modified file).'
    );
  }

  // Compile the post-codemod v53 starter fixture against the installed packed
  // platejs tarball and assert zero TypeScript errors.
  writeJson(join(projectDir, 'tsconfig.json'), {
    compilerOptions: {
      esModuleInterop: true,
      jsx: 'react-jsx',
      lib: ['ESNext', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      moduleResolution: 'Bundler',
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: 'ES2022',
      types: ['node'],
    },
    include: ['./src/**/*.ts', './src/**/*.tsx'],
  });
  await runTypeScriptConsumerAsync(projectDir, 'tsconfig.json');

  // Verify packed platejs/migrations migrateV54 on pinned v53 stored document JSON
  // and prove the migrated output loads cleanly into a packed v54 createEditor.
  const verifyMigrateScript = [
    "import { ok, strictEqual } from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    'import {',
    '  BoldPlugin,',
    '  createEditor,',
    '  HeadingPlugin,',
    '  HorizontalRulePlugin,',
    '  LinkPlugin,',
    '  ParagraphPlugin,',
    '  serializePlainText,',
    '  valueGet,',
    "} from 'platejs';",
    "import { migrateV54 } from 'platejs/migrations';",
    '',
    `const rawV53 = JSON.parse(readFileSync(${JSON.stringify(docPath)}, 'utf-8'));`,
    'const migrated = migrateV54({ document: { children: rawV53 } });',
    'const blocks = migrated.document.children;',
    'strictEqual(blocks.length, 3);',
    "strictEqual(blocks[0].type, 'heading');",
    'strictEqual(blocks[0].level, 1);',
    "strictEqual(blocks[1].type, 'paragraph');",
    "const link = blocks[1].children.find((child) => child.type === 'link');",
    'ok(link, "expected converted link element");',
    "strictEqual(link.url, 'https://platejs.org');",
    "strictEqual(blocks[2].type, 'horizontalRule');",
    '',
    'const editor = createEditor({',
    '  initialValue: migrated.document,',
    '  plugins: [ParagraphPlugin, HeadingPlugin, BoldPlugin, LinkPlugin, HorizontalRulePlugin],',
    '});',
    'const loaded = valueGet(editor);',
    'strictEqual(loaded.children.length, 3);',
    'for (const block of loaded.children) {',
    "  strictEqual(typeof block.id, 'string');",
    '  ok(block.id.length > 0);',
    '}',
    'const plain = serializePlainText(editor);',
    "ok(plain.data.includes('Quarterly Roadmap'));",
    "ok(plain.data.includes('typed migrations'));",
    '',
  ].join('\n');

  writeFileSync(join(directory, 'verify-migrate-v54.mjs'), verifyMigrateScript);
  await runCommandAsync(nodeBinary, ['verify-migrate-v54.mjs'], {
    cwd: directory,
  });
}

export async function verifyIntactExternalCorpusSlotAsync({
  directory,
  fixtureDirectory = EXTERNAL_IMPORT_FIXTURE_DIR,
  packedPackages,
  runCorpus,
  stagedDepCache,
} = {}) {
  if (typeof runCorpus === 'function') {
    return await runCorpus({
      directory,
      fixtureDirectory,
      packedPackages,
      stagedDepCache,
    });
  }

  ensureDirectory(directory);
  writeJson(join(directory, 'package.json'), {
    name: 'plate-intact-external-corpus-consumer',
    private: true,
    type: 'module',
  });

  await installIntactPackedPackagesAsync({
    directory,
    packageNames: ['platejs'],
    packedPackages,
    stagedDepCache,
  });

  const installedMigrationsEntry = join(
    directory,
    'node_modules',
    'platejs',
    'dist',
    'migrations',
    'index.js'
  );
  if (!existsSync(installedMigrationsEntry)) {
    throw new Error(
      `Intact external corpus missing packed migrations entry at ${installedMigrationsEntry}.`
    );
  }

  const verifyScript = [
    "import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    'import {',
    '  BaseFontColorPlugin,',
    '  BaseListPlugin,',
    '  BaseTextAlignPlugin,',
    '  BlockquotePlugin,',
    '  BoldPlugin,',
    '  CodeBlockPlugin,',
    '  CodePlugin,',
    '  createEditor,',
    '  HeadingPlugin,',
    '  HorizontalRulePlugin,',
    '  ItalicPlugin,',
    '  LinkPlugin,',
    '  ParagraphPlugin,',
    '  serializePlainText,',
    '  StrikethroughPlugin,',
    '  valueGet,',
    "} from 'platejs';",
    "import { ImagePlugin } from 'platejs/media';",
    "import { MentionPlugin } from 'platejs/mention';",
    'import {',
    '  detectDocumentFormat,',
    '  importBlockNote,',
    '  importEditorJs,',
    '  importLexical,',
    '  importProseMirror,',
    '  importQuillDelta,',
    '  importSlate,',
    '  importTiptap,',
    "} from 'platejs/migrations';",
    "import { TablePlugin } from 'platejs/table';",
    '',
    `const fixtureDir = ${JSON.stringify(fixtureDirectory)};`,
    `const expectedDocs = ${JSON.stringify(EXTERNAL_CORPUS_EXPECTED_DOCS)};`,
    "const load = (name) => JSON.parse(readFileSync(join(fixtureDir, name + '.json'), 'utf-8'));",
    'const stripAutoIds = (node) => {',
    '  if (Array.isArray(node)) return node.map(stripAutoIds);',
    "  if (node && typeof node === 'object') {",
    '    const out = {};',
    '    for (const [k, v] of Object.entries(node)) {',
    "      if (k === 'id' && typeof v === 'string' && /^n\\d+$/u.test(v)) continue;",
    '      out[k] = stripAutoIds(v);',
    '    }',
    '    return out;',
    '  }',
    '  return node;',
    '};',
    'const plugins = [',
    '  ParagraphPlugin,',
    '  HeadingPlugin,',
    '  BlockquotePlugin,',
    '  CodeBlockPlugin,',
    '  HorizontalRulePlugin,',
    '  BaseListPlugin,',
    '  LinkPlugin,',
    '  ImagePlugin,',
    '  MentionPlugin,',
    '  TablePlugin,',
    '  BoldPlugin,',
    '  ItalicPlugin,',
    '  StrikethroughPlugin,',
    '  CodePlugin,',
    '  BaseFontColorPlugin,',
    '  BaseTextAlignPlugin,',
    '];',
    '',
    'const cases = [',
    "  { detected: null, fn: importTiptap, name: 'tiptap' },",
    "  { detected: null, fn: importProseMirror, name: 'prosemirror' },",
    "  { detected: 'lexical', fn: importLexical, name: 'lexical' },",
    "  { detected: 'blocknote', fn: importBlockNote, name: 'blocknote' },",
    "  { detected: 'quill', fn: importQuillDelta, name: 'quill' },",
    "  { detected: 'editorjs', fn: importEditorJs, name: 'editorjs' },",
    "  { detected: null, fn: importSlate, name: 'slate' },",
    '];',
    '',
    'for (const entry of cases) {',
    '  const raw = load(entry.name);',
    "  strictEqual(detectDocumentFormat(raw), entry.detected, 'detectDocumentFormat(' + entry.name + ')');",
    "  const result = entry.fn(raw, { lossPolicy: 'reject' });",
    "  strictEqual(result.ok, true, entry.name + ' import failed: ' + JSON.stringify(result.diagnostics));",
    "  strictEqual(result.diagnostics.length, 0, entry.name + ' unexpected diagnostics');",
    '  deepStrictEqual(stripAutoIds(result.document), expectedDocs[entry.name], entry.name + " deep document mismatch");',
    '  const editor = createEditor({ initialValue: result.document, plugins });',
    '  const doc = valueGet(editor);',
    '  strictEqual(doc.children.length, result.document.children.length);',
    '  const plain = serializePlainText(editor);',
    '  strictEqual(plain.diagnostics.length, 0);',
    '}',
    '',
    '// Script URL stripping is lossless and keeps the label even under reject.',
    'const scriptUrlDoc = {',
    "  type: 'doc',",
    '  content: [',
    '    {',
    "      type: 'paragraph',",
    '      content: [',
    '        {',
    "          type: 'text',",
    "          text: 'click',",
    "          marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],",
    '        },',
    '      ],',
    '    },',
    '  ],',
    '};',
    "const strippedScript = importTiptap(scriptUrlDoc, { lossPolicy: 'reject' });",
    'strictEqual(strippedScript.ok, true);',
    "ok(strippedScript.diagnostics.some((d) => d.code === 'unsafe-url' && d.impact === 'lossless'));",
    "ok(!JSON.stringify(strippedScript.document).includes('javascript:'));",
    'const safeEditor = createEditor({ initialValue: strippedScript.document, plugins });',
    "strictEqual(serializePlainText(safeEditor).data, 'click');",
    '',
    '// Non-script URLs blocked by allowedSchemes are lossy and rejected under reject.',
    'const blockedSchemeDoc = {',
    "  type: 'doc',",
    '  content: [',
    '    {',
    "      type: 'paragraph',",
    '      content: [',
    '        {',
    "          type: 'text',",
    "          text: 'ftp link',",
    "          marks: [{ type: 'link', attrs: { href: 'ftp://example.com/file' } }],",
    '        },',
    '      ],',
    '    },',
    '  ],',
    '};',
    "const rejectedScheme = importTiptap(blockedSchemeDoc, { allowedSchemes: ['https'], lossPolicy: 'reject' });",
    'strictEqual(rejectedScheme.ok, false);',
    "ok(rejectedScheme.diagnostics.some((d) => d.code === 'unsafe-url' && d.impact === 'lossy'));",
    "const allowedScheme = importTiptap(blockedSchemeDoc, { allowedSchemes: ['https'], lossPolicy: 'allow' });",
    'strictEqual(allowedScheme.ok, true);',
    "ok(allowedScheme.diagnostics.some((d) => d.code === 'unsafe-url' && d.impact === 'lossy'));",
    'const schemeEditor = createEditor({ initialValue: allowedScheme.document, plugins });',
    "strictEqual(serializePlainText(schemeEditor).data, 'ftp link');",
    '',
  ].join('\n');

  writeFileSync(join(directory, 'verify-external-corpus.mjs'), verifyScript);
  await runCommandAsync(nodeBinary, ['verify-external-corpus.mjs'], {
    cwd: directory,
  });

  const exportMetrics = await auditExternalCorpusExportsAsync({
    entryPath: installedMigrationsEntry,
    resolveDir: directory,
  });

  return {
    adaptersChecked: 7,
    exports: exportMetrics,
    status: 'verified',
  };
}
