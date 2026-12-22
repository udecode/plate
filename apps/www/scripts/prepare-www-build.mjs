import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeApiReferenceManifestInputHash,
  readFreshApiReferenceCache,
  readFreshApiReferenceCacheByStat,
  writeApiReferenceCache,
} from './build-api-reference.mts';
import {
  computeComponentPropsInputHash,
  readFreshComponentPropsCache,
} from './build-component-props.mts';
import { ensureRegistry } from './registry-cache.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const defaultAppRoot = path.resolve(import.meta.dirname, '..');

export const WWW_BUILD_CACHE_REL_DIR = 'node_modules/.cache/plate-www';
export const DOCS_SOURCE_CACHE_SCHEMA_VERSION = 1;
export const CHANGELOG_CACHE_SCHEMA_VERSION = 1;
export const SEARCH_INDEX_FORMAT_VERSION = 'docs-search-index:v1';

const SEARCH_INDEX_INPUT_FILES = [
  'scripts/build-search-index.mts',
  'src/lib/docs-search.ts',
  'src/lib/docs-sidebar.ts',
  'src/lib/docs-nav-helpers.ts',
  'src/lib/docs-nav-metadata.ts',
];

const DOCS_SOURCE_CONFIG_IMPORTS = [
  'source.config.ts',
  'src/lib/code-title-icon.ts',
  'src/lib/rehype-component.ts',
  'src/lib/rehype-npm-command.ts',
];

const DOCS_SEARCH_API_ANCHORS_FILE = 'docs-search-api-anchors.json';
const DOCS_SEARCH_INDEX_FILES = {
  cn: 'docs-search-index-cn.json',
  en: 'docs-search-index-en.json',
};

const sha256Buffer = (value) =>
  createHash('sha256').update(value).digest('hex');

const hasNonEmptyFile = (filePath) => {
  if (!existsSync(filePath)) return false;
  try {
    return statSync(filePath).size > 0;
  } catch {
    return false;
  }
};

const walkFiles = (dir, predicate, rel = '') => {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );
  const files = [];
  for (const entry of entries) {
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(fullPath, predicate, nextRel));
    } else if (entry.isFile() && predicate(entry.name)) {
      files.push(nextRel);
    }
  }
  return files;
};

const walkDocsFiles = (contentDir) =>
  walkFiles(
    contentDir,
    (name) => name.endsWith('.mdx') || name === 'meta.json'
  );

const writeStampAtomic = (stampPath, payload) => {
  mkdirSync(path.dirname(stampPath), { recursive: true });
  const tempPath = `${stampPath}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload)}\n`);
  renameSync(tempPath, stampPath);
};

export const resolveWwwCacheDir = (
  appRoot = defaultAppRoot,
  cacheDir = undefined
) => cacheDir ?? path.join(appRoot, WWW_BUILD_CACHE_REL_DIR);

const readDocsFiles = (contentDir) =>
  walkDocsFiles(contentDir).map((relPath) => ({
    buf: readFileSync(path.join(contentDir, relPath)),
    relPath,
  }));

export const computeDocsSourceInputHash = (
  appRoot = defaultAppRoot,
  {
    asyncDocs = false,
    codeHighlight = false,
    disableCodeHighlight = false,
    docsFiles,
    dynamicDocs = false,
  } = {}
) => {
  const contentDir = path.resolve(appRoot, '../../content/docs');
  const hash = createHash('sha256').update(
    `docs-source:v${DOCS_SOURCE_CACHE_SCHEMA_VERSION}\0`
  );
  hash.update(
    `flags:${Number(Boolean(asyncDocs))}:${Number(Boolean(dynamicDocs))}:${Number(Boolean(codeHighlight))}:${Number(Boolean(disableCodeHighlight))}\0`
  );
  for (const relPath of DOCS_SOURCE_CONFIG_IMPORTS) {
    const absPath = path.join(appRoot, relPath);
    hash.update(relPath).update('\0');
    if (existsSync(absPath)) {
      hash.update('1\0').update(readFileSync(absPath)).update('\0');
    } else {
      hash.update('0\0');
    }
  }
  const files = docsFiles ?? readDocsFiles(contentDir);
  for (const { buf, relPath } of files) {
    hash.update(relPath).update('\0').update(buf).update('\0');
  }
  return hash.digest('hex');
};

const docsSourceStampPath = (cacheDir, outDirName) =>
  path.join(cacheDir, `docs-source-${outDirName.replace(/^\./u, '')}.json`);

