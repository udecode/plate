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

import { DOCS_DIR, PLATE_SKILL_PATH } from '../build-package-docs.mjs';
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

  // Pass 1: run packed @platejs/cli codemod v53-to-v54 on the pinned v53 starter.
  await runCommandAsync(
    nodeBinary,
    [
      cliBinPath,
      'codemod',
      'v53-to-v54',
      './src',
      '--force',
      '--no-install',
      '--cwd',
      projectDir,
    ],
    { cwd: projectDir }
  );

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

  // Pass 2: verify idempotency (0 files changed on second pass).
  const pass2 = await runCommandAsync(
    nodeBinary,
    [
      cliBinPath,
      'codemod',
      'v53-to-v54',
      './src',
      '--force',
      '--no-install',
      '--cwd',
      projectDir,
    ],
    { cwd: projectDir }
  );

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
  if (!/\bTransformed 0 of \d+ files\b/u.test(pass2.stdout)) {
    throw new Error(
      `Expected Pass 2 codemod output to report "Transformed 0 of N files", received:\n${pass2.stdout}`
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

// Phase 2A hook slot: once the 7 standalone external JSON importers land in
// platejs/migrations, wire their packed-tarball corpus replay runner here.
export async function verifyIntactExternalCorpusSlotAsync({
  directory,
  packedPackages,
  runCorpus,
  stagedDepCache,
} = {}) {
  if (typeof runCorpus !== 'function') {
    return { adaptersChecked: 0, status: 'phase-2a-slot' };
  }
  return await runCorpus({ directory, packedPackages, stagedDepCache });
}
