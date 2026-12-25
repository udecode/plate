import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STORE_DAYS = 1;
const MAX_STORE_BYTES = 128 * 1024 * 1024;
const MAX_SALT_DIRS = 3;
const MAX_STORED_SPECIFIERS = 20_000;
const MAX_STORED_RESOLUTIONS = 30_000;
const PATH_ANSWER_KINDS = new Set(['nativeRealpath', 'realpath']);

// The specifier store keeps at least this many entries per file a scan reads,
// so other checkouts' files stay without the store growing for ever.
const STORED_SPECIFIERS_PER_FILE = 3;

// A stamp taken this soon after a file changed can miss a second change made
// within the same timestamp tick, so such a file is read again next time.
const SETTLE_NS = 2_000_000_000n;

const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

const sha1 = (data) => createHash('sha1').update(data).digest('hex');

const toPosixPath = (file) => file.split(path.sep).join('/');

const writeAtomically = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
};

const statOf = (file) => {
  try {
    return fs.statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
};

const nativeRealpath = (file) => {
  try {
    return process.platform === 'win32' && file.length >= 260
      ? fs.realpathSync(file)
      : fs.realpathSync.native(file);
  } catch {
    return file;
  }
};

const stampOf = (stat) =>
  `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;

const lstatOf = (file) => {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
};

const diskBytes = (stat) => Math.max(stat.size, (stat.blocks ?? 0) * 512);

const measureEntry = (entryPath) => {
  const stat = lstatOf(entryPath);
  if (!stat) return null;
  let { mtimeMs } = stat;
  let size = diskBytes(stat);
  if (stat.isDirectory()) {
    let names;
    try {
      names = fs.readdirSync(entryPath);
    } catch {
      return { mtimeMs, size };
    }
    for (const name of names) {
      const child = measureEntry(path.join(entryPath, name));
      if (!child) continue;
      mtimeMs = Math.max(mtimeMs, child.mtimeMs);
      size += child.size;
    }
  }
  return { mtimeMs, size };
};

const touchIfOld = (file, now) => {
  const stat = lstatOf(file);
  if (!stat || now - stat.mtimeMs < TOUCH_INTERVAL_MS) return;
  try {
    const time = new Date(now);
    fs.utimesSync(file, time, time);
  } catch {
    // Another process may have replaced or removed the file.
  }
};

const sweepStore = (directory, currentStore, keepFiles) => {
  const now = Date.now();
  const cutoff = now - STORE_DAYS * 24 * 60 * 60 * 1000;
  let keptBytes = 0;
  const evictable = [];

  for (const file of keepFiles) touchIfOld(file, now);

  let topNames;
  try {
    topNames = fs.readdirSync(directory);
  } catch {
    return;
  }

  const otherSalts = [];
  for (const name of topNames) {
    const entry = path.join(directory, name);
    if (entry === currentStore) {
      let storeNames;
      try {
        storeNames = fs.readdirSync(currentStore);
      } catch {
        continue;
      }
      for (const childName of storeNames) {
        const child = path.join(currentStore, childName);
        const measured = measureEntry(child);
        if (!measured) continue;
        if (keepFiles.has(child)) {
          keptBytes += measured.size;
          continue;
        }
        if (measured.mtimeMs <= cutoff) {
          fs.rmSync(child, { force: true, recursive: true });
          continue;
        }
        evictable.push({
          mtimeMs: measured.mtimeMs,
          path: child,
          size: measured.size,
        });
      }
      continue;
    }

    const measured = measureEntry(entry);
    if (!measured) continue;
    if (measured.mtimeMs <= cutoff) {
      fs.rmSync(entry, { force: true, recursive: true });
      continue;
    }
    otherSalts.push({
      mtimeMs: measured.mtimeMs,
      path: entry,
      size: measured.size,
    });
  }

  otherSalts.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const salt of otherSalts.slice(Math.max(0, MAX_SALT_DIRS - 1))) {
    fs.rmSync(salt.path, { force: true, recursive: true });
  }
  evictable.push(...otherSalts.slice(0, Math.max(0, MAX_SALT_DIRS - 1)));

  let totalBytes =
    keptBytes + evictable.reduce((sum, item) => sum + item.size, 0);
  if (totalBytes <= MAX_STORE_BYTES) return;

  evictable.sort(
    (a, b) =>
      a.mtimeMs - b.mtimeMs || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  );
  for (const item of evictable) {
    if (totalBytes <= MAX_STORE_BYTES) break;
    fs.rmSync(item.path, { force: true, recursive: true });
    totalBytes -= item.size;
  }
};

const isStringArray = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isSpecifierEntry = (value) =>
  Array.isArray(value) &&
  value.length === 3 &&
  isStringArray(value[0]) &&
  isStringArray(value[1]) &&
  isStringArray(value[2]);

// A missing or corrupt store file reads as empty, so the scan works it out again.
const readRecord = (file) => {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : {};
  } catch {
    return {};
  }
};

// TypeScript's system host reads a file this way.
const decodeText = (bytes) => {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(0, bytes.length & ~1));
    swapped.swap16();
    return swapped.toString('utf16le', 2);
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.toString('utf16le', 2);
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return bytes.toString('utf-8', 3);
  }
  return bytes.toString('utf-8');
};

const packageIdentity = (require, name) => {
  const entry = fs.realpathSync(require.resolve(name));
  let dir = path.dirname(entry);
  while (true) {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest)) {
      return [
        toPosixPath(path.relative(dir, entry)),
        fs.readFileSync(manifest, 'utf-8'),
      ];
    }
    const parent = path.dirname(dir);
    if (parent === dir) return [sha1(fs.readFileSync(entry))];
    dir = parent;
  }
};

const computeStoreSalt = (graphModuleUrl, repoRoot, aliases) => {
  const require = createRequire(graphModuleUrl);
  return sha1(
    JSON.stringify([
      fs.readFileSync(fileURLToPath(graphModuleUrl), 'utf-8'),
      fs.readFileSync(fileURLToPath(import.meta.url), 'utf-8'),
      packageIdentity(require, '@babel/parser'),
      packageIdentity(require, '@typescript/typescript6'),
      [...aliases]
        .map(([specifier, sourceEntry]) => [
          specifier,
          toPosixPath(path.relative(repoRoot, sourceEntry)),
        ])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ])
  );
};

const readResolutionsMap = (record) => {
  const storedQuestions = Array.isArray(record.questions)
    ? record.questions
    : [];
  const storedResolutions = new Map(
    Array.isArray(record.resolutions)
      ? record.resolutions
          .filter(
            (entry) =>
              Array.isArray(entry) &&
              typeof entry[0] === 'string' &&
              (entry[1] === null || typeof entry[1] === 'string')
          )
          .map(([key, result, ...indexes]) => [key, { indexes, result }])
      : []
  );
  return { storedQuestions, storedResolutions };
};

const serializeResolutions = (entries) => {
  const indexOf = new Map();
  const questionsList = [];
  const written = [];
  for (const [key, { questions: entryQuestions, result }] of entries) {
    written.push([
      key,
      result,
      ...entryQuestions.map((tuple) => {
        const token = JSON.stringify(tuple);
        if (!indexOf.has(token)) {
          indexOf.set(token, questionsList.length);
          questionsList.push(tuple);
        }
        return indexOf.get(token);
      }),
    ]);
  }
  return { questions: questionsList, resolutions: written };
};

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
    computeStoreSalt(graphModuleUrl, repoRoot, preloadAliases())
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
  const toRelative = (filePath) => {
    const normalized = path.resolve(filePath);
    for (const base of rootBases) {
      if (normalized === base) return '';
      const prefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
      if (normalized.startsWith(prefix)) {
        return toPosixPath(normalized.slice(prefix.length));
      }
    }
    return null;
  };
  const fromRelative = (rel) =>
    rel === '' ? realRoot : path.join(realRoot, ...rel.split('/'));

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
  const parsedEntries = new Map();
  const entryOf = (filename) => {
    const cached = parsedEntries.get(filename);
    if (cached) return cached;
    if (!parsesAsModule(filename)) return [[], [], []];
    const stat = fs.statSync(filename, { bigint: true });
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

  const texts = new Map();
  const realDirectories = new Map();
  // fs.realpathSync, sharing each directory's real path across files.
  const realpath = (file) => {
    const parent = path.dirname(file);
    if (parent === file || fs.lstatSync(file).isSymbolicLink()) {
      return fs.realpathSync(file);
    }
    if (!realDirectories.has(parent)) {
      realDirectories.set(parent, realpath(parent));
    }
    return path.join(realDirectories.get(parent), path.basename(file));
  };
  // Each file system question resolution asks, answered as TypeScript's
  // system host or this module's own read answers it.
  const questions = {
    directory: (file) => statOf(file)?.isDirectory() ?? false,
    exists: (file) => fs.existsSync(file),
    file: (file) => statOf(file)?.isFile() ?? false,
    isFile,
    nativeRealpath,
    read: (file) => {
      let bytes;
      try {
        bytes = fs.readFileSync(file);
      } catch {
        return null;
      }
      texts.set(file, decodeText(bytes));
      return sha1(bytes);
    },
    realpath,
  };
  const answers = new Map();
  let asked;
  const ask = (key, kind, file) => {
    asked?.add(key);
    if (!answers.has(key)) answers.set(key, questions[kind](file));
    return answers.get(key);
  };
  const askNew = (kind, file) => ask(JSON.stringify([kind, file]), kind, file);

  let host;
  const recordingHost = () => {
    const { sys } = loadTypeScript();
    host ??= {
      directoryExists: (file) => askNew('directory', file),
      fileExists: (file) => askNew('file', file),
      getCurrentDirectory: () => root,
      readFile: (file) =>
        askNew('read', file) === null ? undefined : texts.get(file),
      realpath: (file) => askNew('nativeRealpath', file),
      useCaseSensitiveFileNames: sys.useCaseSensitiveFileNames,
    };
    return host;
  };
  // A directory's options come from questions that its first resolution asks,
  // so every later resolution from it asks them again.
  const configs = new Map();
  const io = {
    exists: (file) => askNew('exists', file),
    get host() {
      return recordingHost();
    },
    isFile: (file) => askNew('isFile', file),
    options: (fromDirectory) => {
      if (!configs.has(fromDirectory)) {
        const outer = asked;
        asked = new Set();
        const ts = loadTypeScript();
        const configPath = ts.findConfigFile(
          fromDirectory,
          recordingHost().fileExists
        );
        const options = readCompilerOptions(ts, configPath, recordingHost());
        configs.set(fromDirectory, { asked, options });
        asked = outer;
      }
      const config = configs.get(fromDirectory);
      for (const key of config.asked) asked.add(key);
      return config.options;
    },
    realpath: (file) => askNew('realpath', file),
  };

  const {
    storedQuestions: storedSharedQuestions,
    storedResolutions: storedSharedResolutions,
  } = readResolutionsMap(sharedRecord);
  const sharedHolding = [];
  const sharedHolds = (index) => {
    if (!Number.isInteger(index)) return false;
    if (sharedHolding[index] === undefined) {
      sharedHolding[index] = false;
      const question = storedSharedQuestions[index];
      if (
        Array.isArray(question) &&
        question.length === 3 &&
        Object.hasOwn(questions, question[0]) &&
        typeof question[1] === 'string'
      ) {
        const [kind, relFile, expected] = question;
        const absFile = fromRelative(relFile);
        const key = JSON.stringify([kind, absFile]);
        try {
          const actual = ask(key, kind, absFile);
          if (PATH_ANSWER_KINDS.has(kind)) {
            if (typeof actual === 'string' && toRelative(actual) === expected) {
              sharedHolding[index] = true;
            }
          } else if (actual === expected) {
            sharedHolding[index] = true;
          }
        } catch {
          // A question that now throws has a different answer.
        }
      }
    }
    return sharedHolding[index];
  };

  const {
    storedQuestions: storedLocalQuestions,
    storedResolutions: storedLocalResolutions,
  } = readResolutionsMap(checkout);
  // Each stored local question's key while its answer still holds, else null.
  const localHolding = [];
  const localHolds = (index) => {
    if (!Number.isInteger(index)) return null;
    if (localHolding[index] === undefined) {
      localHolding[index] = null;
      const question = storedLocalQuestions[index];
      if (Array.isArray(question) && Object.hasOwn(questions, question[0])) {
        const [kind, file, answer] = question;
        const key = JSON.stringify([kind, file]);
        try {
          if (typeof file === 'string' && ask(key, kind, file) === answer) {
            localHolding[index] = key;
          }
        } catch {
          // A question that now throws has a different answer.
        }
      }
    }
    return localHolding[index];
  };

  const toSharedQuestions = (questionKeys) => {
    const tuples = [];
    for (const questionKey of questionKeys) {
      const [kind, file] = JSON.parse(questionKey);
      const relFile = toRelative(file);
      if (relFile === null) return null;
      const answer = answers.get(questionKey);
      if (PATH_ANSWER_KINDS.has(kind)) {
        if (typeof answer !== 'string') return null;
        const relAnswer = toRelative(answer);
        if (relAnswer === null) return null;
        tuples.push([kind, relFile, relAnswer]);
      } else {
        tuples.push([kind, relFile, answer]);
      }
    }
    return tuples;
  };

  const resolvedCache = new Map();
  const sharedResolutions = new Map();
  const localResolutions = new Map();
  let sharedResolved = false;
  let localResolved = false;

  const resolve = (fromFile, specifier) => {
    const fromDir = path.dirname(fromFile);
    const absKey = `${fromDir}\0${specifier}`;
    if (resolvedCache.has(absKey)) return resolvedCache.get(absKey);

    const relDir = toRelative(fromDir);
    const relKey = relDir === null ? null : `${relDir}\0${specifier}`;
    if (relKey !== null) {
      const kept = storedSharedResolutions.get(relKey);
      // Every resolution asks at least for its file's real path.
      if (kept?.indexes.length > 0 && kept.indexes.every(sharedHolds)) {
        const result = kept.result === null ? null : fromRelative(kept.result);
        sharedResolutions.set(relKey, {
          questions: kept.indexes.map((index) => storedSharedQuestions[index]),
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

    asked = new Set();
    const result = resolveWith(io, fromFile, specifier);
    const askedKeys = [...asked];
    asked = undefined;

    const relResult = result === null ? null : toRelative(result);
    const relQuestions =
      relKey !== null &&
      (result === null || relResult !== null) &&
      askedKeys.length > 0
        ? toSharedQuestions(askedKeys)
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
            entryQuestions.every(
              (question) =>
                Array.isArray(question) &&
                question.length === 3 &&
                Object.hasOwn(questions, question[0]) &&
                typeof question[1] === 'string'
            )
          ) {
            merged.push([key, { questions: entryQuestions, result }]);
          }
        }
        for (const entry of sharedResolutions) merged.push(entry);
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
              questions: questionKeys.map((question) => [
                ...JSON.parse(question),
                answers.get(question),
              ]),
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
