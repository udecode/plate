#!/usr/bin/env node
/**
 * Import-DAG, No-Edge Bridge Guard & Closure Verifier for Zero-Bridge platejs vNext.
 *
 * Enforces:
 * 1. packages/platejs/package.json sets "sideEffects": false and preserves imports["#html-parser"].
 * 2. Unidirectional Layer 0 -> Layer 4 import DAG inside vNext (and final layout).
 * 3. Zero-edge law during additive rollout (while packages/platejs/src/vnext exists).
 * 4. Neutral esbuild closures and production browser bundle budgets.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeVnextDagFingerprint,
  isVnextDagCacheDisabled,
  readVnextDagResultCache,
  resolveVnextDagCacheDir,
  writeVnextDagResultCache,
} from './vnext-dag/cache.mjs';
import {
  checkDomainAcyclicity,
  checkLayerRule,
  checkLegacyReverseEdges,
  CORE_ADAPTER_IMPORTS,
  CORE_LEAVES,
  DEFAULT_REQUIRED_CLOSURE_NAMES,
  getDomain,
  getSubDomain,
  isReactAllowedFile,
  walkTsFiles,
} from './vnext-dag/layer-rules.mjs';
import {
  resolveAstParserStrict,
  resolveEsbuildStrict,
  resolveVnextLayout,
} from './vnext-esbuild.mjs';
import ratchet from './vnext-ratchet.json' with { type: 'json' };

export async function runVnextDagCheck({
  cwd = process.cwd(),
  env = process.env,
  includeWaveA = false,
  log = console.log,
  noCache = false,
  requiredNames = DEFAULT_REQUIRED_CLOSURE_NAMES,
  resolveRoot = cwd,
} = {}) {
  const rootDir = existsSync(cwd) ? realpathSync(cwd) : cwd;
  const { isFinalLayout, vnextRoot } = resolveVnextLayout(rootDir);
  const stats = {
    bundleAstScans: 0,
    closureEsbuildCalls: 0,
    closureTargetCount: 0,
    resultCacheHit: 0,
    sourceAstParses: 0,
    sourceCacheHits: 0,
    uncheckedInputAstScans: 0,
  };

  const cacheDir = !isVnextDagCacheDisabled({ env, noCache })
    ? resolveVnextDagCacheDir(rootDir, env)
    : null;
  const resultCacheEnabled =
    Boolean(cacheDir) && env.PLATE_VNEXT_DAG_RESULT_CACHE !== '0';
  const fingerprint = cacheDir
    ? await computeVnextDagFingerprint({
        includeWaveA,
        isFinalLayout,
        requiredNames,
        resolveRoot,
        rootDir,
        vnextRoot,
      })
    : null;
  if (resultCacheEnabled && fingerprint) {
    const cached = readVnextDagResultCache(cacheDir, fingerprint.inputHash);
    if (cached) {
      for (const line of cached.logs) log(line);
      stats.resultCacheHit = 1;
      return {
        cacheHit: true,
        errors: [],
        fileCount: cached.fileCount,
        isFinalLayout: cached.isFinalLayout,
        stats,
      };
    }
  }

  const capturedLogs = [];
  const emitLog = (message) => {
    capturedLogs.push(message);
    log(message);
  };

  const [
    { verifyWaveABundles },
    { startClosureBuilds, verifyClosureBuilds },
    { scanVnextSources },
  ] = await Promise.all([
    includeWaveA
      ? import('./verify-vnext-benchmarks.mjs')
      : Promise.resolve({ verifyWaveABundles: null }),
    import('./vnext-dag/closures.mjs'),
    import('./vnext-dag/source-scan.mjs'),
  ]);

  const pkgPath = resolve(rootDir, 'packages/platejs/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));

  const errors = [];
  const fail = (msg) => errors.push(msg);

  if (pkg.sideEffects !== false) {
    fail('packages/platejs/package.json must set "sideEffects": false');
  }
  if (!pkg.imports || !pkg.imports['#html-parser']) {
    fail('packages/platejs/package.json must preserve imports["#html-parser"]');
  }
  const sourcesPath = resolve(
    dirname(pkgPath),
    'scripts/subpath-source-map.json'
  );
  if (pkg.exports && existsSync(sourcesPath)) {
    const sources = JSON.parse(readFileSync(sourcesPath, 'utf-8'));
    const keys = Object.keys(pkg.exports).filter(
      (key) => key !== './package.json'
    );
    if (Object.keys(sources).length !== keys.length) {
      fail(
        `[Exports] Found ${keys.length} exports and ${Object.keys(sources).length} source entries`
      );
    }
    for (const key of keys) {
      if (!sources[key] || !existsSync(resolve(vnextRoot, sources[key]))) {
        fail(`[Exports] Missing mapped source for ${key}`);
      }
    }
  }

  const astParser = resolveAstParserStrict(resolveRoot);
  if (!astParser) {
    fail(
      '[DOM-Free Closure] Could not resolve @babel/parser; refusing to skip AST checks'
    );
  }

  const vnextFiles = walkTsFiles(vnextRoot);
  if (vnextFiles.length === 0) {
    fail(`No TypeScript files found under ${relative(rootDir, vnextRoot)}`);
  }

  // Start esbuild closure builds, Wave A bundle verification, and parallel AST
  // source scanning together so Go esbuild threads and Node workers overlap.
  const waveAErrors = [];
  const waveAPromise = includeWaveA
    ? verifyWaveABundles((message) => waveAErrors.push(message), {
        log: emitLog,
      }).then(
        () => ({ ok: true }),
        (error) => ({ error, ok: false })
      )
    : Promise.resolve({ ok: true });

  const esbuild = resolveEsbuildStrict(resolveRoot);
  const { closureBuildJobs, missingClosureErrors } = startClosureBuilds({
    esbuild,
    pkg,
    requiredNames,
    rootDir,
    stats,
    vnextFiles,
    vnextRoot,
  });

  const scannedFiles = await scanVnextSources({
    astParser,
    env,
    files: vnextFiles,
    noCache,
    precomputedFileShas: fingerprint?.fileShas ?? null,
    resolveRoot,
    rootDir,
    vnextRoot,
  });

  const domainGraph = new Map();
  const addEdge = (fromKey, toKey) => {
    if (!fromKey || !toKey || fromKey === toKey) return;
    let set = domainGraph.get(fromKey);
    if (!set) {
      set = new Set();
      domainGraph.set(fromKey, set);
    }
    set.add(toKey);
  };

  const inputDomScanCache = new Map();
  const dynamicImports = { core: 0, dom: 0, react: 0 };
  let substrateLoc = 0;
  let fullSubstrateLoc = 0;
  let totalSrcLoc = 0;

  for (const item of scannedFiles) {
    const { domain, file, specs } = item;
    const subDomain = getSubDomain(vnextRoot, file, domain);
    const relFile = relative(rootDir, file);
    if (item.parsed) stats.sourceAstParses += 1;
    else if (item.cached) stats.sourceCacheHits += 1;
    substrateLoc += item.substrateLoc;
    fullSubstrateLoc += item.fullSubstrateLoc;
    totalSrcLoc += item.totalLoc ?? 0;
    if (Object.hasOwn(dynamicImports, domain)) {
      dynamicImports[domain] += item.dynamicImportCount;
    }
    if (item.singleHostViolation) {
      fail(
        `[Single-Host] ${relFile} wraps an editable content hole in contentEditable={false}; use chrome inversion instead.`
      );
    }

    for (const spec of specs) {
      if (spec === 'plitejs' || spec.startsWith('plitejs/')) {
        fail(`[No-Edge] ${relFile} imports forbidden legacy package "${spec}"`);
        continue;
      }
      if (spec === 'platejs' || spec.startsWith('platejs/')) {
        fail(
          `[No-Edge] ${relFile} imports bare package specifier "${spec}" instead of local layer DAG`
        );
        continue;
      }
      if (
        !isReactAllowedFile(vnextRoot, file, domain) &&
        /^(?:react|react-dom)(?:\/|$)/.test(spec)
      ) {
        fail(`[DAG React Ban] ${relFile} cannot import "${spec}"`);
        continue;
      }
      if (
        (relFile.includes('/server/') ||
          relFile.includes('/cloudflare/') ||
          relFile.includes('/postgres/')) &&
        (/^(?:react|react-dom)(?:\/|$)/.test(spec) ||
          /(?:^|\/)dom(?:\/|$)/.test(spec))
      ) {
        fail(`[Server Closure] ${relFile} cannot import DOM/React "${spec}"`);
        continue;
      }
      if (spec.startsWith('.')) {
        const resolvedTarget = resolve(dirname(file), spec);
        const relToVnext = relative(vnextRoot, resolvedTarget);
        if (relToVnext.startsWith('..')) {
          fail(
            `[No-Edge] ${relFile} escapes vNext root into outside code via "${spec}"`
          );
          continue;
        }
        const targetDomain = getDomain(vnextRoot, resolvedTarget);
        const targetSubDomain = getSubDomain(
          vnextRoot,
          resolvedTarget,
          targetDomain
        );
        checkLayerRule({
          fail,
          fromDomain: domain,
          fromFile: file,
          isPureBarrel: item.isPureBarrel,
          resolvedTarget,
          rootDir,
          spec,
          toDomain: targetDomain,
          vnextRoot,
        });
        if (subDomain === 'core' && CORE_LEAVES.has(targetSubDomain)) {
          const from = relative(vnextRoot, file).replaceAll('\\', '/');
          if (!CORE_ADAPTER_IMPORTS.get(from)?.includes(targetSubDomain)) {
            fail(`[DAG Layer 0] ${from} cannot import "${spec}"`);
          }
          continue;
        }
        if (
          subDomain === 'core' &&
          targetSubDomain === 'dom' &&
          spec.endsWith('/kernel/view/types')
        ) {
          continue;
        }
        addEdge(subDomain, targetSubDomain);
      }
    }

    if (item.domChecked) {
      inputDomScanCache.set(resolve(file), {
        hits: item.domHits,
        unknown: false,
      });
      if (item.domHits.length > 0) {
        fail(
          `[DOM-Free Closure] ${relFile} references browser DOM globals: ${item.domHits.slice(0, 5).join(', ')}`
        );
      }
    }
  }

  if (includeWaveA) {
    emitLog(
      `[vnext-dag] substrate LOC ${substrateLoc}/${ratchet.substrateLoc}`
    );
    if (!(substrateLoc <= ratchet.substrateLoc)) {
      fail(`[Substrate] ${substrateLoc} lines exceed ${ratchet.substrateLoc}`);
    }
    const gap = Math.max(0, fullSubstrateLoc - ratchet.substrateLoc);
    emitLog(
      `[vnext-dag] full substrate LOC ${fullSubstrateLoc}/${ratchet.fullSubstrateLoc}, ${gap} lines above the ${ratchet.substrateLoc} target`
    );
    if (!(fullSubstrateLoc <= ratchet.fullSubstrateLoc)) {
      fail(
        `[Full substrate] ${fullSubstrateLoc} lines exceed ${ratchet.fullSubstrateLoc}`
      );
    }
    if (typeof ratchet.totalSrcLoc === 'number') {
      emitLog(
        `[vnext-dag] total src LOC ${totalSrcLoc}/${ratchet.totalSrcLoc}`
      );
      if (!(totalSrcLoc <= ratchet.totalSrcLoc)) {
        fail(`[Total src] ${totalSrcLoc} lines exceed ${ratchet.totalSrcLoc}`);
      }
    }
  }
  for (const [domain, count] of Object.entries(dynamicImports)) {
    const limit = ratchet.maxDynamicImports[domain];
    if (!(count <= limit)) {
      fail(
        `[Dynamic imports] ${domain} has ${count} runtime import() sites, maximum ${limit}`
      );
    }
  }

  checkDomainAcyclicity(domainGraph, fail);

  if (!isFinalLayout && astParser) {
    checkLegacyReverseEdges({ astParser, fail, rootDir, vnextRoot });
  }

  errors.push(...missingClosureErrors);

  await verifyClosureBuilds({
    astParser,
    closureBuildJobs,
    env,
    fail,
    inputDomScanCache,
    noCache,
    rootDir,
    stats,
  });

  const waveAOutcome = await waveAPromise;
  if (!waveAOutcome.ok) throw waveAOutcome.error;
  errors.push(...waveAErrors);

  if (errors.length === 0 && resultCacheEnabled && fingerprint) {
    writeVnextDagResultCache(cacheDir, fingerprint.inputHash, {
      errors: [],
      fileCount: vnextFiles.length,
      isFinalLayout,
      logs: capturedLogs,
    });
  }

  return {
    cacheHit: false,
    errors,
    fileCount: vnextFiles.length,
    isFinalLayout,
    stats,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const noCache = process.argv.includes('--no-cache');
  const includeWaveA =
    process.argv.includes('--wave-a') || process.argv.includes('--budgets');
  const { errors, fileCount, isFinalLayout } = await runVnextDagCheck({
    includeWaveA,
    noCache,
  });
  if (errors.length > 0) {
    console.error('=== vNext DAG & No-Edge Check FAILED ===');
    for (const err of errors) console.error(`- ${err}`);
    process.exit(1);
  }
  console.log(
    `[check-vnext-dag] OK (${fileCount} files checked, layout=${isFinalLayout ? 'final' : 'additive-vnext'}, sideEffects=false, closures clean)`
  );
  process.exit(0);
}
