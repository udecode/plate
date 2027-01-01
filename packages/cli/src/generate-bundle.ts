import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { EditorSchemaContract } from './compiler';
import {
  build,
  emptyStylesPlugin,
  externalizeBuiltPlatePackages,
} from './esbuild';
import type {
  CompiledApplicationProperty,
  CompiledPluginBinding,
} from './render-types';
import { compilerDirectoryPrefix } from './state';
import { findEditorConfig } from './typescript';

export type EvaluatedEditorContract = Readonly<{
  applicationName: string;
  applicationProperties: readonly CompiledApplicationProperty[];
  bindings: readonly CompiledPluginBinding[];
  pluginExportName: string;
  schema: EditorSchemaContract;
  schemaExportName?: string;
}>;

const EDITOR_ENTRY_PATTERN = /^plate:editor$/;
const RUNTIME_IMPORT_EXTENSIONS: Readonly<Record<string, string>> = {
  '.cjs': '.cjs',
  '.cts': '.cjs',
  '.ctsx': '.cjs',
  '.js': '.js',
  '.jsx': '.js',
  '.mjs': '.mjs',
  '.mts': '.mjs',
  '.mtsx': '.mjs',
  '.ts': '.js',
  '.tsx': '.js',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const resolveHelperImportSpecifier = (
  helperPath: string,
  entryPath: string
) => {
  const extension = extname(entryPath);
  const runtimeExtension =
    RUNTIME_IMPORT_EXTENSIONS[extension.toLowerCase()] ?? extension;
  const targetPath = extension
    ? `${entryPath.slice(0, -extension.length)}${runtimeExtension}`
    : entryPath;
  const relativeEntry = relative(dirname(helperPath), targetPath).replaceAll(
    '\\',
    '/'
  );

  return relativeEntry.startsWith('.') ? relativeEntry : `./${relativeEntry}`;
};

const bundleEditor = (entryPath: string, configPath?: string | null) => {
  const resolvedConfig =
    configPath === undefined
      ? findEditorConfig(entryPath)
      : (configPath ?? undefined);

  return build({
    banner: {
      js: `import { createRequire as __plateCreateRequire } from 'node:module'; const __plateEntryUrl = ${JSON.stringify(pathToFileURL(entryPath).href)}; const require = __plateCreateRequire(__plateEntryUrl); const __plateImportMetaResolve = (specifier) => import.meta.resolve(specifier, __plateEntryUrl);`,
    },
    bundle: true,
    conditions: ['production'],
    define: {
      'import.meta.dirname': JSON.stringify(dirname(entryPath)),
      'import.meta.filename': JSON.stringify(entryPath),
      'import.meta.resolve': '__plateImportMetaResolve',
      'import.meta.url': JSON.stringify(pathToFileURL(entryPath).href),
    },
    format: 'esm',
    jsx: 'automatic',
    logLevel: 'silent',
    logOverride: { 'ignored-bare-import': 'silent' },
    mainFields: ['module', 'main'],
    platform: 'node',
    plugins: [
      {
        name: 'plate-editor-entry',
        setup(context) {
          context.onResolve({ filter: EDITOR_ENTRY_PATTERN }, () => ({
            path: entryPath,
          }));
        },
      },
      externalizeBuiltPlatePackages(entryPath),
      emptyStylesPlugin(),
    ],
    sourcemap: false,
    stdin: {
      contents: `import * as editorModule from 'plate:editor';
import {
  compileEditor,
  computeSchemaPropertyId,
  isNominalPluginDescriptor,
} from ${JSON.stringify(compilerPath)};

const entryLabel = ${JSON.stringify(`Plate editor entry "${entryPath}"`)};
const exports = Object.entries(editorModule);
const formatCandidates = (candidates) =>
  candidates.length === 0
    ? ''
    : ' candidates (' + candidates.map(([name]) => name).join(', ') + ')';
const pluginCandidates = exports.filter(([, value]) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(isNominalPluginDescriptor)
);

if (pluginCandidates.length !== 1) {
  throw new TypeError(
    entryLabel +
      ' must export exactly one Plate plugin tuple; found ' +
      pluginCandidates.length +
      formatCandidates(pluginCandidates) +
      '.'
  );
}
const [pluginExportName, plugins] = pluginCandidates[0];
const schemaFields = new Set(['id', 'overrides', 'properties', 'root', 'unknown', 'version']);
const isRecord = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const looksLikeApplicationSchema = (value) => {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);

  if (
    keys.length === 0 ||
    keys.some((key) => !schemaFields.has(key)) ||
    ((value.id === undefined) !== (value.version === undefined)) ||
    (value.id !== undefined &&
      (typeof value.id !== 'string' ||
        value.id.length === 0 ||
        typeof value.version !== 'number')) ||
    (value.overrides !== undefined && !Array.isArray(value.overrides)) ||
    (value.properties !== undefined &&
      (!isRecord(value.properties) ||
        Object.values(value.properties).some(
          (property) => !isRecord(property)
        ))) ||
    (value.root !== undefined &&
      value.root !== null &&
      (!isRecord(value.root) ||
        !isRecord(value.root.allowed) ||
        typeof value.root.allowed.kind !== 'string')) ||
    (value.unknown !== undefined &&
      value.unknown !== 'preserve' &&
      value.unknown !== 'reject')
  ) {
    return false;
  }

  return true;
};
const schemaCandidates = exports.filter(([, value]) =>
  looksLikeApplicationSchema(value)
);

if (schemaCandidates.length > 1) {
  throw new TypeError(
    entryLabel +
      ' must export at most one Plate application schema; found ' +
      schemaCandidates.length +
      formatCandidates(schemaCandidates) +
      '.'
  );
}
const schemaExportName = schemaCandidates[0]?.[0];
const applicationSchema = schemaCandidates[0]?.[1];
const { bindings, schema } = compileEditor({ plugins, schema: applicationSchema });

export default {
  applicationName: applicationSchema?.id ?? 'editor',
  applicationProperties: Object.entries(applicationSchema?.properties ?? {}).map(
    ([localId, property]) => {
      const authored = {
        ...property,
        ...('key' in property ? {} : { key: localId }),
      };
      const placement = authored.placement === 'text' ? 'text' : 'element';
      const target = authored.target ?? null;

      return {
        id: computeSchemaPropertyId({
          key: authored.key,
          placement,
          target,
        }),
        key: authored.key,
        localId,
      };
    }
  ),
  bindings,
  pluginExportName,
  schema,
  ...(schemaExportName ? { schemaExportName } : {}),
};
`,
      loader: 'ts',
      resolveDir: dirname(entryPath),
      sourcefile: 'plate-codegen-entry.ts',
    },
    tsconfig: resolvedConfig,
    write: false,
  });
};

const compilerPath = fileURLToPath(
  new URL(
    import.meta.url.endsWith('.ts')
      ? './compiler/index.ts'
      : './compiler/index.js',
    import.meta.url
  )
);

const evaluationWorkerPath = fileURLToPath(
  new URL(
    import.meta.url.endsWith('.ts')
      ? './evaluation-worker.ts'
      : './evaluation-worker.js',
    import.meta.url
  )
);

const evaluateEditor = (bundlePath: string, resultPath: string, cwd: string) =>
  new Promise<void>((resolvePromise, reject) => {
    execFile(
      process.execPath,
      [
        '--experimental-import-meta-resolve',
        evaluationWorkerPath,
        bundlePath,
        resultPath,
      ],
      { cwd, maxBuffer: 16 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        if (!error) {
          resolvePromise();
          return;
        }
        reject(
          new Error(
            stderr.trim() ||
              `Plate could not evaluate the bundled editor entry: ${error.message}`
          )
        );
      }
    );
  });

let directBunEvaluationEnabled = false;
let emptyStylesBunPluginRegistered = false;

/**
 * Enable direct in-process Bun module evaluation for one-shot CLI invocations,
 * avoiding a multi-megabyte esbuild bundle + child process spawn.
 *
 * @internal
 */
export const enableDirectBunEvaluation = () => {
  directBunEvaluationEnabled = true;
};

const SCHEMA_FIELDS = new Set([
  'id',
  'overrides',
  'properties',
  'root',
  'unknown',
  'version',
]);

const looksLikeApplicationSchema = (
  value: unknown
): value is Record<string, unknown> => {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);

  if (
    keys.length === 0 ||
    keys.some((key) => !SCHEMA_FIELDS.has(key)) ||
    (value.id === undefined) !== (value.version === undefined) ||
    (value.id !== undefined &&
      (typeof value.id !== 'string' ||
        value.id.length === 0 ||
        typeof value.version !== 'number')) ||
    (value.overrides !== undefined && !Array.isArray(value.overrides)) ||
    (value.properties !== undefined &&
      (!isRecord(value.properties) ||
        Object.values(value.properties).some(
          (property) => !isRecord(property)
        ))) ||
    (value.root !== undefined &&
      value.root !== null &&
      (!isRecord(value.root) ||
        !isRecord(value.root.allowed) ||
        typeof value.root.allowed.kind !== 'string')) ||
    (value.unknown !== undefined &&
      value.unknown !== 'preserve' &&
      value.unknown !== 'reject')
  ) {
    return false;
  }

  return true;
};

