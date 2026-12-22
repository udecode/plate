// Runs the Node scripts of each pnpm check step that shares its passes, and
// fails when one reads a file its affected rule does not reach or a file git
// ignores, either of which lets a recorded pass cover a change it never saw.
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as checkModule from './check.mjs';
import {
  changedSince,
  hasPrivateHalf,
  isSplit,
  pairedCommit,
  showAt,
  trackedFiles,
  untrackedFiles,
} from './private-files.mjs';

const { planAffected, planStepAffected, steps } = checkModule;

const root = fileURLToPath(new URL('../..', import.meta.url));
const preload = fileURLToPath(
  new URL('step-reads-preload.mjs', import.meta.url)
);

const readJson = (file) => JSON.parse(readFileSync(file, 'utf-8'));
let packageDirs;
const packageDir = (name) => {
  packageDirs ??= new Map(
    ['apps', 'packages'].flatMap((parent) =>
      readdirSync(path.join(root, parent)).flatMap((entry) => {
        const file = path.join(root, parent, entry, 'package.json');
        return existsSync(file)
          ? [[readJson(file).name, `${parent}/${entry}`]]
          : [];
      })
    )
  );
  return packageDirs.get(name);
};
const scriptsIn = (dir) =>
  readJson(path.join(root, dir, 'package.json')).scripts ?? {};

const splitAnd = (command) => {
  const parts = [];
  let quote = null;
  let start = 0;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '&' && command[i + 1] === '&') {
      parts.push(command.slice(start, i));
      i += 1;
      start = i + 1;
    }
  }
  parts.push(command.slice(start));
  return parts;
};

/** The commands a step's run line ends in, with pnpm scripts expanded. */
const leaves = (command, dir = '.') =>
  splitAnd(command).flatMap((part) => {
    const pnpm =
      /^pnpm (?:--filter (?<filter>\S+) )?(?:(?<exec>exec) )?(?:run )?(?<name>[\w:.-]+)(?<rest>.*)$/u.exec(
        part.trim()
      );
    if (!pnpm) return [{ command: part.trim(), dir }];
    const { exec, filter, name, rest } = pnpm.groups;
    const at = filter ? packageDir(filter) : dir;
    const script = !exec && scriptsIn(at)[name];
    return script
      ? leaves(`${script}${rest}`, at)
      : [{ command: `${name}${rest}`, dir: at }];
  });

// tsc runs on Node, but what it reads is what its tsconfig includes, so it
// stays with the compilers this check does not trace.
const toolOf = (command) => {
  if (/typescript\/bin\/tsc\b/u.test(command)) return 'tsc';
  return /^(?:node|tsx)\s/u.test(command) ? null : command.split(/\s/u)[0];
};
const toolOfScript = (script) => {
  const inModules = /node_modules\/((?:@[^/]+\/)?[^/]+)/u.exec(script);
  return inModules
    ? inModules[1]
    : path.basename(script).replace(/\.[cm]?js$/u, '');
};

