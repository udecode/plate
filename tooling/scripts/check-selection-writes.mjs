#!/usr/bin/env node
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  EXCEPTIONS,
  WATCHED_WORD_RE,
  WRITER_EXCEPTIONS,
  createRawSelectionWriterMatcher,
  createSafeRealpath,
  enclosingFunction,
  isLibDomFile,
  isRawWriterKind,
  ts,
} from './selection-writes/selection-writes-ast.mjs';
import {
  collectSourceFileHashes,
  computeCheckerFingerprint,
  extractFileGraphMetadata,
  isSelectionWritesCacheDisabled,
  planIncrementalSelectionWrites,
  readSelectionWritesSnapshot,
  writeSelectionWritesSnapshot,
} from './selection-writes/selection-writes-cache.mjs';
import { createCheckContext } from './selection-writes/selection-writes-reach.mjs';
import { readsOf } from './selection-writes/selection-writes-reads.mjs';

const TEST_PACKAGES = new Set(['playwright']);
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts)$/u;
const REFUSED_SCRIPT_FILE = /\.(?:js|jsx|mjs|cjs)$/u;
const SKIPPED_FILE = /\.(?:spec|test)\.|\.d\.ts$/u;
const SKIPPED_DIRECTORY = new Set(['__tests__', 'test']);

const listSourceFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORY.has(entry.name)
        ? []
        : listSourceFiles(entryPath);
    }

    return (SOURCE_FILE.test(entry.name) ||
      REFUSED_SCRIPT_FILE.test(entry.name)) &&
      !SKIPPED_FILE.test(entry.name)
      ? [entryPath]
      : [];
  });

export const findSelectionWrites = ({
  collectGraph = false,
  files,
  options,
  root,
}) => {
  const safeRealpath = createSafeRealpath();
  const program = ts.createProgram(files, { ...options, noEmit: true });
  const checker = program.getTypeChecker();
  const isWriterFile = createRawSelectionWriterMatcher(root, safeRealpath);
  const ctx = createCheckContext(program, checker, isWriterFile, safeRealpath);
  const found = [];

  if (!program.getSourceFiles().some((file) => isLibDomFile(file.fileName))) {
    throw new Error('lib.dom.d.ts is not in the program');
  }

  for (const fileName of files) {
    const file = program.getSourceFile(fileName);
    const relative = path.relative(root, fileName).split(path.sep).join('/');

    if (!file) throw new Error(`${relative}: not in the program`);

    const realFile = safeRealpath(file.fileName);
    const fileHasWriterReach = ctx.writerReachableFiles.has(realFile);
    const fileHasDomSelReach =
      ctx.hasAmbientDomSelection ||
      ctx.domSelectionReachableFiles.has(realFile);
    const fileHasWatchedKeyReach = ctx.watchedKeyReachableFiles.has(realFile);

    if (
      !fileHasWriterReach &&
      !fileHasDomSelReach &&
      !fileHasWatchedKeyReach &&
      !WATCHED_WORD_RE.test(file.text)
    ) {
      continue;
    }

    const fileFlags = {
      fileHasDomSelReach,
      fileHasWatchedKeyReach,
      fileHasWriterReach,
    };
    const visit = (node) => {
      for (const read of readsOf(checker, ctx, node, fileFlags)) {
        const { line, character } = file.getLineAndCharacterOfPosition(
          node.getStart()
        );
        const fn = enclosingFunction(node);
        const table = isRawWriterKind(read.kind)
          ? WRITER_EXCEPTIONS
          : EXCEPTIONS;

        found.push({
          column: character + 1,
          exception: table.find(
            (exception) => exception.file === relative && exception.fn === fn
          ),
          file: relative,
          fn,
          kind: read.kind,
          line: line + 1,
          method: read.method,
        });
      }

      ts.forEachChild(node, visit);
    };

    visit(file);
  }

  if (collectGraph) {
    return {
      found,
      graphMeta: extractFileGraphMetadata(program, root, files, safeRealpath),
    };
  }

  return found;
};

const readTsconfig = (repoRoot) => {
  const { config, error } = ts.readConfigFile(
    path.join(repoRoot, 'tsconfig.json'),
    (file) => ts.sys.readFile(file)
  );

  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }

  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, repoRoot);

  if (parsed.errors.length > 0) {
    throw new Error(
      parsed.errors
        .map((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
        )
        .join('\n')
    );
  }

  return parsed.options;
};

