import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const TEST_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const isRootTestStep = (step) =>
  step === 'test' ||
  (typeof step === 'string' && step.startsWith('test-slow-'));
// turbo starts each line of a package task with its id, such as
// `plitejs:test:partition:core: `.
const TASK_PREFIX = /^((@?[\w.-]+(?:\/[\w.-]+)?):[\w-]+(?::[\w-]+)*): /u;

const failureKey = ({ file, test }) => `${file ?? '?'} › ${test}`;
export const failureFile = (key) => {
  const file = key.slice(0, key.indexOf(' › '));
  return file === '?' ? null : file;
};
export const stepOutput = (log, step) => {
  const lines = log.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`[check] ${step}: `));
  if (start === -1) return log;
  const end = lines.findIndex(
    (line, index) =>
      index > start &&
      [' ok in ', ' failed ', ' interrupted in '].some((state) =>
        line.startsWith(`[check] ${step}${state}`)
      )
  );
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
};

const STEP_ROOTS = {
  'browser-harness-typecheck': 'apps/browser-harness',
  'private-agent': 'private-apps/agent',
  'private-api': 'api',
  'private-paper': 'private-apps/paper',
  'private-pro-workbench': 'private-apps/pro-workbench',
  'private-space': 'private-apps/space',
  www: 'apps/www',
};

const resolver = (root, step) => {
  const folders = [
    ...['apps', 'packages', 'private-apps'].flatMap((parent) =>
      existsSync(join(root, parent))
        ? readdirSync(join(root, parent)).map((name) => `${parent}/${name}`)
        : []
    ),
    ...(existsSync(join(root, 'api')) ? ['api'] : []),
  ];
  const named = new Map(
    folders.flatMap((folder) => {
      const manifest = join(root, folder, 'package.json');
      return existsSync(manifest)
        ? [[JSON.parse(readFileSync(manifest, 'utf-8')).name, folder]]
        : [];
    })
  );
  const stepRoot = step ? STEP_ROOTS[step] : undefined;
  return (file, task) => {
    const own = named.get(task);
    if (own && existsSync(join(root, own, file))) return `${own}/${file}`;
    if (stepRoot && existsSync(join(root, stepRoot, file))) {
      return `${stepRoot}/${file}`;
    }
    if (existsSync(join(root, file))) return file;
    const found = folders.filter((folder) =>
      existsSync(join(root, folder, file))
    );
    return found.length === 1 ? `${found[0]}/${file}` : null;
  };
};

