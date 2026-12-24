// Minimal consumer bundling via Bun and per-template artifact measurements.
import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

import { templateWebAbs, templateWebRel } from '../template-layout.mjs';
import { scanClientChunks } from './chunk-scan.mjs';
import {
  buildSourceTsconfig,
  plateConsumerDistEntries,
  plateConsumerSourceEntries,
  REPO_ROOT,
  round1,
  sha256Short,
} from './entries.mjs';
import {
  parseNextRouteInitialJs,
  parseTanstackDocumentPreloads,
} from './route-preloads.mjs';

const execFileAsync = promisify(execFile);

export const FORBIDDEN_NON_LENS_MODULES = [
  'lens-bootstrap',
  'lens-runtime',
  'lens-write-adapter',
  'lens-change-lift',
  'lens-change-project',
  'lens-text-mask',
  'lens-elements',
];

export const FORBIDDEN_BROWSER_HTML_MODULES = [
  'htmlAstBackend',
  'parse5',
  'entities',
];
export const CRITICAL_VENDOR_CHUNK_RE =
  /^(?:ui-sdk|ui-vendor|tanstack-vendor)\b/u;

function parseMeasureConsumerOutput({ forbiddenModules, metaPath, outPath }) {
  const buf = readFileSync(outPath);
  const gzipBytes = gzipSync(buf, { level: 9 }).length;
  const meta = existsSync(metaPath)
    ? JSON.parse(readFileSync(metaPath, 'utf-8'))
    : null;
  const inputFiles = Object.keys(meta?.inputs ?? {});
  const forbiddenImports =
    forbiddenModules.length > 0
      ? inputFiles
          .filter((input) => {
            const normalized = input.replaceAll('\\', '/');
            const base = path.basename(normalized);
            return forbiddenModules.some(
              (stem) =>
                base === stem ||
                base.startsWith(`${stem}.`) ||
                base.startsWith(`${stem}-`) ||
                normalized.includes(`/node_modules/${stem}/`)
            );
          })
          .sort((a, b) => a.localeCompare(b))
      : [];
  return {
    forbiddenImports,
    gzipBytes,
    gzipKb: round1(gzipBytes / 1024),
    inputCount: inputFiles.length,
    rawBytes: buf.length,
    rawKb: round1(buf.length / 1024),
    sha256: sha256Short(buf),
  };
}

function buildBunConsumerArgs({ entryPath, metaPath, outPath, tsconfigPath }) {
  return [
    'build',
    entryPath,
    '--minify',
    '--target=browser',
    '--external=react',
    '--external=react-dom',
    '--external=react/jsx-runtime',
    '--external=react/jsx-dev-runtime',
    `--metafile=${metaPath}`,
    `--tsconfig-override=${tsconfigPath}`,
    `--outfile=${outPath}`,
  ];
}

/**
 * Bundle a minimal consumer snippet with Bun (minified browser target, React
 * external) and return exact raw & gzip KB, output hash, and any forbidden
 * bundled modules detected via the Bun metafile.
 */
