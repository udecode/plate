import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  cloneDirectoryAsync,
  ensureDirectory,
  javascriptExtensionPattern,
  nodeBinary,
  repoRoot,
  runCommandAsync,
  spawnAsync,
  walkFiles,
  writeJson,
} from './release-utils.mjs';

export async function verifyPackedCliGenerateAsync({
  cliBinPath,
  consumerDirectory,
  module,
  moduleResolution,
  name,
}) {
  const projectDirectory = join(consumerDirectory, name);
  const entryPath = join(projectDirectory, 'editor.ts');
  const typesPath = join(projectDirectory, 'editor.generated.ts');
  const schemaPath = join(projectDirectory, 'editor.schema.json');

  ensureDirectory(projectDirectory);
  writeJson(join(projectDirectory, 'package.json'), {
    name: `plite-release-${name}`,
    private: true,
    type: 'module',
  });
  writeJson(join(projectDirectory, 'tsconfig.json'), {
    compilerOptions: {
      jsx: 'react-jsx',
      module,
      moduleResolution,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: 'ES2022',
    },
    include: ['./**/*'],
  });
  writeFileSync(
    entryPath,
    [
      "import { definePlugin, property, schema as s, schemaContribution } from 'platejs';",
      '',
      'const ParagraphPlugin = definePlugin({',
      '  build: () => [',
      '    schemaContribution(',
      '      {',
      '        element: {',
      "          content: s.content.text({ default: 'text', min: 1 }),",
      '          properties: {',
      '            meta: property.json({',
      '              validate: (value: unknown): value is { tag: string } =>',
      "                typeof value === 'object' && value !== null && 'tag' in value,",
      '              validationVersion: 1,',
      '            }),',
      '          },',
      "          type: 'paragraph',",
      '        },',
      '      },',
      "      'paragraph'",
      '    ),',
      '  ],',
      "  key: 'paragraph',",
      '});',
      '',
      'export const EditorKit = [ParagraphPlugin] as const;',
      '',
    ].join('\n')
  );

  await runCommandAsync(nodeBinary, [cliBinPath, 'generate', 'editor.ts'], {
    cwd: projectDirectory,
  });

  if (!existsSync(typesPath) || !existsSync(schemaPath)) {
    throw new Error(
      `${name}: packed @platejs/cli generate did not write editor.generated.ts and editor.schema.json.`
    );
  }

  const generatedTypes = readFileSync(typesPath, 'utf-8');
  const generatedSchema = readFileSync(schemaPath, 'utf-8');

  if (!generatedTypes.includes('readonly meta?: { readonly tag: string; };')) {
    throw new Error(
      `${name}: generated types did not materialize the JSON property shape.`
    );
  }

  const typesMtime = statSync(typesPath).mtimeMs;
  const schemaMtime = statSync(schemaPath).mtimeMs;
  const staleDirectory = join(consumerDirectory, `${name}-stale`);
  const staleTypesPath = join(staleDirectory, 'editor.generated.ts');
  await cloneDirectoryAsync(projectDirectory, staleDirectory, {
    symlinkFree: true,
  });
  const staleTypes = `${generatedTypes}\n// stale-release-check\n`;
  writeFileSync(staleTypesPath, staleTypes);

  const [, staleResult] = await Promise.all([
    runCommandAsync(
      nodeBinary,
      [cliBinPath, 'generate', '--check', 'editor.ts'],
      {
        cwd: projectDirectory,
      }
    ),
    spawnAsync(nodeBinary, [cliBinPath, 'generate', '--check', 'editor.ts'], {
      cwd: staleDirectory,
      env: { ...process.env, CI: 'true' },
    }),
  ]);

  if (
    statSync(typesPath).mtimeMs !== typesMtime ||
    statSync(schemaPath).mtimeMs !== schemaMtime ||
    readFileSync(typesPath, 'utf-8') !== generatedTypes ||
    readFileSync(schemaPath, 'utf-8') !== generatedSchema
  ) {
    throw new Error(
      `${name}: packed @platejs/cli generate --check rewrote clean artifacts.`
    );
  }

  if (staleResult.error) throw staleResult.error;
  if (staleResult.status !== 1) {
    throw new Error(
      `${name}: expected generate --check on stale artifact to exit 1, received ${staleResult.status ?? staleResult.signal}.`
    );
  }
  if (readFileSync(staleTypesPath, 'utf-8') !== staleTypes) {
    throw new Error(
      `${name}: packed @platejs/cli generate --check rewrote a stale artifact.`
    );
  }
}

export async function bundleConsumerEntryAsync(
  consumerDirectory,
  entryName,
  externals
) {
  if (globalThis.Bun?.build) {
    const result = await globalThis.Bun.build({
      entrypoints: [join(consumerDirectory, entryName)],
      external: externals,
      format: 'esm',
      minify: true,
      target: 'node',
      tsconfig: join(consumerDirectory, 'tsconfig.bundler.json'),
    });
    if (!result.success) {
      const detail = result.logs.map((entry) => entry.message).join('\n');
      throw new Error(
        `${entryName}: Bun.build failed${detail ? `\n${detail}` : ''}`
      );
    }
    if (result.outputs.length !== 1) {
      throw new Error(
        `${entryName}: expected one bundled JavaScript output, found ${result.outputs.length}`
      );
    }
    return result.outputs[0].text();
  }

  const outputDirectory = join(
    consumerDirectory,
    `bundle-${entryName.replace(/\W+/g, '-')}`
  );

  const externalArguments = externals.flatMap((specifier) => [
    '--external',
    specifier,
  ]);

  await runCommandAsync(
    join(repoRoot, 'node_modules', '.bin', 'bun'),
    [
      'build',
      entryName,
      '--format=esm',
      '--target=node',
      '--outdir',
      outputDirectory,
      '--tsconfig-override=tsconfig.bundler.json',
      '--minify',
      ...externalArguments,
    ],
    { cwd: consumerDirectory }
  );

  const outputs = walkFiles(outputDirectory).filter((file) =>
    javascriptExtensionPattern.test(file)
  );

  if (outputs.length !== 1) {
    throw new Error(
      `${entryName}: expected one bundled JavaScript output, found ${outputs.length}`
    );
  }

  return readFileSync(outputs[0], 'utf-8');
}
