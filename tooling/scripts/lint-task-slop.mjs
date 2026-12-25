import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import {
  isSplit,
  newPrivateFiles,
  privateGit,
  privatePaths,
} from './private-files.mjs';

export const CODE_FILE_RE = /\.[cm]?[jt]sx?$/u;

const COMMENT_SLOP_RE =
  /^\s*\/\/\s*(?:(?:workaround|hack|temporary)\b|fix\s+for\s+#\d+|={5,}|-{5,})/iu;

export function findCommentSlopInText(file, content) {
  const findings = [];
  const lines = content.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (COMMENT_SLOP_RE.test(line)) {
      findings.push({ file, line: index + 1, text: line.trim() });
    }
  }
  return findings;
}

export function findCommentSlopInDiff(diffText) {
  const findings = [];
  let file = '';
  let lineNumber = 0;

  for (const rawLine of diffText.split('\n')) {
    if (rawLine.startsWith('+++ b/')) {
      file = rawLine.slice('+++ b/'.length);
      continue;
    }
    const hunk = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u);
    if (hunk) {
      lineNumber = Number(hunk[1]);
      continue;
    }
    if (!file || !CODE_FILE_RE.test(file)) continue;
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      const added = rawLine.slice(1);
      if (COMMENT_SLOP_RE.test(added)) {
        findings.push({ file, line: lineNumber, text: added.trim() });
      }
      lineNumber += 1;
    } else if (!rawLine.startsWith('-') && !rawLine.startsWith('\\')) {
      lineNumber += 1;
    }
  }

  return findings;
}

function checkAddedCommentSlopInRepo(
  repoRoot,
  runGit,
  codePaths,
  untrackedPaths
) {
  if (codePaths.length === 0) return [];

  const mergeBase = runGit(['merge-base', 'HEAD', 'origin/next']);
  const baseRef =
    mergeBase.status === 0 && mergeBase.stdout.trim()
      ? mergeBase.stdout.trim()
      : 'HEAD';

  const diff = runGit([
    'diff',
    '--unified=0',
    '--no-color',
    baseRef,
    '--',
    ...codePaths,
  ]);
  const findings = diff.status === 0 ? findCommentSlopInDiff(diff.stdout) : [];

  for (const relPath of untrackedPaths) {
    if (!CODE_FILE_RE.test(relPath)) continue;
    const content = readFileSync(join(repoRoot, relPath), 'utf-8');
    findings.push(...findCommentSlopInText(relPath, content));
  }

  return findings;
}

export function checkAddedCommentSlop(repoRoot, filePaths) {
  const codePaths = filePaths
    .map((filePath) => relative(repoRoot, resolve(repoRoot, filePath)))
    .filter((relPath) => CODE_FILE_RE.test(relPath));
  if (codePaths.length === 0) return [];

  const split = isSplit(repoRoot);
  const hidden = split ? privatePaths(repoRoot, codePaths) : new Set();
  const publicCodePaths = codePaths.filter((relPath) => !hidden.has(relPath));
  const privateCodePaths = codePaths.filter((relPath) => hidden.has(relPath));

  const findings = [];
  if (publicCodePaths.length > 0) {
    const runPublicGit = (args) =>
      spawnSync('git', args, { cwd: repoRoot, encoding: 'utf-8' });
    const untracked = runPublicGit([
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      ...publicCodePaths,
    ]);
    const untrackedPaths =
      untracked.status === 0
        ? untracked.stdout
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        : [];
    findings.push(
      ...checkAddedCommentSlopInRepo(
        repoRoot,
        runPublicGit,
        publicCodePaths,
        untrackedPaths
      )
    );
  }
  if (privateCodePaths.length > 0) {
    const runPrivateGit = (args) => privateGit(repoRoot, args);
    const untrackedPaths = newPrivateFiles(repoRoot, privateCodePaths);
    findings.push(
      ...checkAddedCommentSlopInRepo(
        repoRoot,
        runPrivateGit,
        privateCodePaths,
        untrackedPaths
      )
    );
  }

  return findings;
}

function formatToolOutput(stdout, stderr) {
  return `${stdout}${stderr}`
    .split('\n')
    .filter(
      (line) =>
        !/MODULE_TYPELESS_PACKAGE_JSON|Reparsing as ES module|To eliminate this warning|--trace-warnings/u.test(
          line
        )
    )
    .join('\n')
    .trim();
}

export function runToolAsync(args, { binPath, cwd, quiet = false }) {
  const flags = args.slice(1);
  if (flags[0] === 'lint') flags.splice(1, 0, '--format=pretty');
  return new Promise((resolveRun) => {
    const child = spawn(args[0], flags, {
      cwd,
      env: { ...process.env, PATH: binPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf-8');
    child.stderr.setEncoding('utf-8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      const output = formatToolOutput(stdout, `${stderr}\n${error.message}`);
      if (!quiet && output) console.info(output);
      resolveRun({ output, status: 1 });
    });
    child.on('close', (code) => {
      const output = formatToolOutput(stdout, stderr);
      if (!quiet && output) console.info(output);
      resolveRun({ output, status: code ?? 1 });
    });
  });
}

export function snapshotFileBytes(baseDir, relPaths) {
  const map = new Map();
  for (const relPath of relPaths) {
    const absPath = resolve(baseDir, relPath);
    const stat = lstatSync(absPath, { throwIfNoEntry: false });
    if (!stat || stat.isDirectory()) return null;
    map.set(absPath, readFileSync(absPath));
  }
  return map;
}

export function anyFileBytesChanged(before) {
  if (!before) return true;
  for (const [absPath, prev] of before) {
    const cur = readFileSync(absPath);
    if (!cur.equals(prev)) return true;
  }
  return false;
}
