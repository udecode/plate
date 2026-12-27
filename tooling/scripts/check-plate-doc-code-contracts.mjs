#!/usr/bin/env node
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { commonDir } from './check-steps.mjs';
import { auditArchGuidanceSource } from './doc-contracts/arch-guidance-coverage.mjs';
import {
  collectFenceNames,
  collectStaticDocValueBindings,
  compareStrings,
  extractJavaScriptCodeFences,
  parseFence,
  toPosixPath,
  visit,
} from './doc-contracts/doc-contracts-ast.mjs';
import {
  auditMakerCall,
  createMakerResolver,
  makerNamePattern,
} from './doc-contracts/doc-contracts-makers.mjs';
import { createPluginAuditor } from './doc-contracts/doc-contracts-plugins.mjs';

export { extractJavaScriptCodeFences };

const repoRoot = resolve(import.meta.dirname, '../..');
const skippedDocsDirectoryNames = new Set(['changelog', 'releases']);
const markdownFilePattern = /\.mdx?$/;
const docPlaceholderCommentPattern =
  /\/\/\s*(?:your\s+\w+\s+here|TODO\b|FIXME\b)/iu;
const brokenInlineTripleBacktickPattern = /(?<!`)`\s*```\s*`(?!`)/u;
const comingSoonStubPattern = /\bcoming\s+soon\b/iu;
const privateRepoLeakPattern = /\b(?:private-apps\/|plate-private\b)/iu;
const archiveOrCnDocPattern =
  /(?:^|\/)(?:changelog|releases|migration)\/|\.cn\.mdx$/iu;

function auditProseInlineFences(source, file, issues) {
  const isLivePublicDoc =
    file.startsWith('content/docs/') && !archiveOrCnDocPattern.test(file);
  const bodyWithoutFrontmatter = source.replace(
    /^---\r?\n[\s\S]*?\r?\n---/u,
    ''
  );
  if (isLivePublicDoc && bodyWithoutFrontmatter.trim().length === 0) {
    issues.push({
      column: 1,
      file,
      line: 1,
      reason:
        'empty public docs stub; publish real content or delete the stub page',
    });
  }

  const lines = source.split(/\r?\n/);
  let openFence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isLivePublicDoc) {
      const privateLeak = privateRepoLeakPattern.exec(line);
      if (privateLeak) {
        issues.push({
          column: privateLeak.index + 1,
          file,
          line: index + 1,
          reason: `private repository reference "${privateLeak[0]}" in public docs; remove private-repo paths and commands`,
        });
      }
    }
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!openFence) {
        openFence = { char: marker[0], length: marker.length };
      } else if (
        marker[0] === openFence.char &&
        marker.length >= openFence.length &&
        line.trim().slice(marker.length).trim() === ''
      ) {
        openFence = null;
      }
      continue;
    }
    if (openFence) continue;
    if (isLivePublicDoc) {
      const stubMatch = comingSoonStubPattern.exec(line);
      if (stubMatch) {
        issues.push({
          column: stubMatch.index + 1,
          file,
          line: index + 1,
          reason:
            '"coming soon" placeholder stub in public docs; document shipped behavior or remove the placeholder',
        });
      }
    }
    const match = brokenInlineTripleBacktickPattern.exec(line);
    if (match) {
      issues.push({
        column: match.index + 1,
        file,
        line: index + 1,
        reason:
          'single-backtick inline triple-backtick fence breaks CommonMark; rephrase ("a triple-backtick fence") or use four-backtick delimiters',
      });
    }
  }
}

export function auditPlateDocCode(
  source,
  file = 'content/docs/example.mdx',
  uncheckedMakerCalls = []
) {
  const issues = [];

  auditProseInlineFences(source, file, issues);

  for (const fence of extractJavaScriptCodeFences(source)) {
    const fenceLines = fence.code.split(/\r?\n/);
    for (let index = 0; index < fenceLines.length; index += 1) {
      const match = docPlaceholderCommentPattern.exec(fenceLines[index]);
      if (!match) continue;
      issues.push({
        column: match.index + 1,
        file,
        line: fence.line + index,
        reason:
          'placeholder comment in docs code fence; write a complete runnable snippet or use "// ...otherPlugins," when an omission is obvious',
      });
    }
    let ast;

    try {
      ast = parseFence(fence);
    } catch (error) {
      if (makerNamePattern.test(fence.code)) {
        issues.push({
          column: (error.loc?.column ?? 0) + 1,
          file,
          line: fence.line + (error.loc?.line ?? 1) - 1,
          reason: `cannot validate editor construction in code fence: ${error.message}`,
        });
      }

      continue;
    }

    for (const statement of ast.program.body) {
      if (statement.type !== 'ImportDeclaration') continue;
      const blankLine = fence.code
        .slice(statement.start, statement.end)
        .split(/\r?\n/)
        .findIndex((line) => line.trim() === '');

      if (blankLine === -1) continue;
      issues.push({
        column: 1,
        file,
        line: fence.line + statement.loc.start.line - 1 + blankLine,
        reason: 'blank line inside an import list',
      });
    }

    const staticValueBindings = collectStaticDocValueBindings(ast);
    const fenceNames = collectFenceNames(ast);
    const resolveMaker = createMakerResolver(ast, fenceNames, file);
    const pluginAuditor = createPluginAuditor({
      ast,
      fence,
      file,
      issues,
      staticValueBindings,
    });

    visit(ast, (node, ancestors) => {
      pluginAuditor.auditBeforeMaker(node, ancestors);

      const maker = resolveMaker(node);

      if (
        auditMakerCall({
          fence,
          fenceNames,
          file,
          issues,
          maker,
          node,
          repoRoot,
          uncheckedMakerCalls,
        })
      ) {
        return;
      }

      pluginAuditor.auditPluginSchemaElement(node);
    });
  }

  return issues;
}

const collectMarkdownFiles = (root) => {
  if (!existsSync(root)) return [];

  return readdirSync(root)
    .flatMap((entry) => {
      const filePath = join(root, entry);

      if (statSync(filePath).isDirectory()) {
        return skippedDocsDirectoryNames.has(entry)
          ? []
          : collectMarkdownFiles(filePath);
      }

      return markdownFilePattern.test(filePath) ? [filePath] : [];
    })
    .sort(compareStrings);
};

const collectCurrentDocs = () => [
  ...collectMarkdownFiles(join(repoRoot, 'content/docs')),
  ...readdirSync(join(repoRoot, 'packages'))
    .map((entry) => join(repoRoot, 'packages', entry, 'README.md'))
    .filter(existsSync),
];

const DOC_CONTRACT_CACHE_VERSION = 'v1';
const DOC_CONTRACT_SALT_FILES = [
  'tooling/scripts/check-plate-doc-code-contracts.mjs',
  'tooling/scripts/doc-contracts/arch-guidance-coverage.mjs',
  'tooling/scripts/doc-contracts/doc-contracts-ast.mjs',
  'tooling/scripts/doc-contracts/doc-contracts-callables.mjs',
  'tooling/scripts/doc-contracts/doc-contracts-maker-options.mjs',
  'tooling/scripts/doc-contracts/doc-contracts-makers.mjs',
  'tooling/scripts/doc-contracts/doc-contracts-plugin-rules.mjs',
  'tooling/scripts/doc-contracts/doc-contracts-plugin-schema.mjs',
  'tooling/scripts/doc-contracts/doc-contracts-plugins.mjs',
  'tooling/scripts/doc-contracts/doc-contracts-syntax.mjs',
  'tooling/scripts/plite-internal-symbols.mjs',
  'packages/platejs/src/core/editor-options.ts',
  'packages/platejs/src/core/editor-types.ts',
  'packages/platejs/src/subpaths/editor/react/index.ts',
];

const isDocContractCacheDisabled = (env = process.env) =>
  env.PLATE_CHECK_NO_CACHE === '1' ||
  env.PLATE_CHECK_NO_CACHE === 'true' ||
  env.TURBO_FORCE === '1' ||
  env.TURBO_FORCE === 'true' ||
  env.FAST_CHECK_SEED === 'random';

const computeDocContractSalt = (root) => {
  const hasher = createHash('sha256');
  hasher.update(`${DOC_CONTRACT_CACHE_VERSION}\0`);
  for (const relPath of DOC_CONTRACT_SALT_FILES) {
    const abs = join(root, relPath);
    if (!existsSync(abs)) return null;
    hasher.update(`${relPath}\0`);
    hasher.update(readFileSync(abs));
    hasher.update('\0');
  }
  return hasher.digest('hex').slice(0, 24);
};

const resolveDocContractCacheFile = (root) => {
  if (isDocContractCacheDisabled()) return null;
  const common = commonDir(root);
  if (!common) return null;
  const salt = computeDocContractSalt(root);
  if (!salt) return null;
  return join(common, 'plate-doc-contracts-cache', `${salt}.json`);
};

const readCleanFileCache = (cacheFile) => {
  if (!cacheFile || !existsSync(cacheFile)) return new Map();
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return new Map(Object.entries(parsed));
    }
  } catch {
    // Ignore corrupt cache files and recompute.
  }
  return new Map();
};

const writeCleanFileCache = (cacheFile, entries) => {
  if (!cacheFile) return;
  try {
    mkdirSync(resolve(cacheFile, '..'), { recursive: true });
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(entries)));
    renameSync(tmp, cacheFile);
  } catch {
    // Cache writes are best-effort; never fail a passing audit on cache I/O.
  }
};

function auditPlateDocCodeContracts() {
  const files = collectCurrentDocs();
  const uncheckedMakerCalls = [];
  const cacheFile = resolveDocContractCacheFile(repoRoot);
  const cachedCleanHashes = readCleanFileCache(cacheFile);
  const nextCleanHashes = new Map();
  let cacheMutated = false;

  const issues = files.flatMap((filePath) => {
    const file = toPosixPath(relative(repoRoot, filePath));
    const source = readFileSync(filePath, 'utf-8');
    const contentHash = cacheFile
      ? createHash('sha256').update(source).digest('hex').slice(0, 24)
      : null;

    if (contentHash && cachedCleanHashes.get(file) === contentHash) {
      nextCleanHashes.set(file, contentHash);
      return [];
    }

    const beforeNotes = uncheckedMakerCalls.length;
    const fileIssues = auditPlateDocCode(source, file, uncheckedMakerCalls);
    if (
      contentHash &&
      fileIssues.length === 0 &&
      uncheckedMakerCalls.length === beforeNotes
    ) {
      nextCleanHashes.set(file, contentHash);
      cacheMutated = true;
    }
    return fileIssues;
  });

  if (
    cacheFile &&
    (cacheMutated || nextCleanHashes.size !== cachedCleanHashes.size)
  ) {
    writeCleanFileCache(cacheFile, nextCleanHashes);
  }

  for (const reason of auditArchGuidanceSource(repoRoot)) {
    issues.push({
      column: 1,
      file: 'skills/plate',
      line: 1,
      reason,
    });
  }

  return { fileCount: files.length, issues, uncheckedMakerCalls };
}

export function runPlateDocCodeContractAudit() {
  const { fileCount, issues, uncheckedMakerCalls } =
    auditPlateDocCodeContracts();

  for (const call of uncheckedMakerCalls) {
    console.log(
      `note ${call.file}:${call.line}:${call.column}: ${call.reason}`
    );
  }

  if (issues.length > 0) {
    console.error('Plate docs code contract audit failed:');
    for (const issue of issues) {
      console.error(
        `- ${issue.file}:${issue.line}:${issue.column}: ${issue.reason}`
      );
    }
    console.error(
      'Invariant: live Plate docs code examples must use current public entrypoints, symbols, and call shapes.'
    );
    console.error(
      'Fix: update the flagged docs code fence to the live API and rerun node tooling/scripts/check-plate-doc-code-contracts.mjs.'
    );
    return false;
  }

  console.log(
    `Plate docs code contract audit passed (${fileCount} current docs files).`
  );
  return true;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href &&
  !runPlateDocCodeContractAudit()
) {
  process.exit(1);
}
