import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  copyFixtureTreeStrippingSuffix,
  installIntactPackedPackagesAsync,
} from './intact-install.mjs';
import {
  ensureDirectory,
  nodeBinary,
  readJson,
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

function parseCodemodJson(label, stdout) {
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(
      `Packed @platejs/cli codemod v53-to-v54 ${label} did not emit valid JSON on stdout (${error instanceof Error ? error.message : String(error)}):\n${stdout}`,
      { cause: error }
    );
  }
}

function buildVerifyMigrateV54Script(docPath) {
  return [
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
    '  valueOf,',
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
    'const loaded = valueOf(editor);',
    'strictEqual(loaded.children.length, 3);',
    "strictEqual(loaded.children[0].type, 'heading');",
    "strictEqual(loaded.children[1].type, 'paragraph');",
    "strictEqual(loaded.children[2].type, 'horizontalRule');",
    'const plain = serializePlainText(editor);',
    "ok(plain.data.includes('Quarterly Roadmap'));",
    "ok(plain.data.includes('typed migrations'));",
    '',
  ].join('\n');
}

async function runV53CodemodAndTypecheckAsync({ cliBinPath, projectDir }) {
  const editorPath = join(projectDir, 'src', 'editor.tsx');
  const pkgPath = join(projectDir, 'package.json');
  const beforeEditor = readFileSync(editorPath, 'utf-8');
  const codemodArgs = [
    cliBinPath,
    'codemod',
    'v53-to-v54',
    './src',
    '--force',
    '--no-install',
    '--json',
    '--cwd',
    projectDir,
  ];

  // Pass 1: run packed @platejs/cli codemod v53-to-v54 --json on the pinned v53 starter.
  const pass1 = await runCommandAsync(nodeBinary, codemodArgs, {
    cwd: projectDir,
  });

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
  const pass2 = await runCommandAsync(nodeBinary, codemodArgs, {
    cwd: projectDir,
  });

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

  const docPath = join(projectDir, 'data', 'v53-document.json');
  writeFileSync(
    join(directory, 'verify-migrate-v54.mjs'),
    buildVerifyMigrateV54Script(docPath)
  );

  // verify-migrate-v54.mjs reads only immutable data/v53-document.json and installed platejs/migrations.
  await Promise.all([
    runV53CodemodAndTypecheckAsync({ cliBinPath, projectDir }),
    runCommandAsync(nodeBinary, ['verify-migrate-v54.mjs'], {
      cwd: directory,
    }),
  ]);
}
