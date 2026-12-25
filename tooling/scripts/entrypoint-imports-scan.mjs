import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

import { isSplit, PRIVATE_DIR, trackedFiles } from './private-files.mjs';

export const SCAN_DIRS = ['apps', 'content', 'packages', 'tooling'];
export const RESOLVE_EXT_ORDER = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];
export const sourceExtensions = new Set(RESOLVE_EXT_ORDER);
export const documentationExtensions = new Set(['.md', '.mdx']);

const jsCodeFenceLanguages = new Set([
  'cjs',
  'cts',
  'javascript',
  'js',
  'jsx',
  'mjs',
  'mts',
  'ts',
  'tsx',
  'typescript',
]);

const GREP_PATHSPECS = [
  ...SCAN_DIRS.flatMap((dir) =>
    [...RESOLVE_EXT_ORDER, '.md', '.mdx'].map((ext) => `${dir}/*${ext}`)
  ),
  ':(exclude)apps/www/public/r/',
];

const GREP_PATTERNS = [
  '-l',
  '-z',
  '-F',
  '-e',
  "'platejs'",
  '-e',
  '"platejs"',
  '-e',
  "'platejs/react'",
  '-e',
  '"platejs/react"',
];

export const MD_IMPORT_PATTERN =
  /(?:import|export)\s+(?:type\s+)?(?:[$\w]+\s*,\s*)?\{[^}]*\}\s+from\s+(['"])platejs(\/react)?\1\s*;?/gu;

const localRequire = createRequire(import.meta.url);
let cachedBabelParse = null;

export const getBabelParse = () => {
  cachedBabelParse ??= localRequire('@babel/parser').parse;
  return cachedBabelParse;
};

export const exportName = (node) =>
  node?.type === 'Identifier' || node?.type === 'StringLiteral'
    ? (node.name ?? node.value)
    : undefined;

export const maskNonJsMarkdownFences = (source) => {
  const lines = source.split('\n');
  let activeFence = null;

  return lines
    .map((line) => {
      if (activeFence) {
        const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
        if (
          closeMatch &&
          closeMatch[1].startsWith(activeFence.char) &&
          closeMatch[1].length >= activeFence.len
        ) {
          activeFence = null;
          return line;
        }

        return activeFence.keep ? line : ' '.repeat(line.length);
      }

      const openMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(line);
      if (
        openMatch &&
        (!openMatch[1].startsWith('`') || !openMatch[2].includes('`'))
      ) {
        const lang = openMatch[2].trim().split(/\s+/u)[0]?.toLowerCase() ?? '';
        activeFence = {
          char: openMatch[1][0],
          keep: jsCodeFenceLanguages.has(lang),
          len: openMatch[1].length,
        };
      }

      return line;
    })
    .join('\n');
};

const hasNonAscii = (text) => {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 127) return true;
  }
  return false;
};

const isIdentCharCode = (c) =>
  (c >= 48 && c <= 57) ||
  (c >= 65 && c <= 90) ||
  (c >= 97 && c <= 122) ||
  c === 95 ||
  c === 36;

const skipWsBackNoLineComment = (source, index) => {
  let i = index;
  while (i >= 0) {
    const ch = source.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 13) {
      i -= 1;
      continue;
    }
    if (ch === 10) {
      const lineStart = source.lastIndexOf('\n', i - 1) + 1;
      if (source.slice(lineStart, i).includes('//')) return -2;
      i -= 1;
      continue;
    }
    if (ch === 47 && i > 0 && source.charCodeAt(i - 1) === 42) return -2;
    break;
  }
  return i;
};

/**
 * Sound pre-scanner for JS/TS files before full Babel parsing.
 * Returns `false` only when no named import/export from `platejs` or
 * `platejs/react` can reference a moved symbol; any comment, string, escape,
 * non-ASCII char, or unusual syntax returns `true` to fall back to Babel.
 */