const readEditorDirectWithBun = async (
  entryPath: string
): Promise<EvaluatedEditorContract | null> => {
  if (typeof Bun === 'undefined') return null;

  if (!emptyStylesBunPluginRegistered) {
    emptyStylesBunPluginRegistered = true;
    Bun.plugin({
      name: 'plate-cli-empty-styles',
      setup(pluginBuild) {
        pluginBuild.onLoad({ filter: /\.(?:css|less|s[ac]ss)$/ }, () => ({
          contents: 'export default {};',
          loader: 'js',
        }));
      },
    });
  }

  let editorModule: Record<string, unknown>;
  let compilerModule: {
    compileEditor: (options: {
      plugins: readonly unknown[];
      schema?: unknown;
    }) => {
      bindings: readonly CompiledPluginBinding[];
      schema: EditorSchemaContract;
    };
    isNominalPluginDescriptor: (value: unknown) => boolean;
  };
  let plateModule: {
    schema: {
      handle: {
        property: (authored: Record<string, unknown>) => { id: string };
      };
    };
  };

  try {
    const entryDir = dirname(entryPath);
    // Direct imports cannot rebind the compiler's peer. Use the app-anchored
    // bundle when the CLI is outside the project or has a different peer.
    if (
      Bun.resolveSync('platejs/core', entryDir) !==
      Bun.resolveSync('platejs/core', dirname(compilerPath))
    ) {
      return null;
    }
    const plateResolved = Bun.resolveSync('platejs', entryDir);
    [editorModule, compilerModule, plateModule] = await Promise.all([
      import(pathToFileURL(entryPath).href) as Promise<Record<string, unknown>>,
      import(pathToFileURL(compilerPath).href) as Promise<
        typeof compilerModule
      >,
      import(pathToFileURL(plateResolved).href) as Promise<typeof plateModule>,
    ]);
  } catch {
    // Fall back to esbuild + isolated worker for non-standard module graphs.
    return null;
  }

  const entryLabel = `Plate editor entry "${entryPath}"`;
  const exports = Object.entries(editorModule);
  const formatCandidates = (
    candidates: ReadonlyArray<readonly [string, unknown]>
  ) =>
    candidates.length === 0
      ? ''
      : ` candidates (${candidates.map(([name]) => name).join(', ')})`;
  const pluginCandidates = exports.filter(
    ([, value]) =>
      Array.isArray(value) &&
      value.length > 0 &&
      value.every(compilerModule.isNominalPluginDescriptor)
  );

  if (pluginCandidates.length !== 1) {
    throw new TypeError(
      `${entryLabel} must export exactly one Plate plugin tuple; found ${pluginCandidates.length}${formatCandidates(pluginCandidates)}.`
    );
  }

  const [pluginExportName, plugins] = pluginCandidates[0] as [
    string,
    readonly unknown[],
  ];
  const schemaCandidates = exports.filter(([, value]) =>
    looksLikeApplicationSchema(value)
  );

  if (schemaCandidates.length > 1) {
    throw new TypeError(
      `${entryLabel} must export at most one Plate application schema; found ${schemaCandidates.length}${formatCandidates(schemaCandidates)}.`
    );
  }

  const schemaExportName = schemaCandidates[0]?.[0];
  const applicationSchema = schemaCandidates[0]?.[1] as
    | {
        id?: string;
        properties?: Record<string, Record<string, unknown>>;
      }
    | undefined;
  const { bindings, schema } = compilerModule.compileEditor({
    plugins,
    schema: applicationSchema,
  });

  return {
    applicationName: applicationSchema?.id ?? 'editor',
    applicationProperties: Object.entries(
      applicationSchema?.properties ?? {}
    ).map(([localId, property]) => {
      const authored = {
        ...property,
        ...('key' in property ? {} : { key: localId }),
      };

      return {
        id: plateModule.schema.handle.property(authored).id,
        key: String(authored.key),
        localId,
      };
    }),
    bindings,
    pluginExportName,
    schema,
    ...(schemaExportName ? { schemaExportName } : {}),
  };
};