export function measureConsumerEntry({
  entryCode,
  forbiddenModules = [],
  name,
  repoRoot = REPO_ROOT,
  tsconfig = { compilerOptions: { moduleResolution: 'bundler' } },
}) {
  const workDir = mkdtempSync(path.join(tmpdir(), `plate-bundle-${name}-`));
  try {
    const entryPath = path.join(workDir, `${name}.mjs`);
    const outPath = path.join(workDir, `${name}.out.js`);
    const metaPath = path.join(workDir, `${name}.meta.json`);
    const tsconfigPath = path.join(workDir, 'tsconfig.json');
    writeFileSync(entryPath, entryCode);
    writeFileSync(tsconfigPath, JSON.stringify(tsconfig));
    execFileSync(
      'bun',
      buildBunConsumerArgs({ entryPath, metaPath, outPath, tsconfigPath }),
      { cwd: repoRoot, stdio: 'pipe' }
    );
    return parseMeasureConsumerOutput({ forbiddenModules, metaPath, outPath });
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
}

async function measureConsumerEntryAsync({
  entryCode,
  forbiddenModules = [],
  name,
  repoRoot = REPO_ROOT,
  tsconfig = { compilerOptions: { moduleResolution: 'bundler' } },
}) {
  const workDir = mkdtempSync(path.join(tmpdir(), `plate-bundle-${name}-`));
  try {
    const entryPath = path.join(workDir, `${name}.mjs`);
    const outPath = path.join(workDir, `${name}.out.js`);
    const metaPath = path.join(workDir, `${name}.meta.json`);
    const tsconfigPath = path.join(workDir, 'tsconfig.json');
    writeFileSync(entryPath, entryCode);
    writeFileSync(tsconfigPath, JSON.stringify(tsconfig));
    await execFileAsync(
      'bun',
      buildBunConsumerArgs({ entryPath, metaPath, outPath, tsconfigPath }),
      { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024 }
    );
    return parseMeasureConsumerOutput({ forbiddenModules, metaPath, outPath });
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
}

export function startPackageConsumerBundles(
  root = REPO_ROOT,
  { fromSource = false } = {}
) {
  const resolvedRoot = path.resolve(root);
  const tsconfig = fromSource
    ? buildSourceTsconfig(resolvedRoot)
    : { compilerOptions: { moduleResolution: 'bundler' } };

  const {
    core: pliteIndex,
    outline: pliteOutlineIndex,
    react: plateReactIndex,
    static: plateStaticIndex,
  } = fromSource
    ? plateConsumerSourceEntries(resolvedRoot)
    : plateConsumerDistEntries(resolvedRoot);

  const promise = Promise.all([
    pliteIndex && existsSync(pliteIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { createEditor } from ${JSON.stringify(pliteIndex)};\nconsole.log(createEditor);\n`,
          forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
          name: 'plite-core',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    plateReactIndex && existsSync(plateReactIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { createEditor, EditorRoot, EditorContent } from ${JSON.stringify(plateReactIndex)};\nconsole.log(createEditor, EditorRoot, EditorContent);\n`,
          forbiddenModules: [
            ...FORBIDDEN_NON_LENS_MODULES,
            ...FORBIDDEN_BROWSER_HTML_MODULES,
          ],
          name: 'plate-react',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    pliteOutlineIndex && existsSync(pliteOutlineIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { extractOutline } from ${JSON.stringify(pliteOutlineIndex)};\nconsole.log(extractOutline);\n`,
          forbiddenModules: FORBIDDEN_NON_LENS_MODULES,
          name: 'plite-outline-fold',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
    plateStaticIndex && existsSync(plateStaticIndex)
      ? measureConsumerEntryAsync({
          entryCode: `import { EditorStatic } from ${JSON.stringify(plateStaticIndex)};\nconsole.log(EditorStatic);\n`,
          forbiddenModules: [
            ...FORBIDDEN_NON_LENS_MODULES,
            ...FORBIDDEN_BROWSER_HTML_MODULES,
          ],
          name: 'plate-static',
          repoRoot: resolvedRoot,
          tsconfig,
        })
      : null,
  ]);
  promise.catch(() => {});
  return promise;
}

export async function measureAppBundleArtifacts(root, appName) {
  const resolvedRoot = path.resolve(root ?? REPO_ROOT);
  if (appName === 'agent') {
    return {
      agentWorkspace: parseNextRouteInitialJs(
        templateWebAbs(resolvedRoot, 'agent')
      ),
    };
  }
  const appRel = templateWebRel(resolvedRoot, appName);
  const { cycles, topLevelAwaits } = scanClientChunks(
    path.join(resolvedRoot, appRel, 'dist/client/assets'),
    { cycleFilter: (chunk) => CRITICAL_VENDOR_CHUNK_RE.test(chunk) }
  );
  const doc = await parseTanstackDocumentPreloads(
    templateWebAbs(resolvedRoot, appName)
  );
  return {
    clientChunkTopLevelAwaits: topLevelAwaits.map((hit) => ({
      app: `private-apps/${appName}`,
      ...hit,
    })),
    doc,
    vendorChunkCycles: cycles.map((cycle) => ({
      app: `private-apps/${appName}`,
      cycle,
    })),
  };
}
