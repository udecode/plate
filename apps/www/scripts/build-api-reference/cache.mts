import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = dirname(fileURLToPath(import.meta.url));
export const appRoot = resolve(moduleDir, '../..');
export const repoRoot = resolve(appRoot, '../..');
export const mainScriptPath = join(appRoot, 'scripts/build-api-reference.mts');
export const outputPath = join(
  appRoot,
  'src/generated/api-reference-manifest.json'
);
export const defaultCachePath = join(
  appRoot,
  'node_modules/.cache/plate-www/api-reference-manifest.json'
);
export const packageName = 'platejs';
export const packageDirectory = join(repoRoot, 'packages/platejs');

export const API_REFERENCE_CACHE_SCHEMA_VERSION = 1;

const DIST_INPUT_PATTERN = /\.(?:d\.[cm]?ts|[cm]?js|json)$/u;
const HELPER_SCRIPT_FILES = [
  'scripts/build-api-reference/cache.mts',
  'scripts/build-api-reference/extract.mts',
];

const sha256Buffer = (value: Buffer | string) =>
  createHash('sha256').update(value).digest('hex');

const globToRegExp = (pattern: string) => {
  const normalized = pattern.replace(/^\.\//u, '').replace(/\/+$/u, '');
  let source = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 2;
        } else {
          source += '.*';
          i += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else if ('\\^$+?.()|[]{}'.includes(ch)) {
      source += `\\${ch}`;
    } else {
      source += ch;
    }
  }
  const hasGlob = /[*?]/u.test(normalized);
  source += hasGlob ? '$' : '(?:/.*)?$';
  return new RegExp(source, 'u');
};

export const isIncludedByPackageFiles = (
  relPath: string,
  filesPatterns: readonly string[] | undefined
) => {
  const normalized = relPath.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (normalized === 'package.json') return true;
  if (!Array.isArray(filesPatterns)) return true;

  let included = false;
  for (const rawPattern of filesPatterns) {
    if (typeof rawPattern !== 'string' || rawPattern.trim() === '') continue;
    const negated = rawPattern.startsWith('!');
    const pattern = negated ? rawPattern.slice(1) : rawPattern;
    if (globToRegExp(pattern).test(normalized)) {
      included = !negated;
    }
  }
  return included;
};

const walkDistFiles = (dir: string, rel = ''): string[] => {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );
  const files: string[] = [];
  for (const entry of entries) {
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkDistFiles(fullPath, nextRel));
    } else if (entry.isFile() && DIST_INPUT_PATTERN.test(entry.name)) {
      files.push(nextRel);
    }
  }
  return files;
};

export const computeApiReferenceManifestInputHash = ({
  packageDir = packageDirectory,
  scriptFile = mainScriptPath,
}: {
  packageDir?: string;
  scriptFile?: string;
} = {}) => {
  const hash = createHash('sha256').update(
    `api-reference-manifest:v${API_REFERENCE_CACHE_SCHEMA_VERSION}\0`
  );
  hash.update('script\0').update(readFileSync(scriptFile)).update('\0');
  for (const relHelper of HELPER_SCRIPT_FILES) {
    const absHelper = join(appRoot, relHelper);
    if (existsSync(absHelper)) {
      hash
        .update(`helper:${relHelper}\0`)
        .update(readFileSync(absHelper))
        .update('\0');
    }
  }
  hash
    .update('package.json\0')
    .update(readFileSync(join(packageDir, 'package.json')))
    .update('\0');
  const distDir = join(packageDir, 'dist');
  for (const relPath of walkDistFiles(distDir)) {
    hash
      .update(relPath)
      .update('\0')
      .update(readFileSync(join(distDir, relPath)))
      .update('\0');
  }
  return hash.digest('hex');
};

