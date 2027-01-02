import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from 'node:worker_threads';

import {
  extractImportsFromParsedAst,
  findBrowserDomGlobalsInAst,
  mayReferenceBrowserDomGlobals,
  parseSourceAst,
  resolveAstParserStrict,
} from '../vnext-esbuild.mjs';
import {
  collectVnextFileShas,
  getVnextDagAnalyzerVersion,
  isVnextDagCacheDisabled,
  readVersionedCache,
  resolveVnextDagCacheDir,
  writeVersionedCacheAtomic,
} from './cache.mjs';
import {
  getDomain,
  isBrowserClientFile,
  isReactAllowedFile,
  LAYER_1,
} from './layer-rules.mjs';

const SKIP_AST_KEYS = new Set([
  'comments',
  'end',
  'extra',
  'leadingComments',
  'loc',
  'start',
  'tokens',
  'trailingComments',
]);

const DYNAMIC_IMPORT_DOMAINS = new Set(['core', 'dom', 'react']);
const SUBSTRATE_DOMAINS = new Set(['core', 'dom', 'react']);
const SUBSTRATE_SUBPATH_RE = /^subpaths\/(?:root|react)\//;
const EXTRA_SUBSTRATE_RE = /^(?:view-stages|framework)\//;
const SINGLE_HOST_VIOLATION_RE =
  /contentEditable=\{false\}[^>]*>[\s\S]{0,120}data-widget-content/;
const WORKER_MIN_FILES = 64;

function countDynamicImports(node) {
  if (!node || typeof node !== 'object') return 0;
  if (Array.isArray(node)) {
    let count = 0;
    for (const item of node) count += countDynamicImports(item);
    return count;
  }
  if (node.type === 'Import' || node.type === 'ImportExpression') return 1;
  let count = 0;
  for (const key in node) {
    if (SKIP_AST_KEYS.has(key)) continue;
    const child = node[key];
    if (child && typeof child === 'object') count += countDynamicImports(child);
  }
  return count;
}