export const mightHaveMovedRootImport = (
  source,
  { headlessOwners, reactOwners }
) => {
  const specRe = /(['"])platejs(\/react)?\1/gu;
  for (const match of source.matchAll(specRe)) {
    const owners = match[2] ? reactOwners : headlessOwners;
    const beforeSpec = skipWsBackNoLineComment(source, match.index - 1);
    if (beforeSpec === -2) return true;
    if (
      beforeSpec < 3 ||
      source.slice(beforeSpec - 3, beforeSpec + 1) !== 'from' ||
      (beforeSpec > 3 && isIdentCharCode(source.charCodeAt(beforeSpec - 4)))
    ) {
      continue;
    }

    const beforeFrom = skipWsBackNoLineComment(source, beforeSpec - 4);
    if (beforeFrom === -2) return true;
    if (beforeFrom < 0 || source.charCodeAt(beforeFrom) !== 125) continue;

    let openBrace = -1;
    for (let i = beforeFrom - 1; i >= 0; i -= 1) {
      const ch = source.charCodeAt(i);
      if (ch === 123) {
        openBrace = i;
        break;
      }
      if (
        ch === 125 ||
        ch === 92 ||
        ch === 39 ||
        ch === 34 ||
        ch === 96 ||
        (ch === 47 &&
          i > 0 &&
          (source.charCodeAt(i - 1) === 42 || source.charCodeAt(i - 1) === 47))
      ) {
        return true;
      }
    }
    if (openBrace === -1) return true;

    const lineStart = source.lastIndexOf('\n', openBrace - 1) + 1;
    const linePrefix = new Set(source.slice(lineStart, openBrace));
    if (linePrefix.has('//') || linePrefix.has('/*')) return true;

    const beforeOpen = skipWsBackNoLineComment(source, openBrace - 1);
    if (beforeOpen === -2 || beforeOpen < 0) return true;
    if (source.charCodeAt(beforeOpen) !== 44) {
      let start = beforeOpen;
      while (start >= 0 && isIdentCharCode(source.charCodeAt(start))) {
        start -= 1;
      }
      const kw = source.slice(start + 1, beforeOpen + 1);
      if (kw !== 'import' && kw !== 'export' && kw !== 'type') return true;
    }

    const body = source.slice(openBrace + 1, beforeFrom);
    if (hasNonAscii(body)) return true;
    for (const tokMatch of body.matchAll(/[$\w]+/gu)) {
      if (owners.has(tokMatch[0])) return true;
    }
  }
  return false;
};

export const mightHaveMovedMarkdownImport = (
  source,
  { headlessOwners, reactOwners }
) => {
  for (const match of source.matchAll(MD_IMPORT_PATTERN)) {
    const owners = match[2] ? reactOwners : headlessOwners;
    const text = match[0];
    const open = text.indexOf('{');
    const close = text.lastIndexOf('}');
    if (open === -1 || close <= open) return true;
    const body = text.slice(open + 1, close);
    if (hasNonAscii(body) || /[\\'"`]|\/\*|\/\//u.test(body)) return true;
    for (const tokMatch of body.matchAll(/[$\w]+/gu)) {
      if (owners.has(tokMatch[0])) return true;
    }
  }
  return false;
};

const runGitGrepAsync = (args, cwd) =>
  new Promise((resolveRun, rejectRun) => {
    const child = spawn('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.once('error', rejectRun);
    child.once('close', (code) => {
      if (code === 0) {
        resolveRun(
          Buffer.concat(out).toString('utf-8').split('\0').filter(Boolean)
        );
        return;
      }
      if (code === 1) {
        resolveRun([]);
        return;
      }
      rejectRun(
        new Error(
          `git ${args.join(' ')} failed (${code}): ${Buffer.concat(err).toString('utf-8').trim()}`
        )
      );
    });
  });

export const findRootImportCandidatesAsync = async (targetRoot) => {
  const jobs = [
    runGitGrepAsync(
      [
        '-c',
        'core.quotePath=false',
        'grep',
        '--untracked',
        ...GREP_PATTERNS,
        '--',
        ...GREP_PATHSPECS,
      ],
      targetRoot
    ),
  ];
  if (isSplit(targetRoot)) {
    jobs.push(
      runGitGrepAsync(
        [
          `--git-dir=${path.join(targetRoot, PRIVATE_DIR)}`,
          `--work-tree=${targetRoot}`,
          '-c',
          'core.quotePath=false',
          'grep',
          ...GREP_PATTERNS,
          '--',
          ...GREP_PATHSPECS,
        ],
        targetRoot
      )
    );
  }
  try {
    const lists = await Promise.all(jobs);
    return [...new Set(lists.flat())].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
  } catch {
    return trackedFiles(targetRoot, {
      pathspecs: SCAN_DIRS,
      untracked: true,
    });
  }
};

const renderImport = (node, specifiers, moduleSpecifier, source) => {
  const typePrefix = node.importKind === 'type' ? ' type' : '';
  const defaultSpecifier = specifiers.find(
    ({ type }) => type === 'ImportDefaultSpecifier'
  );
  const namespaceSpecifier = specifiers.find(
    ({ type }) => type === 'ImportNamespaceSpecifier'
  );
  const namedSpecifiers = specifiers.filter(
    ({ type }) => type === 'ImportSpecifier'
  );
  const parts = [];

  if (defaultSpecifier) {
    parts.push(source.slice(defaultSpecifier.start, defaultSpecifier.end));
  }
  if (namespaceSpecifier) {
    parts.push(source.slice(namespaceSpecifier.start, namespaceSpecifier.end));
  }
  if (namedSpecifiers.length > 0) {
    parts.push(
      `{ ${namedSpecifiers.map((item) => source.slice(item.start, item.end)).join(', ')} }`
    );
  }

  return `import${typePrefix} ${parts.join(', ')} from '${moduleSpecifier}';`;
};

const renderExport = (node, specifiers, moduleSpecifier, source) => {
  const typePrefix = node.exportKind === 'type' ? ' type' : '';
  return `export${typePrefix} { ${specifiers
    .map((item) => source.slice(item.start, item.end))
    .join(', ')} } from '${moduleSpecifier}';`;
};

export const rewriteModuleDeclaration = (
  node,
  source,
  { headlessOwners, reactOwners }
) => {
  const moduleSpecifier = node.source?.value;
  if (!['platejs', 'platejs/react'].includes(moduleSpecifier)) return null;

  const owners = moduleSpecifier === 'platejs' ? headlessOwners : reactOwners;
  const namedType =
    node.type === 'ImportDeclaration' ? 'ImportSpecifier' : 'ExportSpecifier';
  const movable = node.specifiers.filter(({ type }) => type === namedType);
  const groups = new Map();
  const remaining = node.specifiers.filter(({ type }) => type !== namedType);

  for (const specifier of movable) {
    const imported = exportName(
      node.type === 'ImportDeclaration' ? specifier.imported : specifier.local
    );
    const owner = owners.get(imported);

    if (!owner) {
      remaining.push(specifier);
      continue;
    }
    const group = groups.get(owner) ?? [];
    group.push(specifier);
    groups.set(owner, group);
  }

  if (groups.size === 0) return null;

  const render =
    node.type === 'ImportDeclaration' ? renderImport : renderExport;
  const statements = [];
  if (remaining.length > 0) {
    statements.push(render(node, remaining, moduleSpecifier, source));
  }
  for (const [owner, specifiers] of [...groups].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    statements.push(render(node, specifiers, owner, source));
  }

  return statements.join('\n');
};
