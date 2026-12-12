#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

const ASSERTION_ERROR_RE =
  /\b(?:AssertionError|ASSERTION_FAILED|ERR_ASSERTION)\b|expect\s*\([\s\S]{0,160}\)\.(?:not\.)?to[A-Z]|Expected:\s|Received:\s/u;

const SCENARIO_STOP_RE =
  /Timeout\s+\d+ms\s+exceeded|waiting for (?:locator|selector)|Target page, context or browser has been closed|strict mode violation|locator\./iu;

const shortSha = (sha) => (sha === 'WORKTREE' ? 'WORKTREE' : sha.slice(0, 10));

const captureLabel = (filePath) =>
  basename(filePath)
    .replace(/\.png$/u, '')
    .replace(/^\d+-/u, '')
    .replaceAll('-', ' ');

export function detectRunner(specPath, sourceText = '') {
  const normalized = specPath.replaceAll('\\', '/');
  if (
    /(?:^|\/)tests\/(?:browser|plite-browser|e2e)\//u.test(normalized) ||
    /from\s+['"]@playwright\/test['"]/u.test(sourceText)
  ) {
    return 'playwright';
  }
  return 'bun';
}

function collectPlaywrightSpecs(suites, out = []) {
  for (const suite of suites ?? []) {
    for (const spec of suite.specs ?? []) {
      for (const testEntry of spec.tests ?? []) {
        const results = testEntry.results ?? [];
        if (results.length > 0) {
          out.push({
            attempt: results.at(-1),
            title: [...(suite.title ? [suite.title] : []), spec.title]
              .filter(Boolean)
              .join(' > '),
          });
        }
      }
    }
    collectPlaywrightSpecs(suite.suites, out);
  }
  return out;
}

export function classifyPlaywrightReport({
  allowMultiple = false,
  report,
  sha,
  stderr = '',
}) {
  const executed = collectPlaywrightSpecs(report?.suites);
  if (executed.length === 0) {
    return {
      captures: [],
      message:
        stderr.trim().slice(0, 400) ||
        'playwright wrote no executed tests: app failed to start or no test was selected',
      sha,
      status: 'error',
      stopped: 'app',
      title: '',
      videos: [],
    };
  }
  if (!allowMultiple && executed.length > 1) {
    return {
      captures: [],
      message: `scenario ran ${executed.length} tests; a proof needs exactly 1 test (pass --name or --allow-multiple)`,
      sha,
      status: 'error',
      stopped: 'app',
      title: executed[0].title,
      videos: [],
    };
  }

  const captures = [];
  const videos = [];
  for (const entry of executed) {
    for (const attachment of entry.attempt.attachments ?? []) {
      if (!attachment.path) continue;
      if (
        attachment.contentType?.startsWith('image/') ||
        attachment.path.endsWith('.png')
      ) {
        captures.push(attachment.path);
      } else if (
        attachment.contentType?.startsWith('video/') ||
        attachment.path.endsWith('.webm')
      ) {
        videos.push(attachment.path);
      }
    }
  }

  const skipped = executed.find((entry) => entry.attempt.status === 'skipped');
  if (skipped) {
    return {
      captures,
      message: `test was skipped (${skipped.title}); a skipped test proves nothing`,
      sha,
      status: 'error',
      stopped: 'scenario',
      title: skipped.title,
      videos,
    };
  }

  const failed = executed.find((entry) => entry.attempt.status !== 'passed');
  if (!failed) {
    return {
      captures,
      sha,
      status: 'passed',
      title: executed[0].title,
      videos,
    };
  }

  const errorText = [
    failed.attempt.error?.message ?? '',
    failed.attempt.error?.stack ?? '',
  ]
    .filter(Boolean)
    .join('\n');

  if (ASSERTION_ERROR_RE.test(errorText)) {
    return {
      captures,
      message: errorText.split('\n')[0]?.slice(0, 300) ?? 'assertion failed',
      sha,
      status: 'failed',
      title: failed.title,
      videos,
    };
  }

  return {
    captures,
    message:
      errorText.split('\n')[0]?.slice(0, 300) ||
      `test ended with status ${failed.attempt.status}`,
    sha,
    status: 'error',
    stopped: SCENARIO_STOP_RE.test(errorText) ? 'scenario' : 'app',
    title: failed.title,
    videos,
  };
}

export function classifyBunOutput({
  allowMultiple = false,
  exitCode,
  output,
  sha,
}) {
  const passMatch = /(\d+)\s+pass\b/u.exec(output);
  const failMatch = /(\d+)\s+fail\b/u.exec(output);
  const skipMatch = /(\d+)\s+skip\b/u.exec(output);
  const passed = passMatch ? Number(passMatch[1]) : 0;
  const failed = failMatch ? Number(failMatch[1]) : 0;
  const skipped = skipMatch ? Number(skipMatch[1]) : 0;
  const executed = passed + failed;

  if (skipped > 0) {
    return {
      captures: [],
      message: `${skipped} test(s) skipped; a skipped test proves nothing`,
      sha,
      status: 'error',
      stopped: 'scenario',
      title: '',
      videos: [],
    };
  }

  if (executed === 0) {
    const firstErr =
      output
        .split('\n')
        .find((line) =>
          /error:|SyntaxError|Cannot find module|ResolveMessage/iu.test(line)
        )
        ?.trim() ?? 'bun ran 0 tests: import/syntax error or unmatched filter';
    return {
      captures: [],
      message: firstErr.slice(0, 300),
      sha,
      status: 'error',
      stopped: 'app',
      title: '',
      videos: [],
    };
  }

  if (!allowMultiple && executed > 1) {
    return {
      captures: [],
      message: `scenario ran ${executed} tests; a proof needs exactly 1 test (pass --name or --allow-multiple)`,
      sha,
      status: 'error',
      stopped: 'app',
      title: '',
      videos: [],
    };
  }

  if (exitCode === 0 && failed === 0 && passed > 0) {
    return {
      captures: [],
      sha,
      status: 'passed',
      title: '',
      videos: [],
    };
  }

  if (failed > 0 && ASSERTION_ERROR_RE.test(output)) {
    const line =
      output
        .split('\n')
        .find((l) => /error:|Expected:|Received:|AssertionError/u.test(l))
        ?.trim() ?? 'assertion failed';
    return {
      captures: [],
      message: line.slice(0, 300),
      sha,
      status: 'failed',
      title: '',
      videos: [],
    };
  }

  const errLine =
    output
      .split('\n')
      .find((l) => /error:|TypeError:|ReferenceError:/u.test(l))
      ?.trim() ?? `bun exited ${exitCode} without an assertion failure`;
  return {
    captures: [],
    message: errLine.slice(0, 300),
    sha,
    status: 'error',
    stopped: SCENARIO_STOP_RE.test(output) ? 'scenario' : 'app',
    title: '',
    videos: [],
  };
}

export function buildProofReport(base, head, link = (p) => p) {
  const baseTag = `\`${shortSha(base.sha)}\``;
  const headTag = `\`${shortSha(head.sha)}\``;
  const broken =
    base.status === 'error' ? base : head.status === 'error' ? head : null;

  let exitCode = 1;
  let proven = false;
  let verdict = '';

  if (broken) {
    exitCode = broken.stopped === 'scenario' ? 3 : 2;
    const side = broken === base ? `base ${baseTag}` : `head ${headTag}`;
    verdict = `Not proven: scenario could not run cleanly on ${side} (${broken.message ?? 'unknown error'}).`;
  } else if (base.status === 'passed' && head.status === 'passed') {
    verdict = `Not proven: scenario passes on base ${baseTag} too, so it does not reproduce the defect.`;
  } else if (base.status === 'passed' && head.status === 'failed') {
    verdict = `Not proven: scenario passes on base ${baseTag} and fails on head ${headTag}, so head regresses it.`;
  } else if (base.status === 'failed' && head.status === 'passed') {
    proven = true;
    exitCode = 0;
    verdict = `Proven: scenario fails on base ${baseTag} with an assertion failure and passes on head ${headTag}.`;
  } else {
    verdict = `Not proven: scenario fails on base ${baseTag} and still fails on head ${headTag}.`;
  }

  const labels = [
    ...new Set([...base.captures, ...head.captures].map(captureLabel)),
  ];
  const lines = [
    `# Scenario Proof`,
    '',
    verdict,
    '',
    `| Side | Revision | Status | Detail |`,
    `| --- | --- | --- | --- |`,
    `| Base | ${baseTag} | ${base.status} | ${(base.message ?? 'ok').replaceAll('|', '\\|')} |`,
    `| Head | ${headTag} | ${head.status} | ${(head.message ?? 'ok').replaceAll('|', '\\|')} |`,
  ];

  if (labels.length > 0) {
    lines.push('', '| Step | Base | Head |', '| --- | --- | --- |');
    for (const label of labels) {
      const bCap = base.captures.find((p) => captureLabel(p) === label);
      const hCap = head.captures.find((p) => captureLabel(p) === label);
      const bCell = bCap
        ? `![base ${shortSha(base.sha)}: ${label}](${link(bCap)})`
        : '';
      const hCell = hCap
        ? `![head ${shortSha(head.sha)}: ${label}](${link(hCap)})`
        : '';
      lines.push(`| ${label} | ${bCell} | ${hCell} |`);
    }
  }

  return {
    base,
    exitCode,
    head,
    markdown: `${lines.join('\n')}\n`,
    proven,
    verdict,
  };
}

function resolveCommit(rev) {
  if (rev === 'WORKTREE') return 'WORKTREE';
  return execFileSync('git', ['rev-parse', '--verify', `${rev}^{commit}`], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  }).trim();
}