export const readFreshApiReferenceCache = ({
  cachePath = defaultCachePath,
  inputSha256,
  manifestPath = outputPath,
}: {
  cachePath?: string;
  inputSha256: string;
  manifestPath?: string;
}) => {
  if (!existsSync(manifestPath) || !existsSync(cachePath)) return false;
  try {
    const stamp = JSON.parse(readFileSync(cachePath, 'utf-8')) as {
      inputSha256?: string;
      outputSha256?: string;
      schemaVersion?: number;
    };
    if (
      stamp.schemaVersion !== API_REFERENCE_CACHE_SCHEMA_VERSION ||
      stamp.inputSha256 !== inputSha256 ||
      typeof stamp.outputSha256 !== 'string'
    ) {
      return false;
    }
    return sha256Buffer(readFileSync(manifestPath)) === stamp.outputSha256;
  } catch {
    return false;
  }
};

export const computeApiReferenceStatSignature = ({
  manifestPath = outputPath,
  packageDir = packageDirectory,
  scriptFile = mainScriptPath,
}: {
  manifestPath?: string;
  packageDir?: string;
  scriptFile?: string;
} = {}) => {
  if (!existsSync(manifestPath) || !existsSync(scriptFile)) return null;
  const pkgJsonPath = join(packageDir, 'package.json');
  if (!existsSync(pkgJsonPath)) return null;

  const hash = createHash('sha256').update(
    `api-reference-stat:v${API_REFERENCE_CACHE_SCHEMA_VERSION}\0`
  );
  const addStat = (label: string, filePath: string) => {
    const st = statSync(filePath);
    hash.update(`${label}\0${st.size}\0${st.mtimeMs}\n`);
  };
  addStat('script', scriptFile);
  for (const relHelper of HELPER_SCRIPT_FILES) {
    const absHelper = join(appRoot, relHelper);
    if (existsSync(absHelper)) addStat(relHelper, absHelper);
  }
  addStat('package.json', pkgJsonPath);
  addStat('manifest', manifestPath);
  const distDir = join(packageDir, 'dist');
  for (const relPath of walkDistFiles(distDir)) {
    addStat(relPath, join(distDir, relPath));
  }
  return hash.digest('hex');
};

export const readFreshApiReferenceCacheByStat = ({
  cachePath = defaultCachePath,
  manifestPath = outputPath,
  packageDir = packageDirectory,
  scriptFile = mainScriptPath,
}: {
  cachePath?: string;
  manifestPath?: string;
  packageDir?: string;
  scriptFile?: string;
} = {}) => {
  if (!existsSync(manifestPath) || !existsSync(cachePath)) return false;
  try {
    const stamp = JSON.parse(readFileSync(cachePath, 'utf-8')) as {
      schemaVersion?: number;
      statSignature?: string;
    };
    if (
      stamp.schemaVersion !== API_REFERENCE_CACHE_SCHEMA_VERSION ||
      typeof stamp.statSignature !== 'string'
    ) {
      return false;
    }
    const statSignature = computeApiReferenceStatSignature({
      manifestPath,
      packageDir,
      scriptFile,
    });
    return statSignature !== null && stamp.statSignature === statSignature;
  } catch {
    return false;
  }
};

export const writeApiReferenceCache = ({
  cachePath = defaultCachePath,
  inputSha256,
  manifestPath = outputPath,
  packageDir = packageDirectory,
  scriptFile = mainScriptPath,
}: {
  cachePath?: string;
  inputSha256: string;
  manifestPath?: string;
  packageDir?: string;
  scriptFile?: string;
}) => {
  if (!existsSync(manifestPath)) return;
  mkdirSync(dirname(cachePath), { recursive: true });
  const statSignature = computeApiReferenceStatSignature({
    manifestPath,
    packageDir,
    scriptFile,
  });
  const tempPath = `${cachePath}.${process.pid}.tmp`;
  writeFileSync(
    tempPath,
    `${JSON.stringify({
      inputSha256,
      outputSha256: sha256Buffer(readFileSync(manifestPath)),
      schemaVersion: API_REFERENCE_CACHE_SCHEMA_VERSION,
      ...(statSignature ? { statSignature } : {}),
    })}\n`
  );
  renameSync(tempPath, cachePath);
};