export const isDocsSourceFresh = (
  appRoot,
  outDirName,
  inputHash,
  cacheDir = resolveWwwCacheDir(appRoot)
) => {
  const sourceDir = path.join(appRoot, outDirName);
  const entryFile = outDirName === '.source-dev' ? 'dynamic.ts' : 'server.ts';
  if (
    !hasNonEmptyFile(path.join(sourceDir, 'source.config.mjs')) ||
    !hasNonEmptyFile(path.join(sourceDir, 'browser.ts')) ||
    !hasNonEmptyFile(path.join(sourceDir, entryFile))
  ) {
    return false;
  }
  const stampPath = docsSourceStampPath(cacheDir, outDirName);
  if (!existsSync(stampPath)) return false;
  try {
    const stamp = JSON.parse(readFileSync(stampPath, 'utf-8'));
    return (
      stamp?.schemaVersion === DOCS_SOURCE_CACHE_SCHEMA_VERSION &&
      stamp.inputSha256 === inputHash &&
      stamp.outDirName === outDirName
    );
  } catch {
    return false;
  }
};

export const writeDocsSourceStamp = (cacheDir, outDirName, inputHash) => {
  writeStampAtomic(docsSourceStampPath(cacheDir, outDirName), {
    inputSha256: inputHash,
    outDirName,
    schemaVersion: DOCS_SOURCE_CACHE_SCHEMA_VERSION,
  });
};

export const computeSearchIndexInputHash = (
  appRoot = defaultAppRoot,
  { docsFiles } = {}
) => {
  const contentDir = path.resolve(appRoot, '../../content/docs');
  const hash = createHash('sha256').update(`${SEARCH_INDEX_FORMAT_VERSION}\0`);
  for (const relPath of SEARCH_INDEX_INPUT_FILES) {
    const filePath = path.join(appRoot, relPath);
    hash.update(filePath).update('\0').update(readFileSync(filePath, 'utf-8'));
  }
  const files = docsFiles ?? readDocsFiles(contentDir);
  for (const { buf, relPath } of files) {
    hash.update(relPath).update('\0').update(buf).update('\0');
  }
  return hash.digest('hex');
};

export const isSearchIndexFresh = (
  appRoot = defaultAppRoot,
  { docsFiles } = {}
) => {
  const generatedDir = path.join(appRoot, 'src/generated');
  const anchorsPath = path.join(generatedDir, DOCS_SEARCH_API_ANCHORS_FILE);
  const enPath = path.join(generatedDir, DOCS_SEARCH_INDEX_FILES.en);
  const cnPath = path.join(generatedDir, DOCS_SEARCH_INDEX_FILES.cn);
  if (
    !hasNonEmptyFile(anchorsPath) ||
    !hasNonEmptyFile(enPath) ||
    !hasNonEmptyFile(cnPath)
  ) {
    return false;
  }
  try {
    const existing = JSON.parse(readFileSync(anchorsPath, 'utf-8'));
    if (
      !Array.isArray(existing?.urls) ||
      typeof existing.inputSha256 !== 'string'
    ) {
      return false;
    }
    return (
      existing.inputSha256 ===
      computeSearchIndexInputHash(appRoot, { docsFiles })
    );
  } catch {
    return false;
  }
};