export function analyzeSourceFile({ astParser, file, vnextRoot }) {
  const domain = getDomain(vnextRoot, file);
  if (!domain) return null;
  const content = readFileSync(file, 'utf-8');
  const relPath = relative(vnextRoot, file).replaceAll('\\', '/');
  const lines = content.split('\n').length;
  const isBaseline =
    SUBSTRATE_DOMAINS.has(domain) || SUBSTRATE_SUBPATH_RE.test(relPath);
  let substrateLoc = 0;
  let fullSubstrateLoc = 0;
  if (isBaseline || EXTRA_SUBSTRATE_RE.test(relPath)) {
    if (isBaseline) substrateLoc = lines;
    fullSubstrateLoc = lines;
  }

  let ast = null;
  let parsed = false;
  if (astParser) {
    parsed = true;
    ast = parseSourceAst(astParser, content, file, { attachComment: false });
  }
  const specs = ast ? extractImportsFromParsedAst(ast, content) : [];
  const dynamicImportCount =
    ast && DYNAMIC_IMPORT_DOMAINS.has(domain) && /\bimport\s*[(/]/.test(content)
      ? countDynamicImports(ast.program)
      : 0;
  const singleHostViolation =
    (domain === 'view-stages' || domain === 'react') &&
    SINGLE_HOST_VIOLATION_RE.test(content);

  let domChecked = false;
  let domHits = [];
  if (
    ast &&
    !LAYER_1.has(domain) &&
    !isReactAllowedFile(vnextRoot, file, domain) &&
    !isBrowserClientFile(vnextRoot, file)
  ) {
    domChecked = true;
    domHits = mayReferenceBrowserDomGlobals(content)
      ? findBrowserDomGlobalsInAst(ast)
      : [];
  }

  const isPureBarrel = Boolean(
    ast?.program.body.every(
      (stmt) =>
        stmt.type === 'ExportNamedDeclaration' ||
        stmt.type === 'ExportAllDeclaration'
    )
  );
  return {
    domChecked,
    domHits,
    domain,
    dynamicImportCount,
    file,
    fullSubstrateLoc,
    isPureBarrel,
    parsed,
    singleHostViolation,
    specs,
    substrateLoc,
    totalLoc: lines,
  };
}

function analyzeFileBatch({ astParser, files, vnextRoot }) {
  const results = [];
  for (const file of files) {
    const item = analyzeSourceFile({ astParser, file, vnextRoot });
    if (item) results.push(item);
  }
  return results;
}

if (!isMainThread && workerData?.kind === 'vnext-dag-source-scan') {
  const astParser = workerData.useAstParser
    ? resolveAstParserStrict(workerData.resolveRoot)
    : null;
  const results = analyzeFileBatch({
    astParser,
    files: workerData.files,
    vnextRoot: workerData.vnextRoot,
  });
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads MessagePort.postMessage takes no targetOrigin argument.
  parentPort.postMessage(results);
}

const WORKER_SCRIPT = fileURLToPath(import.meta.url);

async function scanUncachedFiles({ astParser, files, resolveRoot, vnextRoot }) {
  if (!astParser || files.length < WORKER_MIN_FILES) {
    return analyzeFileBatch({ astParser, files, vnextRoot });
  }
  const workerCount = Math.min(
    6,
    Math.max(2, availableParallelism() - 2),
    Math.ceil(files.length / 100)
  );
  const buckets = Array.from({ length: workerCount }, () => []);
  for (let i = 0; i < files.length; i += 1) {
    buckets[i % workerCount].push(files[i]);
  }
  const batches = await Promise.all(
    buckets.map(
      (chunk) =>
        new Promise((resolveWorker, rejectWorker) => {
          const worker = new Worker(WORKER_SCRIPT, {
            workerData: {
              files: chunk,
              kind: 'vnext-dag-source-scan',
              resolveRoot,
              useAstParser: true,
              vnextRoot,
            },
          });
          worker.once('message', (data) => {
            resolveWorker(data);
          });
          worker.once('error', rejectWorker);
          worker.once('exit', (code) => {
            if (code !== 0) {
              rejectWorker(
                new Error(`vnext-dag source-scan worker exited with ${code}`)
              );
            }
          });
        })
    )
  );
  const byFile = new Map();
  for (const batch of batches) {
    for (const item of batch) byFile.set(item.file, item);
  }
  const ordered = [];
  for (const file of files) {
    const item = byFile.get(file);
    if (item) ordered.push(item);
  }
  return ordered;
}

export async function scanVnextSources({
  astParser,
  env = process.env,
  files,
  noCache = false,
  precomputedFileShas = null,
  resolveRoot,
  rootDir = resolveRoot,
  vnextRoot,
}) {
  const cacheDir =
    astParser && !isVnextDagCacheDisabled({ env, noCache })
      ? resolveVnextDagCacheDir(rootDir, env)
      : null;
  const fileShas = cacheDir
    ? (precomputedFileShas ?? (await collectVnextFileShas(rootDir, vnextRoot)))
    : null;
  if (!cacheDir || !fileShas) {
    return scanUncachedFiles({ astParser, files, resolveRoot, vnextRoot });
  }

  const version = getVnextDagAnalyzerVersion();
  const cacheFile = join(cacheDir, 'source-scan.json');
  const cachedEntries = readVersionedCache(cacheFile, version) ?? {};
  const byFile = new Map();
  const missedFiles = [];

  for (const file of files) {
    const relKey = relative(vnextRoot, file).replaceAll('\\', '/');
    const sha = fileShas.get(file);
    const hit = sha ? cachedEntries[relKey] : null;
    if (hit && hit.sha === sha && hit.item) {
      byFile.set(file, { ...hit.item, cached: true, file, parsed: false });
    } else {
      missedFiles.push(file);
    }
  }

  if (missedFiles.length > 0) {
    const fresh = await scanUncachedFiles({
      astParser,
      files: missedFiles,
      resolveRoot,
      vnextRoot,
    });
    const nextEntries = { ...cachedEntries };
    for (const item of fresh) {
      byFile.set(item.file, item);
      const sha = fileShas.get(item.file);
      if (sha) {
        const relKey = relative(vnextRoot, item.file).replaceAll('\\', '/');
        const { file: _file, parsed: _parsed, ...serializable } = item;
        nextEntries[relKey] = { item: serializable, sha };
      }
    }
    writeVersionedCacheAtomic(cacheFile, version, nextEntries);
  }

  const ordered = [];
  for (const file of files) {
    const item = byFile.get(file);
    if (item) ordered.push(item);
  }
  return ordered;
}