function linkNodeModules(targetDir) {
  const srcRoot = resolve(REPO_ROOT, 'node_modules');
  const dstRoot = resolve(targetDir, 'node_modules');
  if (existsSync(srcRoot) && !existsSync(dstRoot)) {
    symlinkSync(srcRoot, dstRoot, 'dir');
  }
  for (const sub of [
    'apps/www',
    'apps/plite',
    'packages/plitejs',
    'packages/platejs',
  ]) {
    const src = resolve(REPO_ROOT, sub, 'node_modules');
    const dst = resolve(targetDir, sub, 'node_modules');
    if (existsSync(src) && existsSync(dirname(dst)) && !existsSync(dst)) {
      symlinkSync(src, dst, 'dir');
    }
  }
}

function withCheckout(rev, fn) {
  if (rev === 'WORKTREE') {
    return fn(REPO_ROOT);
  }
  const dir = mkdtempSync(resolve(tmpdir(), `plate-prove-${shortSha(rev)}-`));
  try {
    execFileSync('git', ['worktree', 'add', '--detach', '--quiet', dir, rev], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    });
    linkNodeModules(dir);
    return fn(dir);
  } finally {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', dir], {
        cwd: REPO_ROOT,
        stdio: 'pipe',
      });
    } catch {
      rmSync(dir, { force: true, recursive: true });
    }
  }
}