export const isApiReferenceFresh = (
  appRoot = defaultAppRoot,
  cacheDir = resolveWwwCacheDir(appRoot)
) => {
  const repoRoot = path.resolve(appRoot, '../..');
  const packageDir = path.join(repoRoot, 'packages/platejs');
  const scriptFile = path.join(appRoot, 'scripts/build-api-reference.mts');
  const manifestPath = path.join(
    appRoot,
    'src/generated/api-reference-manifest.json'
  );
  const cachePath = path.join(cacheDir, 'api-reference-manifest.json');
  if (
    !existsSync(scriptFile) ||
    !existsSync(path.join(packageDir, 'package.json')) ||
    !existsSync(manifestPath) ||
    !existsSync(cachePath)
  ) {
    return false;
  }
  try {
    if (
      readFreshApiReferenceCacheByStat({
        cachePath,
        manifestPath,
        packageDir,
        scriptFile,
      })
    ) {
      return true;
    }
    const inputSha256 = computeApiReferenceManifestInputHash({
      packageDir,
      scriptFile,
    });
    if (readFreshApiReferenceCache({ cachePath, inputSha256, manifestPath })) {
      writeApiReferenceCache({
        cachePath,
        inputSha256,
        manifestPath,
        packageDir,
        scriptFile,
      });
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

export const isComponentPropsFresh = (
  appRoot = defaultAppRoot,
  cacheDir = resolveWwwCacheDir(appRoot)
) => {
  const metadataFile = path.join(
    appRoot,
    'src/__registry__/registry-metadata.json'
  );
  const scriptFile = path.join(appRoot, 'scripts/build-component-props.mts');
  const manifestPath = path.join(
    appRoot,
    'src/generated/component-props-manifest.json'
  );
  const cachePath = path.join(cacheDir, 'component-props-manifest.json');
  if (
    !existsSync(metadataFile) ||
    !existsSync(scriptFile) ||
    !existsSync(manifestPath) ||
    !existsSync(cachePath)
  ) {
    return false;
  }
  try {
    const inputSha256 = computeComponentPropsInputHash({
      appDir: appRoot,
      metadataFile,
      scriptFile,
    });
    return Boolean(
      readFreshComponentPropsCache({ cachePath, inputSha256, manifestPath })
    );
  } catch {
    return false;
  }
};

export const computeChangelogInputHash = (appRoot = defaultAppRoot) => {
  const repoRoot = path.resolve(appRoot, '../..');
  const hash = createHash('sha256').update(
    `changelog-aggregates:v${CHANGELOG_CACHE_SCHEMA_VERSION}\0`
  );
  const scriptFile = path.join(
    repoRoot,
    'tooling/scripts/generate-ui-changelog-entries.mjs'
  );
  if (existsSync(scriptFile)) {
    hash.update('script\0').update(readFileSync(scriptFile)).update('\0');
  }
  const helperDir = path.join(repoRoot, 'tooling/scripts/ui-changelog');
  for (const relPath of walkFiles(helperDir, (name) => name.endsWith('.mjs'))) {
    hash
      .update(`helper:${relPath}\0`)
      .update(readFileSync(path.join(helperDir, relPath)))
      .update('\0');
  }
  const entriesDir = path.join(appRoot, 'src/registry/changelog/entries');
  for (const relPath of walkFiles(entriesDir, (name) =>
    name.endsWith('.json')
  )) {
    hash
      .update(`entry:${relPath}\0`)
      .update(readFileSync(path.join(entriesDir, relPath)))
      .update('\0');
  }
  return hash.digest('hex');
};

const changelogStampPath = (cacheDir) =>
  path.join(cacheDir, 'changelog-aggregates.json');

const changelogOutputSha256 = (appRoot) => {
  const indexPath = path.join(appRoot, 'src/registry/changelog/index.json');
  const componentsPath = path.join(
    appRoot,
    'src/registry/changelog/components.json'
  );
  if (!hasNonEmptyFile(indexPath) || !hasNonEmptyFile(componentsPath)) {
    return null;
  }
  return sha256Buffer(
    Buffer.concat([
      readFileSync(indexPath),
      Buffer.from('\0'),
      readFileSync(componentsPath),
    ])
  );
};

export const isChangelogFresh = (
  appRoot,
  inputHash,
  cacheDir = resolveWwwCacheDir(appRoot)
) => {
  const outputHash = changelogOutputSha256(appRoot);
  if (!outputHash) return false;
  const stampPath = changelogStampPath(cacheDir);
  if (!existsSync(stampPath)) return false;
  try {
    const stamp = JSON.parse(readFileSync(stampPath, 'utf-8'));
    return (
      stamp?.schemaVersion === CHANGELOG_CACHE_SCHEMA_VERSION &&
      stamp.inputSha256 === inputHash &&
      stamp.outputSha256 === outputHash
    );
  } catch {
    return false;
  }
};

export const writeChangelogStamp = (appRoot, cacheDir, inputHash) => {
  const outputHash = changelogOutputSha256(appRoot);
  if (!outputHash) return;
  writeStampAtomic(changelogStampPath(cacheDir), {
    inputSha256: inputHash,
    outputSha256: outputHash,
    schemaVersion: CHANGELOG_CACHE_SCHEMA_VERSION,
  });
};

const runCommandAsync = (command, args, { cwd, env }) =>
  new Promise((resolveCommand, rejectCommand) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stdout.on('data', (chunk) => process.stdout.write(chunk));
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf-8');
      process.stderr.write(chunk);
    });
    child.once('error', rejectCommand);
    child.once('close', (code, signal) => {
      if (code === 0) {
        resolveCommand();
        return;
      }
      const detail = stderr.trim().split('\n').slice(-5).join('\n');
      rejectCommand(
        new Error(
          `${command} ${args.join(' ')} failed with ${signal ? `signal ${signal}` : `exit code ${code ?? 1}`}${detail ? `:\n${detail}` : ''}`
        )
      );
    });
  });

const resolveLocalBin = (appRoot, name) => {
  const appBin = path.join(appRoot, 'node_modules/.bin', name);
  if (existsSync(appBin)) return appBin;
  const rootBin = path.resolve(appRoot, '../../node_modules/.bin', name);
  if (existsSync(rootBin)) return rootBin;
  return name;
};

export const resolveSearchIndexCommand = (appRoot, { force = false } = {}) => {
  const repoBun = path.resolve(appRoot, '../../node_modules/.bin/bun');
  const scriptArgs = [
    'scripts/build-search-index.mts',
    ...(force ? ['--force'] : []),
  ];
  if (existsSync(repoBun)) {
    return { args: scriptArgs, command: repoBun };
  }
  return {
    args: ['--tsconfig', './scripts/tsconfig.scripts.json', ...scriptArgs],
    command: resolveLocalBin(appRoot, 'tsx'),
  };
};