const runTraced = ({ command, dir }) =>
  new Promise((resolveRun) => {
    const log = mkdtempSync(path.join(tmpdir(), 'step-reads-'));
    const cwd = path.join(root, dir);
    const started = Date.now();
    // Trace each step standalone without check.mjs's upfront prebuild shortcut
    // so ensure-platejs-dist.mjs exercises its normal dist staleness probes.
    const { PLATE_DIST_PREBUILT: _prebuiltDist, ...tracedEnv } = process.env;
    const child = spawn('bash', ['-o', 'pipefail', '-c', command], {
      cwd,
      env: {
        ...tracedEnv,
        NODE_OPTIONS: [tracedEnv.NODE_OPTIONS, `--import=${preload}`]
          .filter(Boolean)
          .join(' '),
        PATH: [
          path.join(cwd, 'node_modules/.bin'),
          path.join(root, 'node_modules/.bin'),
          tracedEnv.PATH,
        ].join(path.delimiter),
        STEP_READS_LOG: log,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const stderrChunks = [];
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    const finish = (status) => {
      let processes = [];
      try {
        processes = readdirSync(log)
          .filter((name) => name.endsWith('.json'))
          .map((name) => readJson(path.join(log, name)));
      } finally {
        rmSync(log, { force: true, recursive: true });
      }
      resolveRun({
        processes,
        seconds: (Date.now() - started) / 1000,
        status,
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
      });
    };
    child.once('error', (error) => {
      stderrChunks.push(Buffer.from(`${error.message}\n`));
      finish(1);
    });
    child.once('exit', (code) => finish(code ?? 1));
  });

// A path through a tracked symlink, such as .claude/skills/<name>/SKILL.md,
// reads the file the link points at, which is what a record hashes.
const realRoot = realpathSync(root);
const realPath = (file) => {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
};

const tracked = new Set(trackedFiles(root, { untracked: true }));
const trackedDirs = new Set(
  [...tracked].flatMap((file) => {
    const dirs = [];
    for (let at = path.dirname(file); at !== '.'; at = path.dirname(at)) {
      dirs.push(at);
    }
    return dirs;
  })
);
// The .env files that check-cache.mjs hashes into every record.
const isRecordedEnv = (file) =>
  path.basename(file).startsWith('.env') &&
  /^(?:\.|(?:apps|packages)\/[^/]+)$/u.test(path.dirname(file));

/**
 * What a record knows of a path: `tracked` when a half tracks it, `ignored`
 * when it exists but no record hashes it, `missing` when it does not exist,
 * and null when it is a dependency, git's own data or a folder of tracked
 * files.
 */
const kindOf = (file) => {
  if (
    file === '' ||
    file.startsWith('..') ||
    path.isAbsolute(file) ||
    file.split('/').includes('node_modules') ||
    /^\.git(?:-private)?(?:\/|$)/u.test(file) ||
    trackedDirs.has(file)
  ) {
    return null;
  }
  if (tracked.has(file)) return 'tracked';
  if (!statSync(path.join(root, file), { throwIfNoEntry: false })) {
    return 'missing';
  }
  return isRecordedEnv(file) ? null : 'ignored';
};

const reachedBy = new Map();
const reachedByStep = new Map();
/**
 * Whether a change to `file` selects `step`. A probe depends only on
 * whether the path exists, so it asks about the file being added or removed,
 * which is how the planner sees a path whose target changed.
 */
const reaches = (step, file, how = 'reads') => {
  if (planStepAffected) {
    const stepKey = `${step.name} ${how} ${file}`;
    if (!reachedByStep.has(stepKey)) {
      reachedByStep.set(
        stepKey,
        Boolean(planStepAffected(step, [file], how === 'probes' ? [file] : []))
      );
    }
    return reachedByStep.get(stepKey);
  }
  const key = `${how} ${file}`;
  if (!reachedBy.has(key)) {
    reachedBy.set(
      key,
      new Set(
        planAffected([file], how === 'probes' ? [file] : [])
          .filter(({ command }) => command)
          .map(({ step: planned }) => planned.name)
      )
    );
  }
  return reachedBy.get(key).has(step.name);
};
// A step whose rule even the root manifest does not reach, such as
// review-ledger, never runs under --affected; the daily full check runs it.
const hasRule = (step) => reaches(step, 'package.json');

/**
 * Each repository path the step's own Node scripts read or probe, with the
 * script that did; a path a script stats while it walks a folder it listed
 * counts as listed, since only the walk's names reach it.
 */
const traceStep = async (step) => {
  const commands = leaves(step.readsRun ?? step.run);
  const tools = new Set(commands.map(({ command }) => toolOf(command)));
  const touched = new Map();
  const git = new Set();
  const lines = [];
  let complete = true;
  for (const leaf of commands.filter(({ command }) => !toolOf(command))) {
    const run = await runTraced(leaf);
    lines.push(
      `[step-reads] ${step.name}: ${leaf.command} (${run.seconds.toFixed(1)} s, exit ${run.status})`
    );
    if (run.status !== 0) {
      complete = false;
      const tail = run.stderr
        .split('\n')
        .filter((line) => line.trim() && !line.startsWith('    at '))
        .slice(-4)
        .map((line) => `    ${line.slice(0, 200)}`);
      lines.push(`  it failed, so its trace stops there:\n${tail.join('\n')}`);
    }
    for (const traced of run.processes) {
      const script = traced.argv[0] ?? '';
      const by = path.relative(root, script);
      if (!by || by.startsWith('..') || by.includes('node_modules/')) {
        tools.add(toolOfScript(script));
        continue;
      }
      const listed = new Set(traced.listed);
      for (const [files, how] of [
        [traced.read, 'reads'],
        [traced.probed.filter((file) => !listed.has(file)), 'probes'],
      ]) {
        for (const file of files) {
          const relative = path.relative(realRoot, realPath(file));
          if (touched.get(relative)?.how !== 'reads') {
            touched.set(relative, { by, how });
          }
        }
      }
      for (const spawned of traced.spawns) {
        const [command, ...args] = spawned.split(' ');
        if (path.basename(command) === 'git') {
          git.add(args.find((arg) => /^[a-z][\w-]*$/u.test(arg)));
        }
      }
    }
  }
  tools.delete(null);
  return { complete, git, lines, tools, touched };
};

const under = (prefix, file) =>
  file === prefix.replace(/\/$/u, '') || file.startsWith(prefix);
const matchesIgnoredRead = (entry, file) =>
  entry instanceof RegExp ? entry.test(file) : under(entry, file);

const HEAVY_STEP_PRIORITY = new Map([
  ['lint-type-aware', 110],
  ['private-template-consumers', 108],
  ['consumer-bundle-budget', 105],
  ['selection-writes', 100],
  ['core-audits', 90],
  ['lint-baseline', 85],
  ['www', 80],
  ['entrypoint-graph', 75],
  ['typecheck', 70],
  ['package-tests', 65],
  ['www-registry', 62],
  ['paired-entrypoints', 60],
  ['knip', 58],
  ['public-types', 55],
  ['hook-generics', 50],
  ['value-records', 50],
  ['plite-docs', 45],
]);

const evaluateStep = async (step) => {
  const declared = step.ignoredReads ?? [];
  const existedBefore = new Set(
    declared.filter(
      (entry) => typeof entry === 'string' && existsSync(path.join(root, entry))
    )
  );
  const coveredBySteps = (step.readsCoveredBy ?? []).map((name) => {
    const owner = steps.find((candidate) => candidate.name === name);
    if (!owner) {
      throw new Error(
        `${step.name}: readsCoveredBy names unknown step "${name}"`
      );
    }
    if (owner.optIn || (step.land && !owner.land) || !hasRule(owner)) {
      throw new Error(
        `${step.name}: readsCoveredBy step "${name}" must be a non-optIn step with an affected rule in the same or broader tier`
      );
    }
    return owner;
  });
  const { complete, git, lines, tools, touched } = await traceStep(step);
  const used = new Set();
  const probed = [];
  const gaps = [];
  const counts = { ignored: 0, missing: 0, tracked: 0 };
  const checkTracked = hasRule(step);
  for (const [file, { by, how }] of touched) {
    const kind = kindOf(file);
    if (kind) counts[kind] += 1;
    if (
      kind === 'tracked' &&
      checkTracked &&
      !reaches(step, file, how) &&
      !coveredBySteps.some((owner) => reaches(owner, file, how))
    ) {
      if (how === 'reads') {
        gaps.push(
          `${step.name}: its rule misses ${file}, which ${by} reads; add ${file} (or its directory) to the step's affected rule in tooling/scripts/check.mjs`
        );
      } else {
        probed.push(file);
      }
    } else if (kind === 'ignored') {
      const entry = declared.find((candidate) =>
        matchesIgnoredRead(candidate, file)
      );
      if (entry) {
        used.add(entry);
      } else {
        gaps.push(
          `${step.name}: ${by} ${how} ${file}, which git ignores, so no record covers it; list it in the step's ignoredReads with why it cannot make a pass stale, or drop the step's key`
        );
      }
    }
  }
  // A folder no build has written yet holds nothing to read, so listing it
  // is stale only when it already existed before the step ran.
  if (complete) {
    for (const entry of declared.filter(
      (candidate) =>
        !used.has(candidate) &&
        (candidate instanceof RegExp || existedBefore.has(candidate))
    )) {
      gaps.push(
        `${step.name}: ignoredReads lists ${entry}, which it no longer reads; remove ${entry} from ignoredReads in tooling/scripts/check.mjs`
      );
    }
  }
  if (step.filesOnly && git.size > 0) {
    gaps.push(
      `${step.name}: runs git ${[...git].join(', ')}, which can read HEAD or the index, but is filesOnly, so a commit that changes no file keeps its pass; drop filesOnly from the step in tooling/scripts/check.mjs`
    );
  }
  const probe =
    probed.length > 0
      ? `${step.name}: its rule misses ${probed.length} paths its scripts only probe, such as ${probed.slice(0, 3).join(', ')}`
      : null;
  lines.push(
    `[step-reads] ${step.name}: ${counts.tracked} tracked, ${counts.ignored} ignored and ${counts.missing} missing paths${tools.size > 0 ? `; not traced: ${[...tools].join(', ')}` : ''}${git.size > 0 ? `; git ${[...git].join(', ')}${step.filesOnly ? ' (filesOnly)' : ''}` : ''}`
  );
  for (const line of lines) console.info(line);
  return { gaps, probe };
};

const FULL_TRACE_TRIGGERS = [
  'bunfig.toml',
  'config/',
  'package.json',
  'pnpm-workspace.yaml',
  'tooling/config/',
  'tooling/scripts/check-step-reads.mjs',
  'tooling/scripts/step-reads-preload.mjs',
  'tsconfig.json',
  'turbo.json',
];

const matchesTrigger = (file) =>
  FULL_TRACE_TRIGGERS.some((trigger) =>
    trigger.endsWith('/') ? file.startsWith(trigger) : file === trigger
  );

const parseStepsArray = (source) => {
  const marker = 'export const steps = [';
  const start = source.indexOf(marker);
  if (start === -1) return null;
  const openBracket = start + marker.length - 1;
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  let itemStart = openBracket + 1;
  const items = [];
  for (let i = openBracket; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') {
      depth += 1;
    } else if (ch === ']' || ch === '}' || ch === ')') {
      depth -= 1;
      if (depth === 0) {
        const tail = source.slice(itemStart, i).trim();
        if (tail) items.push(tail);
        return {
          after: source.slice(i + 1),
          before: source.slice(0, openBracket),
          items,
        };
      }
    } else if (ch === ',' && depth === 1) {
      const entry = source.slice(itemStart, i).trim();
      if (entry) items.push(entry);
      itemStart = i + 1;
    }
  }
  return null;
};

const stepNameOfChunk = (chunk) => {
  const match =
    /^\{\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*name:\s*['"]([^'"]+)['"]/u.exec(
      chunk
    );
  return match?.[1] ?? null;
};

const changedStepsInCheckMjs = (oldSource, newSource) => {
  const prev = parseStepsArray(oldSource);
  const curr = parseStepsArray(newSource);
  if (!prev || !curr) return null;
  if (prev.before !== curr.before || prev.after !== curr.after) return null;
  const splitChunks = (items) => {
    const named = new Map();
    const unnamed = [];
    for (const item of items) {
      const name = stepNameOfChunk(item);
      if (name) named.set(name, item);
      else unnamed.push(item);
    }
    return { named, unnamed };
  };
  const oldChunks = splitChunks(prev.items);
  const newChunks = splitChunks(curr.items);
  if (
    oldChunks.unnamed.length !== newChunks.unnamed.length ||
    oldChunks.unnamed.some((chunk, index) => chunk !== newChunks.unnamed[index])
  ) {
    return null;
  }
  const changed = new Set();
  for (const [name, chunk] of newChunks.named) {
    if (oldChunks.named.get(name) !== chunk) changed.add(name);
  }
  return changed;
};

const selectIncrementalSteps = (allKeyed, baseRef) => {
  if (isSplit(root) && !pairedCommit(root, baseRef)) {
    console.info(
      `[step-reads] cannot pair --base ${baseRef} with private half; tracing all ${allKeyed.length} keyed steps`
    );
    return allKeyed;
  }
  const diffFiles = changedSince(root, baseRef);
  if (diffFiles === null) {
    console.info(
      `[step-reads] cannot resolve --base ${baseRef}; tracing all ${allKeyed.length} keyed steps`
    );
    return allKeyed;
  }
  const changed = [...new Set([...diffFiles, ...untrackedFiles(root)])];
  if (changed.length === 0) {
    console.info(
      `[step-reads] no files changed since ${baseRef}; tracing 0 of ${allKeyed.length} keyed steps`
    );
    return [];
  }
  if (changed.some(matchesTrigger)) {
    console.info(
      `[step-reads] global or tracer files changed since ${baseRef}; tracing all ${allKeyed.length} keyed steps`
    );
    return allKeyed;
  }
  const isStepRegistryFile = (file) =>
    file === 'tooling/scripts/check.mjs' ||
    /^tooling\/scripts\/check\/steps-(?!formal\.mjs$).+\.mjs$/u.test(file);
  const changedStepNames = new Set();
  for (const stepFile of changed.filter(isStepRegistryFile)) {
    const oldCheck = showAt(root, baseRef, stepFile);
    if (oldCheck.status !== 0) {
      console.info(
        `[step-reads] ${stepFile} changed since ${baseRef}; tracing all ${allKeyed.length} keyed steps`
      );
      return allKeyed;
    }
    const newCheck = readFileSync(path.join(root, stepFile), 'utf-8');
    const diffed = changedStepsInCheckMjs(oldCheck.stdout, newCheck);
    if (diffed === null) {
      console.info(
        `[step-reads] shared logic in ${stepFile} changed since ${baseRef}; tracing all ${allKeyed.length} keyed steps`
      );
      return allKeyed;
    }
    for (const name of diffed) changedStepNames.add(name);
  }
  const otherChanged = changed.filter((file) => !isStepRegistryFile(file));
  const changedBasenames = new Set(
    otherChanged.map((file) => path.basename(file))
  );
  const picked = allKeyed.filter((step) => {
    if (
      changedStepNames.has(step.name) ||
      (step.readsCoveredBy ?? []).some((owner) => changedStepNames.has(owner))
    ) {
      return true;
    }
    if (otherChanged.length === 0) return false;
    if (planStepAffected) {
      if (planStepAffected(step, otherChanged, otherChanged)) return true;
    } else if (
      planAffected(otherChanged, otherChanged).some(
        ({ command, step: planned }) => command && planned.name === step.name
      )
    ) {
      return true;
    }
    if (step.readsRun) {
      return leaves(step.readsRun).some(({ command }) =>
        command
          .split(/[\s"'`;&|()]+/u)
          .some((token) => changedBasenames.has(path.basename(token)))
      );
    }
    return false;
  });
  console.info(
    `[step-reads] incremental since ${baseRef}: tracing ${picked.length} of ${allKeyed.length} keyed steps${picked.length > 0 ? ` (${picked.map((step) => step.name).join(', ')})` : ''}`
  );
  return picked;
};

const parseArgs = (argv) => {
  const names = [];
  let base = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--base') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        return { error: '[step-reads] --base needs a git ref.' };
      }
      base = value;
      i += 1;
      continue;
    }
    names.push(argv[i]);
  }
  if (base && names.length > 0) {
    return {
      error: '[step-reads] pass either step names or --base <ref>, not both.',
    };
  }
  return { base, names };
};

const main = async () => {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    return 1;
  }
  const { names } = parsed;
  const baseRef =
    parsed.base ??
    (names.length === 0 ? process.env.STEP_READS_BASE || null : null);
  const unknown = names.filter(
    (name) => !steps.some((step) => step.name === name)
  );
  if (unknown.length > 0) {
    console.error(`[step-reads] unknown step: ${unknown.join(', ')}`);
    return 1;
  }
  const privateHalf = hasPrivateHalf(root);
  const allKeyed = steps.filter(
    (entry) =>
      entry.key &&
      !entry.optIn &&
      (names.length === 0 || names.includes(entry.name)) &&
      (privateHalf || !entry.private)
  );
  const selected =
    baseRef && names.length === 0
      ? selectIncrementalSteps(allKeyed, baseRef)
      : allKeyed;
  const parsedCores = Number(process.env.CHECK_CORES);
  const budget =
    Number.isInteger(parsedCores) && parsedCores > 0
      ? parsedCores
      : Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2) || 1));

  const needsCliDist = selected.some((step) =>
    step.reads?.includes('packages/cli/dist')
  );
  const needsPlateDist =
    needsCliDist ||
    selected.some((step) => step.reads?.includes('packages/platejs/dist'));
  const ensureDistScript = path.join(
    root,
    'tooling/scripts/ensure-platejs-dist.mjs'
  );
  if (needsPlateDist && existsSync(ensureDistScript)) {
    const prebuildArgs = needsCliDist
      ? [ensureDistScript, '--cli']
      : [ensureDistScript];
    const prebuild = spawnSync(process.execPath, prebuildArgs, {
      cwd: root,
      env: { ...process.env, TURBO_DAEMON: 'false' },
      stdio: 'inherit',
    });
    if (prebuild.error) throw prebuild.error;
    if ((prebuild.status ?? 1) !== 0) {
      console.error(
        `[step-reads] upfront dist build failed (exit ${prebuild.status ?? 1}).`
      );
      return prebuild.status ?? 1;
    }
  }

  const results = new Array(selected.length);
  const pending = selected
    .map((step, index) => ({
      hasTraceable: leaves(step.readsRun ?? step.run).some(
        ({ command }) => !toolOf(command)
      ),
      index,
      step,
    }))
    .toSorted(
      (a, b) =>
        Number(b.hasTraceable) - Number(a.hasTraceable) ||
        (HEAVY_STEP_PRIORITY.get(b.step.name) ?? 0) -
          (HEAVY_STEP_PRIORITY.get(a.step.name) ?? 0) ||
        (b.step.cores ?? 1) - (a.step.cores ?? 1) ||
        a.index - b.index
    );

  const held = new Set();
  const readCounts = new Map();
  const active = new Set();
  let free = budget;

  const launch = () => {
    const writeWaiting = new Set();
    for (const item of pending) {
      const holds = item.step.holds ?? [];
      if (holds.length === 0) continue;
      if (holds.some((name) => held.has(name))) continue;
      if (holds.some((name) => (readCounts.get(name) ?? 0) > 0)) {
        for (const name of holds) writeWaiting.add(name);
      }
    }
    for (const item of [...pending]) {
      const holds = item.step.holds ?? [];
      const reads = (item.step.reads ?? []).filter(
        (name) => !holds.includes(name)
      );
      const cost = item.hasTraceable ? 1 : 0;
      if (
        cost > free ||
        holds.some(
          (name) => held.has(name) || (readCounts.get(name) ?? 0) > 0
        ) ||
        reads.some((name) => held.has(name) || writeWaiting.has(name))
      ) {
        continue;
      }
      pending.splice(pending.indexOf(item), 1);
      free -= cost;
      for (const name of holds) held.add(name);
      for (const name of reads) {
        readCounts.set(name, (readCounts.get(name) ?? 0) + 1);
      }
      const promise = evaluateStep(item.step).then((result) => {
        results[item.index] = result;
        free += cost;
        for (const name of holds) held.delete(name);
        for (const name of reads) {
          const next = (readCounts.get(name) ?? 1) - 1;
          if (next <= 0) readCounts.delete(name);
          else readCounts.set(name, next);
        }
        active.delete(promise);
      });
      active.add(promise);
    }
  };

  launch();
  while (active.size > 0) {
    await Promise.race(active);
    launch();
  }

  const probes = [];
  const gaps = [];
  for (const result of results) {
    if (result.probe) probes.push(result.probe);
    gaps.push(...result.gaps);
  }
  for (const probe of probes) console.info(`[step-reads] note: ${probe}`);
  for (const gap of gaps) console.error(`[step-reads] ${gap}`);
  return gaps.length > 0 ? 1 : 0;
};

process.exit(await main());