export const failuresOf = (output, root, step) => {
  const resolve = resolver(root, step);
  const failures = new Map();
  const headers = new Map();
  const summaries = new Set();
  const rootTestOnly = isRootTestStep(step);
  let nodeFile;
  let nodeSectionFile = null;
  let pendingOxlint;
  let pendingBunLint;
  let inHashVouch = false;
  const add = (file, test, extra) => {
    const failure = extra
      ? { ...extra, file, test: test.trim() }
      : { file, test: test.trim() };
    failures.set(failureKey(failure), failure);
  };
  for (const raw of output.split('\n')) {
    const plain = stripVTControlCharacters(raw);
    const prefix = TASK_PREFIX.exec(plain);
    const task = prefix?.[1];
    const packageName = prefix?.[2];
    const line = prefix ? plain.slice(prefix[0].length) : plain;
    if (!rootTestOnly && inHashVouch) {
      const vouchBullet = /^ {2}- (.+)$/u.exec(line);
      if (vouchBullet) {
        const message = vouchBullet[1].trim();
        const firstSpace = message.indexOf(' ');
        const candidate = firstSpace > 0 ? message.slice(0, firstSpace) : null;
        const resolved = candidate ? resolve(candidate, packageName) : null;
        add(resolved, resolved ? message.slice(firstSpace + 1) : message, {
          hashVouch: true,
        });
        continue;
      }
      inHashVouch = false;
    }
    if (
      !rootTestOnly &&
      /^.+ passed, but its Turbo hash cannot vouch for the pass:$/u.test(line)
    ) {
      inHashVouch = true;
      continue;
    }
    const header = /^(\S+):$/u.exec(line);
    if (header && TEST_FILE.test(header[1])) {
      headers.set(task, resolve(header[1], packageName));
      continue;
    }
    if (line.startsWith('bun test v')) {
      summaries.delete(task);
      continue;
    }
    // Bun repeats each failure in a summary after the last file's header.
    if (/^\d+ tests? failed:$/u.test(line)) {
      summaries.add(task);
      continue;
    }
    const bun = /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/u.exec(line);
    if (bun) {
      if (!summaries.has(task)) add(headers.get(task) ?? null, bun[1]);
      continue;
    }
    const nodeBanner = /^\[test\] node (\S+)(?: \[\d+\/\d+\])?$/u.exec(line);
    if (nodeBanner) {
      nodeSectionFile = TEST_FILE.test(nodeBanner[1])
        ? resolve(nodeBanner[1], packageName)
        : null;
      nodeFile = undefined;
      continue;
    }
    if (line.startsWith('[test] ')) {
      nodeSectionFile = null;
      nodeFile = undefined;
      continue;
    }
    const at = /^test at (\S+?):\d+:\d+$/u.exec(line);
    if (at) {
      nodeFile = resolve(at[1], packageName) ?? nodeSectionFile;
      continue;
    }
    const node = /^✖ (.+?)(?: \([\d.]+m?s\))?$/u.exec(line);
    if (node && nodeFile !== undefined) {
      add(nodeFile, node[1]);
      nodeFile = undefined;
      continue;
    }
    const vitest =
      /^\s*FAIL\s+(\S+?\.(?:spec|test)\.[cm]?[jt]sx?) > (.+)$/u.exec(line);
    if (vitest) {
      add(resolve(vitest[1], packageName), vitest[2]);
      continue;
    }
    const playwright = /^\s*\d+\) \[[\w-]+\] › (\S+?):\d+:\d+ › (.+)$/u.exec(
      line
    );
    if (playwright) {
      add(resolve(playwright[1], packageName), playwright[2]);
      continue;
    }
    if (rootTestOnly) {
      const syntaxError = /^(SyntaxError: .+)$/u.exec(line);
      if (syntaxError) {
        add(null, syntaxError[1]);
      }
      continue;
    }
    const audit = /^- (\S+?):\d+:\d+: (.+)$/u.exec(line);
    if (audit) {
      add(resolve(audit[1], packageName) ?? audit[1], audit[2]);
      continue;
    }
    const locationAudit = /^(\S+?\.[cm]?[jt]sx?):\d+:\d+: (.+)$/u.exec(line);
    if (locationAudit) {
      add(
        resolve(locationAudit[1], packageName) ?? locationAudit[1],
        locationAudit[2]
      );
      continue;
    }
    const tsc = /^(\S+?)\(\d+,\d+\): error (TS\d+): (.+)$/u.exec(line);
    if (tsc) {
      add(resolve(tsc[1], packageName) ?? tsc[1], `${tsc[2]}: ${tsc[3]}`);
      continue;
    }
    const valueRecords =
      /^(\S+?):\d+: (this (?:spread|rest) drops the records.+)$/u.exec(line);
    if (valueRecords) {
      add(
        resolve(valueRecords[1], packageName) ?? valueRecords[1],
        valueRecords[2]
      );
      continue;
    }
    const baselineFinding =
      /^([a-z0-9-]+(?:\/[a-z0-9-]+)*) (\S+?\.[a-z0-9]+): ("(?:\\.|[^"\\])*")$/u.exec(
        line
      );
    if (baselineFinding) {
      add(
        resolve(baselineFinding[2], packageName) ?? baselineFinding[2],
        `${baselineFinding[1]}: ${baselineFinding[3]}`
      );
      continue;
    }
    const staleBaseline =
      /^(\S+-baseline(?:\.private)?\.json) (lists \d+ findings the tree no longer holds.*)$/u.exec(
        line
      );
    if (staleBaseline && !staleBaseline[2].includes('(pure shrinkage;')) {
      add(
        resolve(staleBaseline[1], packageName) ?? staleBaseline[1],
        staleBaseline[2]
      );
      continue;
    }
    const oxlintDiag = /^\s+[x×]\s+([a-z0-9-]+(?:\([^)]+\))?):\s+(.+)$/u.exec(
      line
    );
    if (oxlintDiag) {
      pendingOxlint = `${oxlintDiag[1]}: ${oxlintDiag[2]}`;
      continue;
    }
    if (pendingOxlint) {
      const oxlintLoc = /^\s*,-\[(\S+?):\d+:\d+\]$/u.exec(line);
      if (oxlintLoc) {
        add(resolve(oxlintLoc[1], packageName) ?? oxlintLoc[1], pendingOxlint);
        pendingOxlint = undefined;
        continue;
      }
      if (line.trim().length === 0) pendingOxlint = undefined;
    }
    const bunLintDiag = /^error:\s+(.+?)\s{2}([a-z0-9@/_-]+)$/u.exec(line);
    if (bunLintDiag) {
      pendingBunLint = `${bunLintDiag[2]}: ${bunLintDiag[1]}`;
      continue;
    }
    if (pendingBunLint) {
      const bunLintLoc = /^\s+at\s+(\S+?):\d+:\d+$/u.exec(line);
      if (bunLintLoc) {
        add(
          resolve(bunLintLoc[1], packageName) ?? bunLintLoc[1],
          pendingBunLint
        );
        pendingBunLint = undefined;
        continue;
      }
      if (line.trim().length === 0) pendingBunLint = undefined;
    }
    const checkError =
      /^Error: ((?:API reference manifest is stale|Drifted @plate-\S+(?: \S+)? files detected|Entrypoint Turbo config is stale|Generated registry output is stale|Public symbol .+ is owned by both .+|Registry generation .+ is stale).*)$/u.exec(
        line
      );
    if (checkError) {
      add(null, checkError[1]);
      continue;
    }
    const syncSeed = /^(seed \d+ [^:]+: .+)$/u.exec(line);
    if (syncSeed) {
      add(null, syncSeed[1]);
      continue;
    }
    const stepReadsExit =
      /^\[step-reads\] ([\w-]+): (.+? \([\d.]+ s, exit [1-9]\d*\))$/u.exec(
        line
      );
    if (stepReadsExit) {
      add(null, `${stepReadsExit[1]}: ${stepReadsExit[2]}`);
      continue;
    }
    const stepReadsLeak =
      /^\[step-reads\] ([\w-]+): (\S+?\.[cm]?[jt]sx?) (reads .+)$/u.exec(line);
    if (stepReadsLeak) {
      add(
        resolve(stepReadsLeak[2], packageName) ?? stepReadsLeak[2],
        `${stepReadsLeak[1]}: ${stepReadsLeak[3]}`
      );
      continue;
    }
    const stepReadsMissing =
      /^\[step-reads\] ([\w-]+): (its rule misses .+?)(?:, which (\S+?) reads)?(?:;.*)?$/u.exec(
        line
      );
    if (stepReadsMissing) {
      add(
        stepReadsMissing[3]
          ? (resolve(stepReadsMissing[3], packageName) ?? stepReadsMissing[3])
          : null,
        `${stepReadsMissing[1]}: ${stepReadsMissing[2]}`
      );
      continue;
    }
    const createOptions =
      /^(shadcn did not answer \d+ of \d+ \/create presets.+)$/u.exec(line);
    if (createOptions) {
      add(null, createOptions[1]);
      continue;
    }
    const wranglerError = /^✘ \[ERROR\] (.+)$/u.exec(line);
    if (wranglerError && wranglerError[1].trim().length > 0) {
      add(null, wranglerError[1]);
      continue;
    }
    const syntaxError = /^(SyntaxError: .+)$/u.exec(line);
    if (syntaxError) {
      add(null, syntaxError[1]);
      continue;
    }
    const smokeFailed = /(?:^|--message )(Smoke failed: .+)$/u.exec(line);
    if (smokeFailed) {
      add(null, smokeFailed[1]);
      continue;
    }
    const perfFailedCase = /^\[FAILED\] (.+?) \(/u.exec(line);
    if (perfFailedCase) {
      add(null, `perf: ${perfFailedCase[1]}`);
      continue;
    }
    const perfRegression = /^\s*-\s+([a-z0-9-]+:[^\s]+)\s+(.+)$/u.exec(line);
    if (perfRegression && step === 'cross-editor-perf-gate') {
      add(null, `${perfRegression[1]} ${perfRegression[2]}`);
    }
  }
  return failures;
};