export const prepareWwwBuild = async ({
  appRoot = defaultAppRoot,
  cacheDir,
  env = process.env,
  force = false,
  manifestsOnly = false,
  runners = {},
} = {}) => {
  const resolvedCacheDir = resolveWwwCacheDir(appRoot, cacheDir);
  const runCmd = runners.runCommand ?? runCommandAsync;
  const runRegistry = runners.ensureRegistry ?? ensureRegistry;
  let sharedDocsFiles = null;
  const getDocsFiles = () => {
    if (!sharedDocsFiles) {
      sharedDocsFiles = readDocsFiles(
        path.resolve(appRoot, '../../content/docs')
      );
    }
    return sharedDocsFiles;
  };

  const changelogTask = async () => {
    if (manifestsOnly) return;
    const inputHash = computeChangelogInputHash(appRoot);
    if (!force && isChangelogFresh(appRoot, inputHash, resolvedCacheDir)) {
      return;
    }
    await runCmd(
      process.execPath,
      [
        '../../tooling/scripts/generate-ui-changelog-entries.mjs',
        '--aggregates',
        '--out-dir',
        'src/registry/changelog',
      ],
      { cwd: appRoot, env }
    );
    writeChangelogStamp(appRoot, resolvedCacheDir, inputHash);
  };

  const docsSourceTask = async () => {
    if (manifestsOnly) return;
    const codeHighlight = env.PLATE_WWW_CODE_HIGHLIGHT === '1';
    const disableCodeHighlight = env.PLATE_WWW_DISABLE_CODE_HIGHLIGHT === '1';
    const targets = [
      ...(env.PLATE_WWW_ASYNC_DOCS === '1'
        ? []
        : [{ asyncDocs: false, outDirName: '.source' }]),
      { asyncDocs: true, outDirName: '.source-async' },
    ];
    const fumadocsBin = resolveLocalBin(appRoot, 'fumadocs-mdx');
    const docsFiles = getDocsFiles();
    for (const target of targets) {
      const inputHash = computeDocsSourceInputHash(appRoot, {
        asyncDocs: target.asyncDocs,
        codeHighlight,
        disableCodeHighlight,
        docsFiles,
        dynamicDocs: false,
      });
      if (
        !force &&
        isDocsSourceFresh(
          appRoot,
          target.outDirName,
          inputHash,
          resolvedCacheDir
        )
      ) {
        continue;
      }
      await runCmd(fumadocsBin, ['source.config.ts', target.outDirName], {
        cwd: appRoot,
        env: {
          ...env,
          PLATE_WWW_ASYNC_DOCS: target.asyncDocs ? '1' : '0',
          PLATE_WWW_DYNAMIC_DOCS: '0',
        },
      });
      writeDocsSourceStamp(resolvedCacheDir, target.outDirName, inputHash);
    }
  };

  const apiReferenceTask = async () => {
    if (!force && isApiReferenceFresh(appRoot, resolvedCacheDir)) {
      return;
    }
    await runCmd(
      process.execPath,
      [
        '--experimental-strip-types',
        'scripts/build-api-reference.mts',
        '--manifest-only',
        ...(force ? ['--force'] : []),
      ],
      { cwd: appRoot, env }
    );
  };

  const searchIndexTask = async () => {
    if (!force && isSearchIndexFresh(appRoot, { docsFiles: getDocsFiles() })) {
      return;
    }
    const { args, command } = resolveSearchIndexCommand(appRoot, { force });
    await runCmd(command, args, { cwd: appRoot, env });
  };

  const registryAndPropsTask = async () => {
    if (!manifestsOnly) {
      // Yield one tick so async child processes in sibling tracks launch before
      // synchronous registry hashing runs on the event loop.
      await Promise.resolve();
      await runRegistry(appRoot, { force });
    }
    if (!force && isComponentPropsFresh(appRoot, resolvedCacheDir)) {
      return;
    }
    await runCmd(
      process.execPath,
      [
        '--experimental-strip-types',
        'scripts/build-component-props.mts',
        ...(force ? ['--force'] : []),
      ],
      { cwd: appRoot, env }
    );
  };

  await Promise.all([
    changelogTask(),
    docsSourceTask(),
    apiReferenceTask(),
    searchIndexTask(),
    registryAndPropsTask(),
  ]);
};

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(path.resolve(process.argv[1])) === realpathSync(scriptPath)
    );
  } catch {
    return path.resolve(process.argv[1]) === scriptPath;
  }
};

if (isMain()) {
  const args = new Set(process.argv.slice(2));
  await prepareWwwBuild({
    force: args.has('--force'),
    manifestsOnly: args.has('--manifests-only'),
  });
}