function runOnCheckout({
  allowMultiple,
  checkoutDir,
  namePattern,
  runner,
  sha,
  specRelPath,
  specSource,
}) {
  const destSpec = resolve(checkoutDir, specRelPath);
  const hadOriginal = existsSync(destSpec);
  const originalContent = hadOriginal ? readFileSync(destSpec) : null;
  if (checkoutDir !== REPO_ROOT) {
    mkdirSync(dirname(destSpec), { recursive: true });
    writeFileSync(destSpec, specSource);
  }

  try {
    if (runner === 'playwright') {
      const args = [
        'exec',
        'playwright',
        'test',
        '--config',
        'tooling/config/playwright.config.ts',
        '--reporter=json',
        specRelPath,
      ];
      if (namePattern) args.push('-g', namePattern);
      const run = spawnSync('pnpm', args, {
        cwd: checkoutDir,
        encoding: 'utf-8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: 600_000,
      });
      let report = null;
      try {
        report = JSON.parse(run.stdout || 'null');
      } catch {
        report = null;
      }
      return classifyPlaywrightReport({
        allowMultiple,
        report,
        sha,
        stderr: run.stderr || run.stdout || '',
      });
    }

    const args = ['test'];
    const preload = resolve(checkoutDir, 'config/plite-source-test-setup.ts');
    if (existsSync(preload)) {
      args.push('--preload', './config/plite-source-test-setup.ts');
    }
    if (namePattern) args.push('-t', namePattern);
    args.push(specRelPath);
    const run = spawnSync('bun', args, {
      cwd: checkoutDir,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 300_000,
    });
    return classifyBunOutput({
      allowMultiple,
      exitCode: run.status ?? 1,
      output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`,
      sha,
    });
  } finally {
    if (checkoutDir !== REPO_ROOT) {
      if (hadOriginal && originalContent !== null) {
        writeFileSync(destSpec, originalContent);
      } else {
        rmSync(destSpec, { force: true });
      }
    }
  }
}

function parseCli(argv) {
  const opts = {
    allowMultiple: false,
    base: 'origin/next',
    head: 'WORKTREE',
    name: null,
    out: null,
    runner: 'auto',
    spec: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-multiple') opts.allowMultiple = true;
    else if (arg === '--base') {
      i += 1;
      opts.base = argv[i];
    } else if (arg.startsWith('--base=')) opts.base = arg.slice(7);
    else if (arg === '--head') {
      i += 1;
      opts.head = argv[i];
    } else if (arg.startsWith('--head=')) opts.head = arg.slice(7);
    else if (arg === '--name' || arg === '-t') {
      i += 1;
      opts.name = argv[i];
    } else if (arg.startsWith('--name=')) opts.name = arg.slice(7);
    else if (arg === '--out') {
      i += 1;
      opts.out = argv[i];
    } else if (arg.startsWith('--out=')) opts.out = arg.slice(6);
    else if (arg === '--runner') {
      i += 1;
      opts.runner = argv[i];
    } else if (arg.startsWith('--runner=')) opts.runner = arg.slice(9);
    else if (!arg.startsWith('-') && !opts.spec) opts.spec = arg;
  }
  return opts;
}

function main() {
  const opts = parseCli(process.argv.slice(2));
  if (!opts.spec) {
    console.error(
      'Usage: node tooling/scripts/prove-scenario.mjs <spec-path> [--base origin/next] [--head WORKTREE|<rev>] [--runner auto|bun|playwright] [--name <pattern>] [--allow-multiple] [--out <dir>]'
    );
    process.exit(2);
  }

  const specAbs = isAbsolute(opts.spec)
    ? opts.spec
    : resolve(REPO_ROOT, opts.spec);
  if (!existsSync(specAbs)) {
    console.error(`Scenario file not found: ${specAbs}`);
    process.exit(2);
  }

  const specRelPath = relative(REPO_ROOT, specAbs);
  const specSource = readFileSync(specAbs, 'utf-8');
  const runner =
    opts.runner === 'auto'
      ? detectRunner(specRelPath, specSource)
      : opts.runner;
  const baseSha = resolveCommit(opts.base);
  const headSha = resolveCommit(opts.head);

  const baseResult = withCheckout(baseSha, (checkoutDir) =>
    runOnCheckout({
      allowMultiple: opts.allowMultiple,
      checkoutDir,
      namePattern: opts.name,
      runner,
      sha: baseSha,
      specRelPath,
      specSource,
    })
  );

  const headResult = withCheckout(headSha, (checkoutDir) =>
    runOnCheckout({
      allowMultiple: opts.allowMultiple,
      checkoutDir,
      namePattern: opts.name,
      runner,
      sha: headSha,
      specRelPath,
      specSource,
    })
  );

  const outDir = opts.out ? resolve(REPO_ROOT, opts.out) : null;
  const copyCapture = (side, srcPath, idx) => {
    if (!outDir || !existsSync(srcPath)) return srcPath;
    const dst = resolve(outDir, `${side}-${idx}-${basename(srcPath)}`);
    copyFileSync(srcPath, dst);
    return basename(dst);
  };

  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    baseResult.captures = baseResult.captures.map((p, i) =>
      copyCapture('base', p, i)
    );
    headResult.captures = headResult.captures.map((p, i) =>
      copyCapture('head', p, i)
    );
  }

  const proof = buildProofReport(baseResult, headResult);
  if (outDir) {
    writeFileSync(resolve(outDir, 'proof.md'), proof.markdown);
    writeFileSync(
      resolve(outDir, 'proof.json'),
      `${JSON.stringify(proof, null, 2)}\n`
    );
  }

  console.log(proof.markdown.trimEnd());
  process.exit(proof.exitCode);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
