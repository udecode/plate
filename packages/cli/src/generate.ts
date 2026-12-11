import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { EditorSchemaContract } from 'platejs/compiler';

import { build, externalizeBuiltPlatePackages } from './esbuild';
import {
  type CompiledApplicationProperty,
  type CompiledPluginBinding,
  createBindings,
  type ElementBinding,
  type MaterializedProperties,
  needsJsonMaterialization,
  renderGeneratedTypes,
} from './render-types';
import {
  artifactStateRoot,
  canonicalPath,
  compilerDirectoryPrefix,
  findProjectRoot,
  pathFingerprint,
} from './state';
import { findEditorConfig, NativeTypeScriptSession } from './typescript';

export type GenerateEditorOptions = Readonly<{
  check?: boolean;
  cwd?: string;
}>;

type EditorArtifacts = Readonly<{
  entryPath: string;
  schema: EditorSchemaContract;
  schemaPath: string;
  typesPath: string;
}>;

export type GeneratedEditorArtifacts = EditorArtifacts &
  Readonly<{ status: 'generated' | 'upToDate' }>;

export type CompiledEditorArtifacts = EditorArtifacts &
  Readonly<{
    schemaSource: string;
    typesSource: string;
  }>;

type CompiledEditor = Readonly<{
  applicationName: string;
  applicationProperties: readonly CompiledApplicationProperty[];
  bindings: readonly CompiledPluginBinding[];
  pluginExportName: string;
  schema: EditorSchemaContract;
  schemaExportName?: string;
}>;