export const readEditor = async (
  entryPath: string,
  cwd: string,
  configPath?: string | null
): Promise<EvaluatedEditorContract> => {
  if (directBunEvaluationEnabled) {
    const direct = await readEditorDirectWithBun(entryPath);

    if (direct) return direct;
  }

  const result = await bundleEditor(entryPath, configPath);
  const output = result.outputFiles?.[0];

  if (!output) throw new Error(`Plate could not bundle "${entryPath}".`);
  const outputDirectory = mkdtempSync(compilerDirectoryPrefix(entryPath));
  const outputPath = join(outputDirectory, 'editor.mjs');
  const resultPath = join(outputDirectory, 'editor.json');
  let imported: unknown;

  try {
    writeFileSync(outputPath, output.text, 'utf-8');
    await evaluateEditor(outputPath, resultPath, cwd);
    imported = JSON.parse(readFileSync(resultPath, 'utf-8'));
  } finally {
    rmSync(outputDirectory, { force: true, recursive: true });
  }

  if (
    !isRecord(imported) ||
    typeof imported.applicationName !== 'string' ||
    imported.applicationName.length === 0 ||
    !Array.isArray(imported.bindings) ||
    !Array.isArray(imported.applicationProperties) ||
    typeof imported.pluginExportName !== 'string' ||
    imported.pluginExportName.length === 0 ||
    !isRecord(imported.schema)
  ) {
    throw new Error(
      `Plate editor entry "${entryPath}" did not produce a valid compiled editor contract.`
    );
  }

  return imported as EvaluatedEditorContract;
};
