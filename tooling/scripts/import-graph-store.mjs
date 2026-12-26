import fs from 'node:fs';
import path from 'node:path';

import {
  computeStoreSalt,
  isSpecifierEntry,
  MAX_STORED_RESOLUTIONS,
  MAX_STORED_SPECIFIERS,
  nativeRealpath,
  readRecord,
  readResolutionsMap,
  serializeResolutions,
  SETTLE_NS,
  sha1,
  stampOf,
  statOf,
  STORED_SPECIFIERS_PER_FILE,
  sweepStore,
  toPosixPath,
  writeAtomically,
} from './import-graph/store-fs.mjs';
import { createQuestionRecorder } from './import-graph/store-questions.mjs';

export const openStoredGraph = (
  directory,
  root,
  { scope },
  {
    graphModuleUrl,
    isFile,
    loadTypeScript,
    parseSource,
    parsesAsModule,
    preloadAliases,
    readCompilerOptions,
    repoRoot,
    resolveWith,
  }
) => {
  const store = path.join(
    directory,
    computeStoreSalt(
      graphModuleUrl,
      import.meta.url,
      repoRoot,
      preloadAliases()
    )
  );
  const specifiersFile = path.join(store, 'specifiers.json');
  const resolutionsFile = path.join(
    store,
    scope ? `resolutions-${sha1(scope)}.json` : 'resolutions.json'
  );
  const resolvedRoot = path.resolve(root);
  const realRoot = statOf(resolvedRoot)
    ? nativeRealpath(resolvedRoot)
    : resolvedRoot;
  const rootBases =
    realRoot === resolvedRoot ? [realRoot] : [realRoot, resolvedRoot];
  const rootPrefixes = rootBases.map((base) =>
    base.endsWith(path.sep) ? base : `${base}${path.sep}`
  );
  const isWin32 = process.platform === 'win32';
  const toRelative = (filePath) => {
    const normalized =
      !isWin32 &&
      filePath.startsWith(rootPrefixes[0]) &&
      !filePath.includes('/..') &&
      !filePath.includes('/./')
        ? filePath
        : path.resolve(filePath);
    for (let i = 0; i < rootBases.length; i += 1) {
      if (normalized === rootBases[i]) return '';
      const prefix = rootPrefixes[i];
      if (normalized.startsWith(prefix)) {
        const sliced = normalized.slice(prefix.length);
        return isWin32 ? toPosixPath(sliced) : sliced;
      }
    }
    return null;
  };
  const relDirCache = new Map();
  const toRelativeDir = (dirPath) => {
    let rel = relDirCache.get(dirPath);
    if (rel === undefined) {
      rel = toRelative(dirPath);
      relDirCache.set(dirPath, rel);
    }
    return rel;
  };
  const fromRelative = (rel) =>
    rel === ''
      ? realRoot
      : isWin32
        ? path.join(realRoot, ...rel.split('/'))
        : `${rootPrefixes[0]}${rel}`;

  const checkoutKey = scope ? `${realRoot}\0${scope}` : realRoot;
  const checkoutFile = path.join(store, `checkout-${sha1(checkoutKey)}.json`);
  const settled = BigInt(Date.now()) * 1_000_000n - SETTLE_NS;

  const storedSpecifiers = readRecord(specifiersFile);
  const sharedRecord = readRecord(resolutionsFile);
  const checkout = readRecord(checkoutFile);
  const storedFiles =
    checkout.files && typeof checkout.files === 'object' ? checkout.files : {};
  const usedSpecifiers = new Map();
  const files = new Map();
  let parsed = false;
  let restamped = false;

  const knownSpecifiers = (key) => {
    const entry =
      usedSpecifiers.get(key) ??
      (Object.hasOwn(storedSpecifiers, key) ? storedSpecifiers[key] : null);
    return isSpecifierEntry(entry) ? entry : undefined;
  };
  const statCache = new Map();
  const cachedBigStat = (filePath) => {
    let st = statCache.get(filePath);
    if (st === undefined) {
      try {
        st =
          fs.statSync(filePath, { bigint: true, throwIfNoEntry: false }) ??
          null;
      } catch {
        st = null;
      }
      statCache.set(filePath, st);
    }
    return st;
  };

  const parsedEntries = new Map();
  const entryOf = (filename) => {
    const cached = parsedEntries.get(filename);
    if (cached) return cached;
    if (!parsesAsModule(filename)) return [[], [], []];
    const stat = cachedBigStat(filename);
    if (!stat) {
      const error = new Error(
        `ENOENT: no such file or directory, stat '${filename}'`
      );
      error.code = 'ENOENT';
      throw error;
    }
    const stamp = stampOf(stat);
    const fileKey = toRelative(filename) ?? filename;
    const kept = Object.hasOwn(storedFiles, fileKey)
      ? storedFiles[fileKey]
      : null;
    let key = Array.isArray(kept) && kept[0] === stamp ? kept[1] : undefined;
    let entry = typeof key === 'string' && knownSpecifiers(key);
    if (!entry) {
      const bytes = fs.readFileSync(filename);
      key = sha1(bytes);
      entry = knownSpecifiers(key);
      if (!entry) {
        const { effects, specifiers, valueSpecifiers } = parseSource(
          filename,
          () => bytes.toString('utf-8')
        );
        entry = [specifiers, valueSpecifiers, effects];
        parsed = true;
      }
      restamped = true;
    }
    usedSpecifiers.set(key, entry);
    if (stat.ctimeNs < settled && stat.mtimeNs < settled) {
      files.set(fileKey, [stamp, key]);
    }
    parsedEntries.set(filename, entry);
    return entry;
  };
  const specifiersOf = (filename) => entryOf(filename)[0];
  const valueSpecifiersOf = (filename) => entryOf(filename)[1];
  const effectsOf = (filename) => entryOf(filename)[2];

  const recorder = createQuestionRecorder({
    cachedStat: cachedBigStat,
    fromRelative,
    isFile,
    loadTypeScript,
    readCompilerOptions,
    root,
    toRelative,
  });

  const {
    storedQuestions: storedSharedQuestions,
    storedResolutions: storedSharedResolutions,
  } = readResolutionsMap(sharedRecord);
  const sharedHolds = recorder.createSharedValidator(storedSharedQuestions);

  const {
    storedQuestions: storedLocalQuestions,
    storedResolutions: storedLocalResolutions,
  } = readResolutionsMap(checkout);
  const localHolds = recorder.createLocalValidator(storedLocalQuestions);

  const resolvedCache = new Map();
  const sharedResolutions = new Map();
  const localResolutions = new Map();
  let sharedResolved = false;
  let localResolved = false;

  const resolve = (fromFile, specifier) => {
    const fromDir = path.dirname(fromFile);
    const absKey = `${fromDir}\0${specifier}`;
    if (resolvedCache.has(absKey)) return resolvedCache.get(absKey);

    const relDir = toRelativeDir(fromDir);
    const relKey = relDir === null ? null : `${relDir}\0${specifier}`;
    if (relKey !== null) {
      const kept = storedSharedResolutions.get(relKey);
      // Every resolution asks at least for its file's real path.
      if (kept?.indexes.length > 0 && kept.indexes.every(sharedHolds)) {
        const result = kept.result === null ? null : fromRelative(kept.result);
        sharedResolutions.set(relKey, {
          indexes: kept.indexes,
          result: kept.result,
        });
        resolvedCache.set(absKey, result);
        return result;
      }
    }

    const keptLocal = storedLocalResolutions.get(absKey);
    const localKeys = keptLocal?.indexes.map(localHolds);
    if (localKeys?.length > 0 && localKeys.every(Boolean)) {
      localResolutions.set(absKey, {
        asked: localKeys,
        result: keptLocal.result,
      });
      resolvedCache.set(absKey, keptLocal.result);
      return keptLocal.result;
    }

    const { askedKeys, result } = recorder.record((io) =>
      resolveWith(io, fromFile, specifier)
    );

    const relResult = result === null ? null : toRelative(result);
    const relQuestions =
      relKey !== null &&
      (result === null || relResult !== null) &&
      askedKeys.length > 0
        ? recorder.toSharedQuestions(askedKeys)
        : null;
    if (relQuestions) {
      sharedResolutions.set(relKey, {
        questions: relQuestions,
        result: relResult,
      });
      sharedResolved = true;
    } else {
      localResolutions.set(absKey, { asked: askedKeys, result });
      localResolved = true;
    }
    resolvedCache.set(absKey, result);
    return result;
  };

  const save = () => {
    try {
      if (parsed) {
        const entries = [
          ...Object.entries(readRecord(specifiersFile)).filter(
            ([key]) => !usedSpecifiers.has(key)
          ),
          ...usedSpecifiers,
        ];
        writeAtomically(
          specifiersFile,
          JSON.stringify(
            Object.fromEntries(
              entries.slice(
                -Math.max(
                  MAX_STORED_SPECIFIERS,
                  STORED_SPECIFIERS_PER_FILE * Math.max(usedSpecifiers.size, 1)
                )
              )
            )
          )
        );
      }
      if (sharedResolved) {
        const disk = readResolutionsMap(readRecord(resolutionsFile));
        const merged = [];
        for (const [key, { indexes, result }] of disk.storedResolutions) {
          if (sharedResolutions.has(key)) continue;
          const entryQuestions = indexes.map(
            (index) => disk.storedQuestions[index]
          );
          if (
            entryQuestions.length > 0 &&
            entryQuestions.every(recorder.isValidSharedQuestion)
          ) {
            merged.push([key, { questions: entryQuestions, result }]);
          }
        }
        for (const [key, entry] of sharedResolutions) {
          merged.push([
            key,
            entry.questions
              ? entry
              : {
                  questions: entry.indexes.map(
                    (index) => storedSharedQuestions[index]
                  ),
                  result: entry.result,
                },
          ]);
        }
        writeAtomically(
          resolutionsFile,
          JSON.stringify(
            serializeResolutions(
              merged.slice(
                -Math.max(MAX_STORED_RESOLUTIONS, sharedResolutions.size * 2)
              )
            )
          )
        );
      }
      if (parsed || localResolved || restamped) {
        const localEntries = [...localResolutions].map(
          ([key, { asked: questionKeys, result }]) => [
            key,
            {
              questions: questionKeys.map((question) => {
                const sep = question.indexOf('\0');
                return [
                  question.slice(0, sep),
                  question.slice(sep + 1),
                  recorder.getAnswer(question),
                ];
              }),
              result,
            },
          ]
        );
        writeAtomically(
          checkoutFile,
          JSON.stringify({
            files: Object.fromEntries(files),
            ...serializeResolutions(localEntries),
          })
        );
      }
      if (parsed || sharedResolved || localResolved || restamped) {
        sweepStore(
          directory,
          store,
          new Set([specifiersFile, resolutionsFile, checkoutFile])
        );
      }
    } catch {
      // The store only saves time; a scan that cannot write it is still right.
    }
  };

  return {
    moduleEffects: effectsOf,
    moduleSpecifiers: specifiersOf,
    resolveImport: resolve,
    save,
    valueSpecifiers: valueSpecifiersOf,
  };
};