const ANY_PATH_PATTERN = /.*/;
const CSS_PATH_PATTERN = /\.css$/;
const EDITOR_ENTRY_PATTERN = /^plate:editor$/;
const PORTABLE_SHELL_PATH_PATTERN = /^[./A-Z_a-z\d-]+$/;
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
const SHELL_EXPANSION_PATTERN = /["$`%!\r\n]/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const resolveHelperImportSpecifier = (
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

const bundleEditor = (entryPath: string) => {
  const configPath = findEditorConfig(entryPath);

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
      externalizeBuiltPlatePackages(),
      {
        name: 'plate-empty-styles',
        setup(context) {
          context.onResolve({ filter: CSS_PATH_PATTERN }, ({ path }) => ({
            namespace: 'plate-empty-style',
            path,
          }));
          context.onLoad(
            { filter: ANY_PATH_PATTERN, namespace: 'plate-empty-style' },
            () => ({ contents: 'export default {};', loader: 'js' })
          );
        },
      },
    ],
    sourcemap: false,
    stdin: {
      contents: `import * as editorModule from 'plate:editor';
import { compileEditor, isNominalPluginDescriptor } from 'platejs/compiler';
import { schema as plateSchema } from 'platejs';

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

      return {
        id: plateSchema.handle.property(authored).id,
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
    tsconfig: configPath,
    write: false,
  });
};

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

const readEditor = async (
  entryPath: string,
  cwd: string
): Promise<CompiledEditor> => {
  const result = await bundleEditor(entryPath);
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

  return imported as CompiledEditor;
};

type MaterializationRequest = Readonly<{
  applicationName: string;
  applicationProperties: readonly CompiledApplicationProperty[];
  bindings: readonly ElementBinding[];
  entryPath: string;
  owners: readonly string[];
  pluginExportName: string;
  schema: EditorSchemaContract;
  schemaExportName?: string;
}>;

type MaterializationGroup = Readonly<{
  aliasName: string;
  properties: ReadonlyArray<
    Readonly<{
      key: string;
      propertyId: string;
    }>
  >;
  source: string;
}>;

const materializePropertyGroups = async (
  requests: readonly MaterializationRequest[],
  cwd: string,
  existingSession?: NativeTypeScriptSession
): Promise<readonly MaterializedProperties[]> => {
  const session = existingSession ?? new NativeTypeScriptSession(cwd);
  const ownsSession = !existingSession;
  const helperPaths: string[] = [];
  let prepared: ReadonlyArray<
    Readonly<{
      groups: readonly MaterializationGroup[];
      helper: string;
      helperPath: string;
      nativeAliases: ReadonlyArray<
        Readonly<{
          name: string;
          position: number;
          propertyNames: readonly string[];
        }>
      >;
    }>
  >;

  try {
    prepared = requests.map(
      ({
        applicationName,
        applicationProperties,
        bindings,
        entryPath,
        owners,
        pluginExportName,
        schema,
        schemaExportName,
      }) => {
        const helperPath = session.helperPath(entryPath);

        helperPaths.push(helperPath);
        const entryImport = resolveHelperImportSpecifier(helperPath, entryPath);
        const bindingByType = new Map(
          bindings.map((binding) => [binding.type, binding])
        );
        const applicationOwner = `schema:application:${applicationName}`;
        const groupMap = new Map<
          string,
          {
            aliasName: string;
            properties: Array<{ key: string; propertyId: string }>;
            source: string;
          }
        >();

        const samePropertyKey = (
          left: (typeof schema.properties.byId)[number]['key'],
          right: (typeof schema.properties.byId)[number]['key']
        ) =>
          typeof left === 'string'
            ? left === right
            : typeof right !== 'string' && left.prefix === right.prefix;
        const elementTypeIndex = new Map(
          schema.elements.byType.map((element, index) => [element.type, index])
        );

        schema.properties.byId.forEach((property) => {
          if (!needsJsonMaterialization(property.descriptor)) {
            return;
          }
          if (property.owner === applicationOwner && schemaExportName) {
            const match = applicationProperties.find(
              ({ id }) => id === property.id
            );

            if (!match) return;
            const group = groupMap.get('application') ?? {
              aliasName: '__PlateApplication',
              properties: [],
              source: '__PlateProperties["application"]',
            };

            group.properties.push({
              key: match.localId,
              propertyId: property.id,
            });
            groupMap.set('application', group);
            return;
          }
          const isPrefix = typeof property.key !== 'string';
          const lookupKey =
            typeof property.key === 'string'
              ? property.key
              : property.key.prefix;
          const hasIdentityCollision = schema.properties.byId.some(
            (candidate) =>
              candidate.id !== property.id &&
              candidate.owner === property.owner &&
              candidate.placement === property.placement &&
              samePropertyKey(candidate.key, property.key)
          );
          const ownerIndex = owners.indexOf(property.owner);
          let groupKey: string;
          let aliasName: string;
          let source: string;

          if (property.placement === 'element') {
            const element = hasIdentityCollision
              ? schema.elements.byType.find(({ propertyIds }) =>
                  propertyIds.includes(property.id)
                )
              : undefined;

            if (isPrefix) {
              if (element) {
                const typeIndex = elementTypeIndex.get(element.type) ?? 0;

                groupKey = `elementPrefix:${element.type}`;
                aliasName = `__PlateElementPrefix${typeIndex}`;
                source = `__PlateElementPrefixes<${JSON.stringify(element.type)}>`;
              } else {
                groupKey = `ownerPrefix:${property.owner}`;
                aliasName = `__PlateOwnerPrefix${ownerIndex}`;
                source = `__PlateOwnerPrefixes<${JSON.stringify(property.owner)}>`;
              }
            } else {
              const binding = element
                ? bindingByType.get(element.type)
                : undefined;

              if (binding) {
                const bindingIndex = bindings.indexOf(binding);

                groupKey = `element:${binding.name}`;
                aliasName = `__PlateElement${bindingIndex}`;
                source = `__PlateProperties["elements"][${JSON.stringify(binding.name)}]`;
              } else {
                groupKey = `owner:${property.owner}`;
                aliasName = `__PlateOwner${ownerIndex}`;
                source = `__PlateOwnerProperties<${JSON.stringify(property.owner)}>`;
              }
            }
          } else {
            const parentType = hasIdentityCollision
              ? schema.properties.textAllowedByParentType.find(([, ids]) =>
                  ids.includes(property.id)
                )?.[0]
              : undefined;

            if (isPrefix) {
              if (parentType) {
                const typeIndex = elementTypeIndex.get(parentType) ?? 0;

                groupKey = `textPrefixParent:${parentType}`;
                aliasName = `__PlateTextPrefixParent${typeIndex}`;
                source = `__PlateTextPrefixesByParent<${JSON.stringify(parentType)}>`;
              } else {
                groupKey = `textOwnerPrefix:${property.owner}`;
                aliasName = `__PlateTextOwnerPrefix${ownerIndex}`;
                source = `__PlateTextOwnerPrefixes<${JSON.stringify(property.owner)}>`;
              }
            } else if (parentType) {
              const typeIndex = elementTypeIndex.get(parentType) ?? 0;

              groupKey = `textParent:${parentType}`;
              aliasName = `__PlateTextParent${typeIndex}`;
              source = `__PlateTextByParent<${JSON.stringify(parentType)}>`;
            } else {
              groupKey = `textOwner:${property.owner}`;
              aliasName = `__PlateTextOwner${ownerIndex}`;
              source = `__PlateTextOwnerProperties<${JSON.stringify(property.owner)}>`;
            }
          }
          const group = groupMap.get(groupKey) ?? {
            aliasName,
            properties: [],
            source,
          };

          group.properties.push({ key: lookupKey, propertyId: property.id });
          groupMap.set(groupKey, group);
        });
        const groups: MaterializationGroup[] = [...groupMap.values()];
        const aliases = groups
          .map(({ aliasName, source }) => `type ${aliasName} = ${source};`)
          .join('\n');
        const schemaAlias = schemaExportName
          ? `type __PlateSchema = (typeof EditorModule)[${JSON.stringify(schemaExportName)}];\n`
          : '';
        const propertiesAlias = schemaExportName
          ? 'type __PlateProperties = EditorPropertyTypes<__PlatePlugins, __PlateSchema>;'
          : 'type __PlateProperties = EditorPropertyTypes<__PlatePlugins>;';
        const aliasSource = [
          `type __PlatePlugins = (typeof EditorModule)[${JSON.stringify(pluginExportName)}];`,
          ...(schemaAlias ? [schemaAlias.trimEnd()] : []),
          propertiesAlias,
          'type __PlateOwnerProperties<N extends string> = N extends keyof __PlateProperties["owners"] ? __PlateProperties["owners"][N] : Readonly<Record<never, never>>;',
          'type __PlateOwnerPrefixes<N extends string> = N extends keyof __PlateProperties["ownerPrefixes"] ? __PlateProperties["ownerPrefixes"][N] : Readonly<Record<never, never>>;',
          'type __PlateElementPrefixes<T extends string> = T extends keyof __PlateProperties["elementPrefixes"] ? __PlateProperties["elementPrefixes"][T] : Readonly<Record<never, never>>;',
          'type __PlateTextOwnerProperties<N extends string> = N extends keyof __PlateProperties["textOwners"] ? __PlateProperties["textOwners"][N] : Readonly<Record<never, never>>;',
          'type __PlateTextOwnerPrefixes<N extends string> = N extends keyof __PlateProperties["textOwnerPrefixes"] ? __PlateProperties["textOwnerPrefixes"][N] : Readonly<Record<never, never>>;',
          'type __PlateTextByParent<T extends string> = T extends keyof __PlateProperties["textByParent"] ? __PlateProperties["textByParent"][T] : Readonly<Record<never, never>>;',
          'type __PlateTextPrefixesByParent<T extends string> = T extends keyof __PlateProperties["textPrefixesByParent"] ? __PlateProperties["textPrefixesByParent"][T] : Readonly<Record<never, never>>;',
          aliases,
        ].join('\n');
        const helper = `import type * as EditorModule from ${JSON.stringify(entryImport)};\nimport type { EditorPropertyTypes } from 'platejs/compiler';\n${aliasSource}\n`;
        const nativeAliases = groups.map(({ aliasName, properties }) => ({
          name: aliasName,
          position: helper.indexOf(`type ${aliasName} =`) + 5,
          propertyNames: properties.map(({ key }) => key),
        }));

        return {
          groups,
          helper,
          helperPath,
          nativeAliases,
        };
      }
    );
  } catch (error) {
    session.discardHelpers(helperPaths);
    if (ownsSession) await session.close();
    throw error;
  }

  try {
    const materialized = await session.materialize(
      prepared.map(({ helper, helperPath, nativeAliases }) => ({
        aliases: nativeAliases,
        path: helperPath,
        source: helper,
      }))
    );

    return materialized.map(({ properties }, index) => {
      const request = prepared[index];

      return Object.freeze({
        byPropertyId: Object.freeze(
          Object.fromEntries(
            request.groups.flatMap((group) =>
              group.properties.map(({ key, propertyId }) => [
                propertyId,
                properties[group.aliasName][key],
              ])
            )
          )
        ),
      });
    });
  } finally {
    if (ownsSession) await session.close();
  }
};

const portableShellArgument = (value: string) => {
  if (SHELL_EXPANSION_PATTERN.test(value)) return undefined;

  return PORTABLE_SHELL_PATH_PATTERN.test(value) ? value : `"${value}"`;
};

const generatedHeader = (entryPath: string) => {
  const packageRoot = findProjectRoot(entryPath);
  const configPath = findEditorConfig(entryPath);
  const sourceRoot = existsSync(join(packageRoot, 'package.json'))
    ? packageRoot
    : configPath
      ? dirname(configPath)
      : dirname(entryPath);
  const source = relative(sourceRoot, entryPath).replaceAll('\\', '/');
  const commentSource = JSON.stringify(source)
    .slice(1, -1)
    .replaceAll('*/', '*\\/');
  const argument = portableShellArgument(source);
  const command =
    source === 'src/editor.ts'
      ? 'pnpm exec plate generate'
      : argument
        ? `pnpm exec plate generate -- ${argument}`
        : undefined;

  return `/* Generated by @platejs/cli from ${commentSource}.\n * ${command ? `Regenerate with: ${command}` : 'Regenerate with @platejs/cli using the source path above.'}\n * Do not edit.\n */`;
};

const outputPaths = (entryPath: string) => {
  const extension = extname(entryPath);
  const base = basename(entryPath, extension);
  const directory = dirname(entryPath);

  return {
    schemaPath: join(directory, `${base}.schema.json`),
    typesPath: join(directory, `${base}.generated.ts`),
  };
};

/**
 * Generated artifact paths owned by one editor module.
 *
 * @internal
 */
export const editorArtifactPaths = (entryPath: string) =>
  Object.freeze(Object.values(outputPaths(resolve(entryPath))));

const writeDurableFile = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  const descriptor = openSync(path, 'w');

  try {
    writeFileSync(descriptor, content);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
};

type ArtifactJournal = Readonly<{
  artifacts: ReadonlyArray<
    Readonly<{
      backup: string;
      existed: boolean;
      path: string;
      temporary: string;
    }>
  >;
  phase: 'installed' | 'installing';
  version: 1;
}>;

type ArtifactJournalReference = Readonly<{
  journalPath: string;
  version: 1;
}>;

type ArtifactLock = Readonly<{
  path: string;
}>;

type ArtifactLockOwner = Readonly<{
  pid: number;
  processToken: string;
  token: string;
  version: 1;
}>;

const ARTIFACT_PROCESS_TOKEN = randomUUID();

class SimulatedArtifactProcessInterruptionError extends Error {
  override name = 'SimulatedArtifactProcessInterruptionError';

  constructor() {
    super('simulated process interruption');
  }
}

const artifactBatchFingerprint = (paths: readonly string[]) =>
  createHash('sha256')
    .update(paths.map(canonicalPath).sort().join('\0'))
    .digest('hex')
    .slice(0, 32);

const artifactJournalPath = (paths: readonly string[]) => {
  const sorted = [...paths].sort();

  return join(
    artifactStateRoot(sorted[0]),
    'transactions',
    `${artifactBatchFingerprint(sorted)}.json`
  );
};

const artifactJournalReferencePath = (artifactPath: string) =>
  join(
    artifactStateRoot(artifactPath),
    'artifacts',
    `${pathFingerprint(artifactPath)}.json`
  );

const artifactLockPath = (artifactPath: string) =>
  join(
    artifactStateRoot(artifactPath),
    'locks',
    `artifact-${pathFingerprint(artifactPath)}`
  );

const artifactBatchLockPath = (paths: readonly string[]) => {
  const sorted = [...paths].sort();

  return join(
    artifactStateRoot(sorted[0]),
    'locks',
    `transaction-${artifactBatchFingerprint(sorted)}`
  );
};

const isProcessAlive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

const LOCK_RETRY_ATTEMPTS = 20;
const LOCK_SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

const sleepSync = (ms: number) => {
  Atomics.wait(LOCK_SLEEP_ARRAY, 0, 0, ms);
};

const acquireArtifactLock = (lockPath: string): ArtifactLock => {
  const directory = dirname(lockPath);
  const prefix = `${basename(lockPath)}.`;

  mkdirSync(directory, { recursive: true });
  for (let attempt = 0; attempt <= LOCK_RETRY_ATTEMPTS; attempt++) {
    const token = randomUUID();
    const path = join(directory, `${prefix}${process.pid}-${token}.json`);
    const temporary = `${path}.tmp`;

    try {
      writeDurableFile(
        temporary,
        `${JSON.stringify({ pid: process.pid, processToken: ARTIFACT_PROCESS_TOKEN, token, version: 1 } satisfies ArtifactLockOwner)}\n`
      );
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }

    let retryableContention = false;

    try {
      for (const name of readdirSync(directory)) {
        if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
        const candidate = join(directory, name);

        if (candidate === path) continue;
        let raw: string;

        try {
          raw = readFileSync(candidate, 'utf-8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw error;
        }
        let owner: ArtifactLockOwner | undefined;
        let parsed: Partial<ArtifactLockOwner> | undefined;

        try {
          parsed = JSON.parse(raw) as Partial<ArtifactLockOwner>;
        } catch {
          parsed = undefined;
        }
        if (
          parsed &&
          typeof parsed.version === 'number' &&
          parsed.version !== 1
        ) {
          throw new Error(`Invalid Plate artifact lock: ${candidate}`);
        }
        if (
          parsed?.version === 1 &&
          typeof parsed.pid === 'number' &&
          Number.isSafeInteger(parsed.pid) &&
          parsed.pid > 0 &&
          typeof parsed.processToken === 'string' &&
          typeof parsed.token === 'string'
        ) {
          owner = parsed as ArtifactLockOwner;
        }
        if (owner) {
          if (owner.processToken === ARTIFACT_PROCESS_TOKEN) {
            throw new Error(
              'Another process is already replacing these generated artifacts.'
            );
          }
          if (owner.pid !== process.pid && isProcessAlive(owner.pid)) {
            retryableContention = true;
            break;
          }
        }
        const reclaimed = `${candidate}.stale-${token}`;

        try {
          renameSync(candidate, reclaimed);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw error;
        }
        rmSync(reclaimed, { force: true });
      }

      if (!retryableContention) return { path };
      rmSync(path, { force: true });
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }

    if (attempt === LOCK_RETRY_ATTEMPTS) {
      throw new Error(
        'Another process is already replacing these generated artifacts.'
      );
    }
    const baseDelay = Math.min(10 * (attempt + 1), 50);

    sleepSync(baseDelay + Math.floor(Math.random() * 15));
  }

  throw new Error(
    'Another process is already replacing these generated artifacts.'
  );
};

const releaseArtifactLock = ({ path }: ArtifactLock) => {
  rmSync(path, { force: true });
};

const acquireArtifactPublicationGates = (artifactPaths: readonly string[]) => {
  const locks: ArtifactLock[] = [];

  try {
    [...artifactPaths].sort().forEach((artifactPath) => {
      locks.push(acquireArtifactLock(artifactLockPath(artifactPath)));
    });
  } catch (error) {
    locks.reverse().forEach(releaseArtifactLock);
    throw error;
  }

  return locks;
};

const releaseArtifactPublicationGates = (locks: readonly ArtifactLock[]) => {
  [...locks].reverse().forEach(releaseArtifactLock);
};

const writeArtifactJournal = (path: string, journal: ArtifactJournal) => {
  const temporary = `${path}.${process.pid}-${randomUUID()}.tmp`;

  try {
    writeDurableFile(temporary, `${JSON.stringify(journal)}\n`);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
};

const writeArtifactJournalReference = (
  artifactPath: string,
  journalPath: string
) => {
  const path = artifactJournalReferencePath(artifactPath);
  const temporary = `${path}.${process.pid}-${randomUUID()}.tmp`;

  try {
    writeDurableFile(
      temporary,
      `${JSON.stringify({ journalPath, version: 1 } satisfies ArtifactJournalReference)}\n`
    );
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
};

const readArtifactJournalReference = (artifactPath: string) => {
  const path = artifactJournalReferencePath(artifactPath);

  if (!existsSync(path)) return undefined;
  const reference = JSON.parse(
    readFileSync(path, 'utf-8')
  ) as ArtifactJournalReference;

  if (
    reference.version !== 1 ||
    typeof reference.journalPath !== 'string' ||
    !isAbsolute(reference.journalPath)
  ) {
    throw new Error(`Invalid Plate artifact journal reference: ${path}`);
  }

  return reference;
};

const readArtifactJournal = (
  path: string,
  expectedPaths?: readonly string[]
): ArtifactJournal | undefined => {
  if (!existsSync(path)) return undefined;
  const journal = JSON.parse(readFileSync(path, 'utf-8')) as ArtifactJournal;
  const actual = journal.artifacts.map((artifact) => artifact.path).sort();
  const expected = expectedPaths ? new Set(expectedPaths) : undefined;

  if (
    journal.version !== 1 ||
    (journal.phase !== 'installed' && journal.phase !== 'installing') ||
    actual.length === 0 ||
    new Set(actual).size !== actual.length ||
    (expected && actual.some((value) => !expected.has(value)))
  ) {
    throw new Error(`Invalid Plate artifact journal: ${path}`);
  }

  return journal;
};

const recoverArtifactJournal = (
  path: string,
  expectedPaths: readonly string[]
) => {
  const journal = readArtifactJournal(path, expectedPaths);

  if (!journal) return;
  const alreadyInstalled =
    journal.phase === 'installed' ||
    journal.artifacts.every(
      ({ backup, existed, path: innerPath, temporary }) =>
        existsSync(innerPath) &&
        !existsSync(temporary) &&
        (!existed || existsSync(backup))
    );

  if (alreadyInstalled) {
    journal.artifacts.forEach(({ backup, temporary }) => {
      rmSync(backup, { force: true });
      rmSync(temporary, { force: true });
    });
  } else {
    journal.artifacts.forEach(
      ({ backup, existed, path: innerPath, temporary }) => {
        rmSync(temporary, { force: true });
        if (existsSync(backup)) {
          renameSync(backup, innerPath);
        } else if (!existed) {
          rmSync(innerPath, { force: true });
        } else if (!existsSync(innerPath)) {
          throw new Error(
            `Cannot recover Plate artifact transaction because both the artifact and backup are missing: ${innerPath}`
          );
        }
      }
    );
  }
  // Remove the journal before its references so a crash after deleting one
  // reference cannot replay rollback against a later writer's new files.
  rmSync(path, { force: true });
  new Set(journal.artifacts.map(({ backup }) => dirname(backup))).forEach(
    (directory) => {
      rmSync(directory, { force: true, recursive: true });
    }
  );
  journal.artifacts.forEach(({ path: innerPath2 }) => {
    rmSync(artifactJournalReferencePath(innerPath2), { force: true });
  });
};

const acquireArtifactRecoveryGates = (artifactPaths: readonly string[]) => {
  let paths = [...new Set(artifactPaths.map((path) => resolve(path)))].sort();

  while (true) {
    const gates = acquireArtifactPublicationGates(paths);

    try {
      const journalPaths = new Set<string>();

      paths.forEach((path) => {
        const reference = readArtifactJournalReference(path);

        if (!reference) return;
        // Publication holds this artifact's gate. A missing referenced journal
        // can therefore only belong to a process that died before it made the
        // batch recoverable or changed any artifact.
        if (!existsSync(reference.journalPath)) {
          rmSync(artifactJournalReferencePath(path), { force: true });

          return;
        }
        journalPaths.add(reference.journalPath);
      });
      const recoveredPaths = [...journalPaths].flatMap((journalPath) => {
        const journal = readArtifactJournal(journalPath);

        return journal?.artifacts.map(({ path }) => path) ?? [];
      });
      const nextPaths = [...new Set([...paths, ...recoveredPaths])].sort();

      if (
        nextPaths.length === paths.length &&
        nextPaths.every((path, index) => path === paths[index])
      ) {
        return { gates, journalPaths, paths };
      }
      releaseArtifactPublicationGates(gates);
      paths = nextPaths;
    } catch (error) {
      releaseArtifactPublicationGates(gates);
      throw error;
    }
  }
};

const recoverReferencedArtifactJournals = (
  journalPaths: ReadonlySet<string>
) => {
  journalPaths.forEach((journalPath) => {
    const journal = readArtifactJournal(journalPath);

    if (journal) {
      recoverArtifactJournal(
        journalPath,
        journal.artifacts.map(({ path }) => path)
      );
    }
  });
};

const isCurrent = (path: string, content: string) =>
  existsSync(path) && readFileSync(path, 'utf-8') === content;

const replaceArtifactsWithResult = (
  artifacts: ReadonlyArray<Readonly<{ content: string; path: string }>>,
  {
    afterInstall,
    interruptAfterInstall,
    interruptAfterReference,
    removeBackup = (path) => {
      rmSync(path, { force: true });
    },
    requireAbsentMessage,
  }: Readonly<{
    afterInstall?: (path: string, index: number) => void;
    /** Test-only process interruption point. */
    interruptAfterInstall?: number;
    /** Test-only interruption before artifacts can be modified. */
    interruptAfterReference?: number;
    removeBackup?: (path: string, index: number) => void;
    requireAbsentMessage?: string;
  }> = {}
) => {
  if (artifacts.length === 0) return Object.freeze([] as string[]);
  const paths = artifacts.map(({ path }) => resolve(path));

  if (new Set(paths).size !== paths.length) {
    throw new Error('Plate cannot replace the same generated artifact twice.');
  }
  const journalPath = artifactJournalPath(paths);

  mkdirSync(dirname(journalPath), { recursive: true });
  const recovery = acquireArtifactRecoveryGates(paths);
  let lock: ArtifactLock | undefined;

  try {
    lock =
      paths.length === 1
        ? undefined
        : acquireArtifactLock(artifactBatchLockPath(paths));
    recoverReferencedArtifactJournals(recovery.journalPaths);
    if (!recovery.journalPaths.has(journalPath)) {
      recoverArtifactJournal(journalPath, paths);
    }
    if (requireAbsentMessage && paths.some(existsSync)) {
      throw new Error(requireAbsentMessage);
    }
    // Decide a no-op only while holding every artifact gate. This keeps an
    // unchanged generation serialized with concurrent publishers.
    if (
      artifacts.every(({ content }, index) => isCurrent(paths[index], content))
    ) {
      return Object.freeze([] as string[]);
    }
    const token = `${process.pid}-${randomUUID()}`;
    const prepared = artifacts.flatMap((artifact, index) => {
      const path = paths[index];
      const stagingDirectory = join(artifactStateRoot(path), 'staging', token);
      const artifactFingerprint = pathFingerprint(path);

      return existsSync(path) &&
        readFileSync(path, 'utf-8') === artifact.content
        ? []
        : [
            {
              ...artifact,
              backup: join(stagingDirectory, `${artifactFingerprint}.backup`),
              existed: existsSync(path),
              path,
              temporary: join(
                stagingDirectory,
                `${artifactFingerprint}.generated`
              ),
            },
          ];
    });

    if (prepared.length === 0) return Object.freeze([] as string[]);

    const journal = {
      artifacts: prepared.map(({ backup, existed, path, temporary }) => ({
        backup,
        existed,
        path,
        temporary,
      })),
      phase: 'installing',
      version: 1,
    } satisfies ArtifactJournal;

    // References are harmless until the journal exists. Once it does, every
    // artifact can discover the whole batch before staged bytes or artifacts
    // are modified.
    prepared.forEach(({ path }, index) => {
      writeArtifactJournalReference(path, journalPath);
      if (interruptAfterReference === index) {
        throw new SimulatedArtifactProcessInterruptionError();
      }
    });
    writeArtifactJournal(journalPath, journal);

    try {
      prepared.forEach(({ content, path, temporary }) => {
        mkdirSync(dirname(path), { recursive: true });
        writeDurableFile(temporary, content);
      });
    } catch (error) {
      recoverArtifactJournal(journalPath, paths);
      throw error;
    }

    try {
      prepared.forEach(({ backup, existed, path }) => {
        if (!existed) return;
        const backupTemporary = `${backup}.tmp`;

        try {
          writeDurableFile(backupTemporary, readFileSync(path, 'utf-8'));
          renameSync(backupTemporary, backup);
        } finally {
          rmSync(backupTemporary, { force: true });
        }
      });
      prepared.forEach(({ path, temporary }, index) => {
        renameSync(temporary, path);
        if (interruptAfterInstall === index) {
          throw new SimulatedArtifactProcessInterruptionError();
        }
        afterInstall?.(path, index);
      });
      writeArtifactJournal(journalPath, { ...journal, phase: 'installed' });
    } catch (error) {
      if (error instanceof SimulatedArtifactProcessInterruptionError) {
        throw error;
      }
      recoverArtifactJournal(journalPath, paths);

      throw error;
    }
    const cleanupErrors: string[] = [];

    prepared.forEach(({ backup }, index) => {
      try {
        removeBackup(backup, index);
      } catch (error) {
        cleanupErrors.push(
          error instanceof Error ? error.message : String(error)
        );
      }
    });
    if (cleanupErrors.length > 0) {
      process.stderr.write(
        `Generated artifacts were committed, but backup cleanup failed: ${cleanupErrors.join('; ')}\n`
      );
    } else {
      rmSync(journalPath, { force: true });
      new Set(prepared.map(({ backup }) => dirname(backup))).forEach(
        (directory) => {
          rmSync(directory, { force: true, recursive: true });
        }
      );
      prepared.forEach(({ path }) => {
        rmSync(artifactJournalReferencePath(path), { force: true });
      });
    }
    return Object.freeze(prepared.map(({ path }) => path));
  } finally {
    if (lock) releaseArtifactLock(lock);
    releaseArtifactPublicationGates(recovery.gates);
  }
};

/**
 * Exported only for atomic rollback proof.
 *
 * @internal
 */
export const replaceArtifacts = (
  ...args: Parameters<typeof replaceArtifactsWithResult>
) => replaceArtifactsWithResult(...args).length > 0;

/**
 * Resolve entries and reject overlapping artifact ownership.
 *
 * @internal
 */
export const resolveEditorEntryPaths = (
  entries: readonly string[],
  cwd = process.cwd()
) => {
  const entryPaths = [
    ...new Set(entries.map((entry) => canonicalPath(resolve(cwd, entry)))),
  ];

  if (entryPaths.length === 0) {
    throw new Error('Plate requires at least one editor module.');
  }
  entryPaths.forEach((entryPath) => {
    if (!existsSync(entryPath) || !statSync(entryPath).isFile()) {
      throw new Error(`Plate editor entry does not exist: ${entryPath}`);
    }
  });
  const outputOwners = new Map<string, string>();

  entryPaths.forEach((entryPath) => {
    Object.values(outputPaths(entryPath)).forEach((outputPath) => {
      const owner = outputOwners.get(outputPath);

      if (owner) {
        throw new Error(
          `Plate editor modules produce the same generated artifact: ${owner} and ${entryPath} -> ${outputPath}`
        );
      }
      outputOwners.set(outputPath, entryPath);
    });
  });

  return Object.freeze(entryPaths);
};

/**
 * Compile editors without mutating generated artifacts.
 *
 * @internal
 */
export const compileEditors = async (
  entries: readonly string[],
  options: Pick<GenerateEditorOptions, 'cwd'> = {},
  session?: NativeTypeScriptSession
): Promise<readonly CompiledEditorArtifacts[]> => {
  const cwd = resolve(options.cwd ?? process.cwd());
  const entryPaths = resolveEditorEntryPaths(entries, cwd);
  const editors = await Promise.all(
    entryPaths.map((entryPath) => readEditor(entryPath, cwd))
  );
  const prepared = editors.map((editor, index) => {
    const entryPath = entryPaths[index];
    const { schema } = editor;
    const bindings = createBindings(editor.bindings, schema);
    const owners = [
      ...new Set(schema.properties.byId.map(({ owner }) => owner)),
    ].sort();
    const { schemaPath, typesPath } = outputPaths(entryPath);

    return {
      bindings,
      editor,
      entryPath,
      owners,
      schema,
      schemaPath,
      typesPath,
    };
  });
  const materialized = await materializePropertyGroups(
    prepared.map(({ bindings, editor, entryPath, owners, schema }) => ({
      applicationName: editor.applicationName,
      applicationProperties: editor.applicationProperties,
      bindings,
      entryPath,
      owners,
      pluginExportName: editor.pluginExportName,
      schema,
      ...(editor.schemaExportName
        ? { schemaExportName: editor.schemaExportName }
        : {}),
    })),
    cwd,
    session
  );

  return Object.freeze(
    prepared.map((current, index) => {
      const properties = materialized[index];
      const schemaSource = `${JSON.stringify(current.schema, null, 2)}\n`;
      const typesSource = renderGeneratedTypes(
        generatedHeader(current.entryPath),
        current.schema,
        current.bindings,
        properties,
        current.editor.bindings,
        current.editor.applicationProperties,
        current.editor.applicationName
      );

      return Object.freeze({
        entryPath: current.entryPath,
        schema: current.schema,
        schemaPath: current.schemaPath,
        schemaSource,
        typesPath: current.typesPath,
        typesSource,
      });
    })
  );
};

/**
 * Compile one editor without mutating generated artifacts.
 *
 * @internal
 */
export const compileEditor = async (
  entry: string,
  options: Pick<GenerateEditorOptions, 'cwd'> = {}
): Promise<CompiledEditorArtifacts> => {
  const editors = await compileEditors([entry], options);

  return editors[0];
};

export const generateEditors = async (
  entries: readonly string[],
  options: GenerateEditorOptions = {},
  session?: NativeTypeScriptSession
): Promise<readonly GeneratedEditorArtifacts[]> => {
  const compiled = await compileEditors(entries, options, session);
  const artifacts = compiled.flatMap(
    ({ schemaPath, schemaSource, typesPath, typesSource }) => [
      { content: typesSource, path: typesPath },
      { content: schemaSource, path: schemaPath },
    ]
  );
  let publishedPaths = new Set<string>();

  if (options.check) {
    const recovery = acquireArtifactRecoveryGates(
      artifacts.map(({ path }) => path)
    );
    let stale: string[];

    try {
      recoverReferencedArtifactJournals(recovery.journalPaths);
      stale = artifacts.flatMap(({ content, path }) =>
        isCurrent(path, content) ? [] : [path]
      );
    } finally {
      releaseArtifactPublicationGates(recovery.gates);
    }

    if (stale.length > 0) {
      throw new Error(
        `Generated Plate artifacts are stale:\n${stale
          .map((path) => `- ${path}`)
          .join('\n')}`
      );
    }
  } else {
    publishedPaths = new Set(replaceArtifactsWithResult(artifacts));
  }

  return Object.freeze(
    compiled.map((current) => {
      const {
        schemaSource: _schemaSource,
        typesSource: _typesSource,
        ...innerArtifacts
      } = current;

      return Object.freeze({
        ...innerArtifacts,
        status:
          publishedPaths.has(current.typesPath) ||
          publishedPaths.has(current.schemaPath)
            ? 'generated'
            : 'upToDate',
      });
    })
  );
};

export const generateEditor = async (
  entry: string,
  options: GenerateEditorOptions = {},
  session?: NativeTypeScriptSession
): Promise<GeneratedEditorArtifacts> => {
  const editors = await generateEditors([entry], options, session);

  return editors[0];
};
