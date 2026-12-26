import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import {
  findBrowserDomGlobalsInCode,
  mayReferenceBrowserDomGlobals,
} from '../vnext-esbuild.mjs';
import {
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

const SCANNABLE_JS_TS_FILE = /\.(?:[cm]?js|[cm]?ts|tsx|jsx)$/;

function extractDomHitToken(hit) {
  if (hit.startsWith('globalThis')) return 'globalThis';
  const token = hit.startsWith('JSX ')
    ? hit.slice(4).split(' ', 1)[0]
    : hit.split(' ', 1)[0];
  return /^[A-Za-z_]\w*$/.test(token) ? token : null;
}

function collectReachableInputs(metaInputs, entryPoint, emittedInputs) {
  const reachable = new Set(emittedInputs);
  if (!entryPoint || !metaInputs?.[entryPoint]) return [...reachable];
  reachable.add(entryPoint);
  for (const current of reachable) {
    const info = metaInputs[current];
    if (!info?.imports) continue;
    for (const imp of info.imports) {
      if (imp.external || !imp.path || !metaInputs[imp.path]) continue;
      reachable.add(imp.path);
    }
  }
  return [...reachable];
}

export function startClosureBuilds({
  esbuild,
  pkg,
  requiredNames,
  rootDir,
  stats,
  vnextFiles,
  vnextRoot,
}) {
  const closureBuildJobs = [];
  const missingClosureErrors = [];
  if (!esbuild) {
    missingClosureErrors.push(
      '[Closure] Could not resolve esbuild; refusing to skip DOM/React closure verification'
    );
    return { closureBuildJobs, missingClosureErrors };
  }

  const discoveredEntries = new Map();
  const browserHandle = resolve(vnextRoot, 'test/browser-handle.ts');
  for (const file of vnextFiles) {
    const rel = relative(vnextRoot, file).replaceAll('\\', '/');
    if (
      !rel.endsWith('/index.ts') &&
      rel !== 'index.ts' &&
      file !== browserHandle &&
      rel !== 'history/linear.ts'
    ) {
      continue;
    }
    const domain = getDomain(vnextRoot, file);
    if (!domain || isReactAllowedFile(vnextRoot, file, domain)) continue;
    const name = rel.replace(/\/index\.ts$/, '');
    discoveredEntries.set(name, {
      entry: file,
      forbidDom: !LAYER_1.has(domain) && !isBrowserClientFile(vnextRoot, file),
      forbidReact: true,
      name,
    });
  }
  for (const name of requiredNames) {
    if (!discoveredEntries.has(name)) {
      const indexEntry = resolve(vnextRoot, `${name}/index.ts`);
      const fileEntry = resolve(vnextRoot, `${name}.ts`);
      discoveredEntries.set(name, {
        entry: existsSync(indexEntry) ? indexEntry : fileEntry,
        forbidDom: name !== 'dom',
        forbidReact: true,
        name,
      });
    }
  }
  const existingTargets = [];
  for (const target of discoveredEntries.values()) {
    if (!existsSync(target.entry)) {
      missingClosureErrors.push(
        `[Closure] Missing required closure entrypoint "${target.name}" (${relative(rootDir, target.entry)})`
      );
      continue;
    }
    existingTargets.push(target);
  }
  stats.closureTargetCount = existingTargets.length;

  const baseExternal = [
    'katex',
    'react',
    'react-dom',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    'node:*',
    'bun:*',
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ];
  const hasBrowserHandle = existsSync(browserHandle);
  const regularTargets = existingTargets.filter(
    (target) => !(target.name === 'test' && hasBrowserHandle)
  );
  const testingTarget = existingTargets.find(
    (target) => target.name === 'test' && hasBrowserHandle
  );

  const closureOutDir = resolve(rootDir, '.tmp/vnext-closure-check');
  if (regularTargets.length > 0) {
    stats.closureEsbuildCalls += 1;
    const entryPoints = Object.fromEntries(
      regularTargets.map((target, idx) => [`entry-${idx}`, target.entry])
    );
    closureBuildJobs.push({
      promise: esbuild
        .build({
          absWorkingDir: rootDir,
          alias: {
            nanoid: resolve(vnextRoot, 'core/nanoid.ts'),
          },
          bundle: true,
          entryPoints,
          external: baseExternal,
          format: 'esm',
          metafile: true,
          outdir: closureOutDir,
          platform: 'neutral',
          splitting: false,
          target: 'es2022',
          write: false,
        })
        .then(
          (res) => ({ ok: true, res }),
          (error) => ({ error, ok: false })
        ),
      targets: regularTargets,
    });
  }
  if (testingTarget) {
    stats.closureEsbuildCalls += 1;
    // Check the browser handle separately so the other testing exports stay headless.
    closureBuildJobs.push({
      promise: esbuild
        .build({
          absWorkingDir: rootDir,
          alias: {
            nanoid: resolve(vnextRoot, 'core/nanoid.ts'),
          },
          bundle: true,
          entryPoints: { 'entry-0': testingTarget.entry },
          external: [...baseExternal, browserHandle],
          format: 'esm',
          metafile: true,
          outdir: resolve(closureOutDir, 'subpaths-testing'),
          platform: 'neutral',
          splitting: false,
          target: 'es2022',
          write: false,
        })
        .then(
          (res) => ({ ok: true, res }),
          (error) => ({ error, ok: false })
        ),
      targets: [testingTarget],
    });
  }

  return { closureBuildJobs, missingClosureErrors };
}

export async function verifyClosureBuilds({
  astParser,
  closureBuildJobs,
  fail,
  inputDomScanCache,
  noCache = false,
  rootDir,
  stats,
}) {
  if (closureBuildJobs.length === 0) return;

  const cacheDir = !isVnextDagCacheDisabled({ noCache })
    ? resolveVnextDagCacheDir(rootDir)
    : null;
  const cacheVersion = cacheDir ? getVnextDagAnalyzerVersion() : null;
  const externalCacheFile = cacheDir
    ? join(cacheDir, 'external-dom-scan.json')
    : null;
  const externalDiskCache = externalCacheFile
    ? (readVersionedCache(externalCacheFile, cacheVersion) ?? {})
    : null;
  let externalCacheDirty = false;

  const scanInputFileOnce = (inputPath) => {
    const abs = resolve(rootDir, inputPath);
    const cached = inputDomScanCache.get(abs);
    if (cached) return cached;
    if (abs.endsWith('.json')) {
      const clean = { hits: [], unknown: false };
      inputDomScanCache.set(abs, clean);
      return clean;
    }
    if (!existsSync(abs) || !SCANNABLE_JS_TS_FILE.test(abs)) {
      const unknown = { hits: [], unknown: true };
      inputDomScanCache.set(abs, unknown);
      return unknown;
    }
    let st = null;
    if (externalDiskCache) {
      try {
        st = statSync(abs);
        const diskEntry = externalDiskCache[abs];
        if (
          diskEntry &&
          diskEntry.size === st.size &&
          diskEntry.mtimeMs === st.mtimeMs
        ) {
          const entry = { hits: diskEntry.hits, unknown: diskEntry.unknown };
          inputDomScanCache.set(abs, entry);
          return entry;
        }
      } catch {
        st = null;
      }
    }
    try {
      const code = readFileSync(abs, 'utf-8');
      if (!mayReferenceBrowserDomGlobals(code)) {
        const clean = { hits: [], unknown: false };
        inputDomScanCache.set(abs, clean);
        if (externalDiskCache && st) {
          externalDiskCache[abs] = {
            hits: [],
            mtimeMs: st.mtimeMs,
            size: st.size,
            unknown: false,
          };
          externalCacheDirty = true;
        }
        return clean;
      }
      stats.uncheckedInputAstScans += 1;
      const hits = findBrowserDomGlobalsInCode(astParser, code, abs);
      const entry = { hits, unknown: false };
      inputDomScanCache.set(abs, entry);
      if (externalDiskCache && st) {
        externalDiskCache[abs] = {
          hits,
          mtimeMs: st.mtimeMs,
          size: st.size,
          unknown: false,
        };
        externalCacheDirty = true;
      }
      return entry;
    } catch {
      const unknown = { hits: [], unknown: true };
      inputDomScanCache.set(abs, unknown);
      return unknown;
    }
  };

  const builtJobs = await Promise.all(
    closureBuildJobs.map(async (job) => {
      const outcome = await job.promise;
      if (!outcome.ok) throw outcome.error;
      return { res: outcome.res, targets: job.targets };
    })
  );

  const verifyClosureOutput = (target, metaInputs, outMeta, outCode) => {
    const emittedEntries = Object.entries(outMeta?.inputs ?? {});
    const inputs = collectReachableInputs(
      metaInputs,
      outMeta?.entryPoint,
      emittedEntries.map(([inputPath]) => inputPath)
    );
    const metaImports = (outMeta?.imports ?? []).map((imp) => imp.path);
    const leakedReact = metaImports.filter(
      (pkgPath) =>
        pkgPath === 'react' ||
        pkgPath.startsWith('react/') ||
        pkgPath.startsWith('react-dom')
    );
    if (
      target.forbidReact &&
      (leakedReact.length > 0 ||
        inputs.some(
          (inp) => /(?:^|\/)react\//.test(inp) || inp.includes('react-dom')
        ) ||
        /from\s*["']react(?:-dom)?(?:\/[^"']*)?["']/.test(outCode))
    ) {
      fail(
        `[Closure] ${target.name} closure pulls in React (${leakedReact.join(', ') || 'bundle'})`
      );
    }
    const leakedRuntime = metaImports.filter(
      (pkgPath) => pkgPath.startsWith('node:') || pkgPath.startsWith('bun:')
    );
    if (leakedRuntime.length > 0) {
      fail(
        `[Closure] ${target.name} closure pulls in non-neutral runtime imports: ${leakedRuntime.join(', ')}`
      );
    }
    if (target.forbidDom && inputs.some((inp) => /(?:^|\/)dom\//.test(inp))) {
      fail(`[Closure] ${target.name} closure pulls in DOM layer`);
    }
    if (target.forbidDom && astParser) {
      let needsBundleAstScan = false;
      const candidateTokens = new Set();
      for (const [inputPath, inputMeta] of emittedEntries) {
        if (inputMeta?.bytesInOutput === 0) continue;
        const scan = scanInputFileOnce(inputPath);
        if (scan.unknown) {
          needsBundleAstScan = true;
          break;
        }
        for (const hit of scan.hits) {
          const token = extractDomHitToken(hit);
          if (!token) {
            needsBundleAstScan = true;
            break;
          }
          candidateTokens.add(token);
        }
        if (needsBundleAstScan) break;
      }
      if (
        !needsBundleAstScan &&
        candidateTokens.size > 0 &&
        new RegExp(`\\b(?:${[...candidateTokens].join('|')})\\b`).test(outCode)
      ) {
        needsBundleAstScan = true;
      }
      if (needsBundleAstScan) {
        stats.bundleAstScans += 1;
        const domHits = findBrowserDomGlobalsInCode(
          astParser,
          outCode,
          `${target.name}.js`
        );
        if (domHits.length > 0) {
          fail(
            `[Closure] ${target.name} neutral bundle references browser DOM globals: ${domHits.slice(0, 5).join(', ')}`
          );
        }
      }
    }
    if (inputs.some((inp) => inp.includes('packages/plitejs'))) {
      fail(`[Closure] ${target.name} closure pulls in legacy packages/plitejs`);
    }
  };

  for (const { res, targets } of builtJobs) {
    const outputFileByIndex = new Map();
    for (const file of res.outputFiles ?? []) {
      const match = /entry-(\d+)\.js$/.exec(file.path);
      if (match) outputFileByIndex.set(Number(match[1]), file);
    }
    const outputsByIndex = new Map();
    for (const [outPath, outMeta] of Object.entries(
      res.metafile?.outputs ?? {}
    )) {
      const match = /entry-(\d+)\.js$/.exec(outPath);
      if (!match) continue;
      outputsByIndex.set(Number(match[1]), outMeta);
    }
    for (let idx = 0; idx < targets.length; idx += 1) {
      const target = targets[idx];
      const outMeta = outputsByIndex.get(idx);
      const outputFile = outputFileByIndex.get(idx);
      if (!outMeta || !outputFile) {
        fail(`[Closure] Missing esbuild output for "${target.name}"`);
        continue;
      }
      verifyClosureOutput(
        target,
        res.metafile?.inputs,
        outMeta,
        outputFile.text
      );
    }
  }

  if (externalCacheDirty && externalCacheFile && externalDiskCache) {
    writeVersionedCacheAtomic(
      externalCacheFile,
      cacheVersion,
      externalDiskCache
    );
  }
}
