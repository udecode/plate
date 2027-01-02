import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf-8'));

const packageDirsByRoot = new Map();
const packageDir = (root, name) => {
  let packageDirs = packageDirsByRoot.get(root);
  if (!packageDirs) {
    packageDirs = new Map(
      ['apps', 'packages'].flatMap((parent) => {
        const parentDir = path.join(root, parent);
        if (!existsSync(parentDir)) return [];
        return readdirSync(parentDir).flatMap((entry) => {
          const file = path.join(parentDir, entry, 'package.json');
          return existsSync(file)
            ? [[readJson(file).name, `${parent}/${entry}`]]
            : [];
        });
      })
    );
    packageDirsByRoot.set(root, packageDirs);
  }
  return packageDirs.get(name);
};

const scriptsIn = (root, dir) =>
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
export const leaves = (root, command, dir = '.') =>
  splitAnd(command).flatMap((part) => {
    const pnpm =
      /^pnpm (?:--filter (?<filter>\S+) )?(?:(?<exec>exec) )?(?:run )?(?<name>[\w:.-]+)(?<rest>.*)$/u.exec(
        part.trim()
      );
    if (!pnpm) return [{ command: part.trim(), dir }];
    const { exec, filter, name, rest } = pnpm.groups;
    const at = filter ? packageDir(root, filter) : dir;
    const script = !exec && scriptsIn(root, at)[name];
    return script
      ? leaves(root, `${script}${rest}`, at)
      : [{ command: `${name}${rest}`, dir: at }];
  });

// tsc runs on Node, but what it reads is what its tsconfig includes, so it
// stays with the compilers this check does not trace.
export const toolOf = (command) => {
  if (/typescript\/bin\/tsc\b/u.test(command)) return 'tsc';
  return /^(?:node|tsx)\s/u.test(command) ? null : command.split(/\s/u)[0];
};

const toolOfScript = (script) => {
  const inModules = /node_modules\/((?:@[^/]+\/)?[^/]+)/u.exec(script);
  return inModules
    ? inModules[1]
    : path.basename(script).replace(/\.[cm]?js$/u, '');
};

const runTraced = ({ command, cores, dir, preload, root }) =>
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
        ...(cores ? { CHECK_CORES: String(cores) } : {}),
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
const realPath = (file) => {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
};

/**
 * Each repository path the step's own Node scripts read or probe, with the
 * script that did; a path a script stats while it walks a folder it listed
 * counts as listed, since only the walk's names reach it.
 */
export const traceStep = async (step, { cores, preload, realRoot, root }) => {
  const commands = leaves(root, step.readsRun ?? step.run);
  const tools = new Set(commands.map(({ command }) => toolOf(command)));
  const touched = new Map();
  const git = new Set();
  const lines = [];
  let complete = true;
  for (const leaf of commands.filter(({ command }) => !toolOf(command))) {
    const run = await runTraced({ ...leaf, cores, preload, root });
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
