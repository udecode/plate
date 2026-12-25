import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STORE_DAYS = 1;
const MAX_STORE_BYTES = 128 * 1024 * 1024;
const MAX_SALT_DIRS = 3;
export const MAX_STORED_SPECIFIERS = 20_000;
export const MAX_STORED_RESOLUTIONS = 30_000;
export const PATH_ANSWER_KINDS = new Set(['nativeRealpath', 'realpath']);

// The specifier store keeps at least this many entries per file a scan reads,
// so other checkouts' files stay without the store growing for ever.
export const STORED_SPECIFIERS_PER_FILE = 3;

// A stamp taken this soon after a file changed can miss a second change made
// within the same timestamp tick, so such a file is read again next time.
export const SETTLE_NS = 2_000_000_000n;

const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export const sha1 = (data) => createHash('sha1').update(data).digest('hex');

export const toPosixPath = (file) => file.split(path.sep).join('/');

export const writeAtomically = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
};

export const statOf = (file) => {
  try {
    return fs.statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
};

export const nativeRealpath = (file) => {
  try {
    return process.platform === 'win32' && file.length >= 260
      ? fs.realpathSync(file)
      : fs.realpathSync.native(file);
  } catch {
    return file;
  }
};

export const stampOf = (stat) =>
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

export const sweepStore = (directory, currentStore, keepFiles) => {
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

export const isSpecifierEntry = (value) =>
  Array.isArray(value) &&
  value.length === 3 &&
  isStringArray(value[0]) &&
  isStringArray(value[1]) &&
  isStringArray(value[2]);

// A missing or corrupt store file reads as empty, so the scan works it out again.
export const readRecord = (file) => {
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
export const decodeText = (bytes) => {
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

const readSaltSources = (graphModuleUrl, storeModuleUrl) => {
  const helperDir = path.dirname(fileURLToPath(import.meta.url));
  const helperFiles = fs
    .readdirSync(helperDir)
    .filter((name) => name.endsWith('.mjs'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => path.join(helperDir, name));
  const files = [
    ...new Set([
      fileURLToPath(graphModuleUrl),
      fileURLToPath(storeModuleUrl),
      ...helperFiles,
    ]),
  ];
  return files.map((file) => fs.readFileSync(file, 'utf-8'));
};

export const computeStoreSalt = (
  graphModuleUrl,
  storeModuleUrl,
  repoRoot,
  aliases
) => {
  const require = createRequire(graphModuleUrl);
  return sha1(
    JSON.stringify([
      ...readSaltSources(graphModuleUrl, storeModuleUrl),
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

export const readResolutionsMap = (record) => {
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

export const serializeResolutions = (entries) => {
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
