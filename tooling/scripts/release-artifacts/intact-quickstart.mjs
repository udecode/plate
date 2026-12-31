import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DOCS_DIR, PLATE_SKILL_PATH } from '../build-package-docs.mjs';
import { installIntactPackedPackagesAsync } from './intact-install.mjs';
import {
  ensureDirectory,
  nodeBinary,
  readJson,
  runCommandAsync,
  writeJson,
} from './release-utils.mjs';
import { runTypeScriptConsumerAsync } from './runners.mjs';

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
    '  insertText,',
    '  isElementNode,',
    '  ParagraphPlugin,',
    '  serializePlainText,',
    '  valueOf,',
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
    '  const at = tx.state.doc.point([1, 0], 6);',
    '  ok(at);',
    "  insertText(tx, 'Plate', { anchor: at, focus: at });",
    '});',
    '',
    'const doc = valueOf(editor);',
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