const hydrateFinding = (raw) => {
  const table = isRawWriterKind(raw.kind) ? WRITER_EXCEPTIONS : EXCEPTIONS;
  return {
    ...raw,
    exception: table.find(
      (exception) => exception.file === raw.file && exception.fn === raw.fn
    ),
  };
};

const dehydrateFinding = ({ column, file, fn, kind, line, method }) => ({
  column,
  file,
  fn,
  kind,
  line,
  method,
});

const formatFinding = ({ column, file, kind, line, method }) => {
  const at = `${file}:${line}:${column}`;

  if (kind === 'computed-key') {
    return `${at}: a Selection member read by a computed key; name the method so the check can see it.`;
  }
  if (kind === 'raw-writer-computed-key') {
    return `${at}: a raw selection-writes member read by a computed key; write through writeEditableDOMSelection or clearEditableDOMSelection (plitejs dom/plugin/dom-root-runtime.ts).`;
  }
  if (kind === 'raw-writer-namespace') {
    return `${at}: namespace ${method} containing raw selection writers passed as a value; import the non-writer helpers directly instead.`;
  }
  if (kind === 'raw-writer') {
    return `${at}: raw ${method}; write through writeEditableDOMSelection or clearEditableDOMSelection (plitejs dom/plugin/dom-root-runtime.ts).`;
  }

  return kind === 'selection'
    ? `${at}: Selection.${method}; write through writeEditableDOMSelection or clearEditableDOMSelection (plitejs dom/plugin/dom-root-runtime.ts) or read a range copy with readDOMSelectionRange (plitejs dom/utils/selection-writes.ts).`
    : `${at}: ${method} on an any; type the object so the check can tell a Selection or raw writer from another value.`;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  let repoRoot = path.resolve(import.meta.dirname, '../..');
  let scopedFiles = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) {
      i += 1;
      repoRoot = path.resolve(argv[i]);
    } else if (argv[i] === '--files') {
      scopedFiles ??= [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        i += 1;
        scopedFiles.push(argv[i]);
      }
    }
  }
  const packagesRoot = path.join(repoRoot, 'packages');
  const listed =
    scopedFiles !== null
      ? [
          ...new Set(
            scopedFiles
              .map((file) => path.resolve(repoRoot, file))
              .filter((abs) => {
                const rel = path
                  .relative(repoRoot, abs)
                  .split(path.sep)
                  .join('/');
                return (
                  existsSync(abs) &&
                  /^packages\/(?!test\/)[^/]+\/src\//u.test(rel) &&
                  (SOURCE_FILE.test(rel) || REFUSED_SCRIPT_FILE.test(rel)) &&
                  !SKIPPED_FILE.test(rel) &&
                  !/(?:^|\/)(?:__tests__|test)\//u.test(rel)
                );
              })
          ),
        ]
      : readdirSync(packagesRoot, { withFileTypes: true })
          .filter(
            (entry) => entry.isDirectory() && !TEST_PACKAGES.has(entry.name)
          )
          .map((entry) => path.join(packagesRoot, entry.name, 'src'))
          .filter((sourceRoot) => existsSync(sourceRoot))
          .flatMap(listSourceFiles);
  const files = listed.filter((file) => SOURCE_FILE.test(file));
  const scopedRelSet =
    scopedFiles !== null
      ? new Set(
          scopedFiles.map((file) =>
            path
              .relative(repoRoot, path.resolve(repoRoot, file))
              .split(path.sep)
              .join('/')
          )
        )
      : null;
  const scripts = listed
    .filter((file) => REFUSED_SCRIPT_FILE.test(file))
    .map(
      (file) =>
        `${path.relative(repoRoot, file).split(path.sep).join('/')}: a JavaScript file in src; write it in TypeScript so the check can read its types.`
    );

  let found = [];
  let cacheUpdate = null;

  if (files.length > 0) {
    const canCache =
      scopedFiles === null &&
      scripts.length === 0 &&
      !isSelectionWritesCacheDisabled();
    const absByRel = new Map(
      files.map((abs) => [
        path.relative(repoRoot, abs).split(path.sep).join('/'),
        abs,
      ])
    );
    const checkerHash = canCache ? computeCheckerFingerprint(repoRoot) : null;
    const currentHashes = checkerHash
      ? collectSourceFileHashes(repoRoot, files)
      : null;
    const snapshot =
      checkerHash && currentHashes
        ? readSelectionWritesSnapshot(repoRoot, checkerHash)
        : null;
    const plan =
      checkerHash && currentHashes
        ? planIncrementalSelectionWrites({ absByRel, currentHashes, snapshot })
        : { mode: 'full' };

    if (plan.mode === 'cached') {
      for (const rel of absByRel.keys()) {
        for (const raw of snapshot.files[rel]?.findings ?? []) {
          found.push(hydrateFinding(raw));
        }
      }
    } else if (plan.mode === 'incremental') {
      const affectedSet = new Set(plan.affected);
      const affectedAbs = plan.affected.map((rel) => absByRel.get(rel));
      const { found: freshFound, graphMeta } = findSelectionWrites({
        collectGraph: true,
        files: affectedAbs,
        options: readTsconfig(repoRoot),
        root: repoRoot,
      });
      const freshByRel = new Map();
      for (const finding of freshFound) {
        let list = freshByRel.get(finding.file);
        if (!list) {
          list = [];
          freshByRel.set(finding.file, list);
        }
        list.push(finding);
      }
      const nextSnapshotFiles = {};
      for (const rel of absByRel.keys()) {
        if (affectedSet.has(rel)) {
          const list = freshByRel.get(rel) ?? [];
          found.push(...list);
          const meta = graphMeta.get(rel) ?? { hasAmbient: false, imports: [] };
          nextSnapshotFiles[rel] = {
            findings: list.map(dehydrateFinding),
            hasAmbient: meta.hasAmbient,
            hash: currentHashes.get(rel),
            imports: meta.imports,
          };
        } else {
          const prev = snapshot.files[rel];
          for (const raw of prev?.findings ?? []) {
            found.push(hydrateFinding(raw));
          }
          nextSnapshotFiles[rel] = prev;
        }
      }
      cacheUpdate = { checkerHash, filesMap: nextSnapshotFiles };
    } else if (checkerHash && currentHashes) {
      const { found: fullFound, graphMeta } = findSelectionWrites({
        collectGraph: true,
        files,
        options: readTsconfig(repoRoot),
        root: repoRoot,
      });
      found = fullFound;
      const byRel = new Map();
      for (const finding of fullFound) {
        let list = byRel.get(finding.file);
        if (!list) {
          list = [];
          byRel.set(finding.file, list);
        }
        list.push(finding);
      }
      const nextSnapshotFiles = {};
      for (const rel of absByRel.keys()) {
        const meta = graphMeta.get(rel) ?? { hasAmbient: false, imports: [] };
        nextSnapshotFiles[rel] = {
          findings: (byRel.get(rel) ?? []).map(dehydrateFinding),
          hasAmbient: meta.hasAmbient,
          hash: currentHashes.get(rel),
          imports: meta.imports,
        };
      }
      cacheUpdate = { checkerHash, filesMap: nextSnapshotFiles };
    } else {
      found = findSelectionWrites({
        files,
        options: readTsconfig(repoRoot),
        root: repoRoot,
      });
    }
  }

  const problems = found
    .filter((finding) => !finding.exception)
    .map(formatFinding)
    .concat(scripts);
  const stale = [...EXCEPTIONS, ...WRITER_EXCEPTIONS]
    .filter((exception) => !scopedRelSet || scopedRelSet.has(exception.file))
    .filter(
      (exception) => !found.some((finding) => finding.exception === exception)
    )
    .map(
      ({ file, fn }) =>
        `${file}: the exception for ${fn} matches no selection read or raw writer; delete it.`
    );

  if (problems.length + stale.length > 0) {
    console.error([...problems, ...stale].join('\n'));
    console.error(
      `check-selection-writes: ${problems.length + stale.length} finding(s)`
    );
    process.exit(1);
  }

  if (cacheUpdate) {
    writeSelectionWritesSnapshot(
      repoRoot,
      cacheUpdate.checkerHash,
      cacheUpdate.filesMap
    );
  }

  const selectionReads = found.filter((f) => !isRawWriterKind(f.kind)).length;
  const rawWriterReads = found.length - selectionReads;

  console.info(
    `check-selection-writes: ${files.length} files, ${selectionReads} Selection reads and ${rawWriterReads} raw writer calls, all inside the ${EXCEPTIONS.length + WRITER_EXCEPTIONS.length} exceptions.`
  );
}
