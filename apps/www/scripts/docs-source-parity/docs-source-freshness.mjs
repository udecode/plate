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
import path from 'node:path';

const defaultAppRoot = path.resolve(import.meta.dirname, '../..');

export const WWW_BUILD_CACHE_REL_DIR = 'node_modules/.cache/plate-www';
export const DOCS_SOURCE_CACHE_SCHEMA_VERSION = 1;

const DOCS_SOURCE_CONFIG_IMPORTS = [
  'source.config.ts',
  'src/lib/code-title-icon.ts',
  'src/lib/rehype-component.ts',
  'src/lib/rehype-npm-command.ts',
];

export const hasNonEmptyFile = (filePath) => {
  if (!existsSync(filePath)) return false;
  try {
    return statSync(filePath).size > 0;
  } catch {
    return false;
  }
};

export const walkFiles = (dir, predicate, rel = '') => {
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

export const walkDocsFiles = (contentDir) =>
  walkFiles(
    contentDir,
    (name) => name.endsWith('.mdx') || name === 'meta.json'
  );

export const writeStampAtomic = (stampPath, payload) => {
  mkdirSync(path.dirname(stampPath), { recursive: true });
  const tempPath = `${stampPath}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload)}\n`);
  renameSync(tempPath, stampPath);
};

export const resolveWwwCacheDir = (
  appRoot = defaultAppRoot,
  cacheDir = undefined
) => cacheDir ?? path.join(appRoot, WWW_BUILD_CACHE_REL_DIR);

export const readDocsFiles = (contentDir) =>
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
    docsFiles = undefined,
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
