#!/usr/bin/env node
// Tree-wide, receiver-aware AST + inline-backtick gate blocking retired Plate
// APIs across English content/docs/**/*.{md,mdx} and skills/plate/**/*.md.
//
// Scans ALL code fences INCLUDING `pseudo` fences (skipping only `diff` and
// explicitly annotated legacy `v53`/`legacy` fences, which are themselves
// tracked shrink-only) plus inline backticks in prose, lists, and tables.
// Uses a shrink-only finding-baseline.mjs baseline at
// tooling/config/retired-api-teaching-baseline.json.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  CODE_FENCE_LANGS,
  hasLegacyFirstLineComment,
  isLegacyCodeFence,
  parseFenceMeta,
} from './doc-fence-meta.mjs';
import { enforceBaseline, groupFindings } from './finding-baseline.mjs';

export { CODE_FENCE_LANGS, parseFenceMeta };

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const DEFAULT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
export const BASELINE_PATH =
  'tooling/config/retired-api-teaching-baseline.json';
export const RETIRED_API_RULES = [
  'inline-retired-api',
  'legacy-fence',
  'retired-receiver-getter',
  'retired-receiver-member',
  'retired-symbol',
];

const SKIPPED_DOC_DIRS = new Set(['changelog', 'releases']);

export const RETIRED_SYMBOLS = new Set([
  'PlateContent',
  'PlateElement',
  'PlateLeaf',
  'PlateStatic',
  'PlateText',
  'SlateElement',
  'SlateLeaf',
  'createPlateEditor',
  'createPlatePlugin',
  'createSlateEditor',
  'createSlatePlugin',
  'toPlatePlugin',
  // toReactPlugin remains shipped in AX-W6-W7 (Cut 1) and retires in AX-W9-W10 (Cut 2).
  'usePlateEditor',
]);

const RETIRED_MEMBER_BAGS = new Set(['api', 'read', 'tf', 'update']);
const RETIRED_DESTRUCTURED_EDITOR_BAGS = new Set(['api', 'tf']);
const RETIRED_TX_BAGS = new Set(['marks', 'nodes', 'selection']);
const RETIRED_GETTER_METHODS = new Set(['getApi', 'getTransforms']);

const EDITOR_RECEIVER_RE = /^(?:editor|[a-z][A-Za-z0-9]*Editor)$/u;
const EDITOR_REF_RECEIVER_RE = /^(?:editor|[a-z][A-Za-z0-9]*Editor)Ref$/u;
const EDITOR_CALL_CALLEE_RE =
  /^(?:use(?:Create|Plate)?Editor(?:Ref)?|create(?:Plate|Slate)?Editor)$/u;
const TX_RECEIVER_RE = /^(?:tx|[a-z][A-Za-z0-9]*Tx)$/u;

const RECEIVER_CORE_SRC =
  '(?:[A-Za-z_$][\\w$]*\\.)?(?:(?:use(?:Create|Plate)?Editor(?:Ref)?|create(?:Plate|Slate)?Editor)\\s*\\([^)]*\\)|(?:editor|[a-z][A-Za-z0-9]*Editor)(?:Ref(?:!|\\?)?\\.current)?)';
const RECEIVER_SRC = `(?:\\(\\s*${RECEIVER_CORE_SRC}\\s+as\\s+[^)]+\\)|${RECEIVER_CORE_SRC})!?`;
const TX_SRC = '(?:[A-Za-z_$][\\w$]*\\.)?(?:tx|[a-z][A-Za-z0-9]*Tx)!?';
const MEMBER_SRC = '([A-Za-z_$][\\w$]*|\\*|\\{[^}]+\\}|<[^>\\r\\n`]+>)';

// Matches editor.api.x, editor?.api.x, editor!.api.x, (editor as any).api.x,
// editor.update.<mark>.toggle(), editor.api[name], editor['api'].x,
// useEditor().api.x, editorRef.current.api.x, etc.
const FALLBACK_BAG_ACCESS_RE = new RegExp(
  `(?<![\\w$])${RECEIVER_SRC}(?:\\??\\.(api|tf|read|update)|\\??\\.?\\[\\s*['"](api|tf|read|update)['"]\\s*\\])(?:\\??\\.${MEMBER_SRC}|\\??\\.?\\[)`,
  'gu'
);
const FALLBACK_UPDATE_OPEN_RE = new RegExp(
  `(?<![\\w$])${RECEIVER_SRC}\\??\\.update\\s*\\(`,
  'gu'
);
const UPDATE_CHAIN_TAIL_RE = new RegExp(
  `^\\s*(?:\\??\\.${MEMBER_SRC}|\\??\\.?\\[)`,
  'u'
);
// Matches tx.nodes.x, tx?.nodes.x, tx!.nodes.x, tx.nodes.*, tx.nodes.<op>,
// tx.marks.{add,remove,toggle}, tx.nodes[name], tx['nodes'], etc.
const FALLBACK_TX_BAG_RE = new RegExp(
  `(?<![\\w$])${TX_SRC}(?:\\??\\.(nodes|marks|selection)(?:\\??\\.${MEMBER_SRC}|\\??\\.?\\[)|\\??\\.?\\[\\s*['"](nodes|marks|selection)['"]\\s*\\])`,
  'gu'
);
const FALLBACK_GETTER_RE = new RegExp(
  `(?<![\\w$])${RECEIVER_SRC}(?:\\??\\.(getApi|getTransforms)|\\??\\.?\\[\\s*['"](getApi|getTransforms)['"]\\s*\\])(?:\\s*<(?:[^<>\\r\\n\`]|<[^<>\\r\\n\`]*>)+>)?\\s*(?:\\??\\.)?\\(`,
  'gu'
);
const FALLBACK_DESTRUCTURE_EDITOR_RE = new RegExp(
  `\\{([^}]*)\\}\\s*=\\s*${RECEIVER_SRC}(?![\\w$])`,
  'gu'
);
const FALLBACK_DESTRUCTURE_TX_RE = new RegExp(
  `\\{([^}]*)\\}\\s*=\\s*${TX_SRC}(?![\\w$])`,
  'gu'
);
const RETIRED_SYMBOL_WORD_RE = new RegExp(
  `\\b(${[...RETIRED_SYMBOLS].sort().join('|')})\\b`,
  'gu'
);

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const toPosix = (p) => p.split(path.sep).join('/');

function collectTargetFiles(root) {
  const results = [];

  const walkDocs = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareStrings(a.name, b.name)
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DOC_DIRS.has(entry.name)) walkDocs(full);
      } else if (
        entry.isFile() &&
        /\.(?:md|mdx)$/u.test(entry.name) &&
        !entry.name.endsWith('.cn.mdx') &&
        !entry.name.endsWith('.cn.md')
      ) {
        results.push(toPosix(path.relative(root, full)));
      }
    }
  };

  const walkSkills = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      compareStrings(a.name, b.name)
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSkills(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(toPosix(path.relative(root, full)));
      }
    }
  };

  walkDocs(path.join(root, 'content/docs'));
  walkSkills(path.join(root, 'skills/plate'));
  return results.sort(compareStrings);
}

export function splitMarkdownDocument(source) {
  const rawLines = source.split(/\r?\n/u);
  let startIndex = 0;
  if (rawLines[0] === '---') {
    const closeIndex = rawLines.indexOf('---', 1);
    if (closeIndex !== -1) startIndex = closeIndex + 1;
  }

  const fences = [];
  const proseLines = [];
  let open = null;

  const pushFence = (entry) => {
    const code = entry.lines.join('\n');
    const isDiff = entry.lang === 'diff';
    const metaInfo = parseFenceMeta(entry.meta);
    const isLegacy =
      !isDiff &&
      CODE_FENCE_LANGS.has(entry.lang) &&
      isLegacyCodeFence(entry.meta, code);
    fences.push({
      code,
      exempt: isDiff || isLegacy,
      isDiff,
      isLegacy,
      isLegacyByComment:
        isLegacy && !metaInfo.isLegacy && hasLegacyFirstLineComment(code),
      lang: entry.lang,
      meta: entry.meta,
      openLine: entry.openLine,
      startLine: entry.startLine,
    });
  };

  for (let i = startIndex; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (open) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line);
      if (
        closeMatch &&
        closeMatch[1].startsWith(open.char) &&
        closeMatch[1].length >= open.len
      ) {
        pushFence(open);
        open = null;
      } else {
        open.lines.push(line);
      }
      continue;
    }

    const openMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u.exec(line);
    if (
      openMatch &&
      (!openMatch[1].startsWith('`') || !openMatch[2].includes('`'))
    ) {
      const info = openMatch[2].trim();
      const firstSpace = info.search(/\s/u);
      const lang = (
        firstSpace === -1 ? info : info.slice(0, firstSpace)
      ).toLowerCase();
      const meta = firstSpace === -1 ? '' : info.slice(firstSpace + 1).trim();
      open = {
        char: openMatch[1][0],
        lang,
        len: openMatch[1].length,
        lines: [],
        meta,
        openLine: i + 1,
        startLine: i + 2,
      };
      continue;
    }

    proseLines.push({ line: i + 1, text: line });
  }

  if (open) pushFence(open);

  return { fences, proseLines, rawLines };
}

function unwrapExpr(expr) {
  let current = expr;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isSatisfiesExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function isEditorRefReceiver(expr) {
  const current = unwrapExpr(expr);
  if (!current) return false;
  if (ts.isIdentifier(current)) {
    return EDITOR_REF_RECEIVER_RE.test(current.text);
  }
  if (ts.isPropertyAccessExpression(current)) {
    return EDITOR_REF_RECEIVER_RE.test(current.name.text);
  }
  return false;
}

function isEditorReceiver(expr) {
  const current = unwrapExpr(expr);
  if (!current) return false;
  if (ts.isIdentifier(current)) {
    return EDITOR_RECEIVER_RE.test(current.text);
  }
  if (ts.isPropertyAccessExpression(current)) {
    if (EDITOR_RECEIVER_RE.test(current.name.text)) return true;
    if (current.name.text === 'current') {
      return isEditorRefReceiver(current.expression);
    }
    return false;
  }
  if (ts.isCallExpression(current)) {
    const callee = unwrapExpr(current.expression);
    if (ts.isIdentifier(callee)) {
      return EDITOR_CALL_CALLEE_RE.test(callee.text);
    }
    if (ts.isPropertyAccessExpression(callee)) {
      return EDITOR_CALL_CALLEE_RE.test(callee.name.text);
    }
  }
  return false;
}

function isTxReceiver(expr) {
  const current = unwrapExpr(expr);
  if (!current) return false;
  if (ts.isIdentifier(current)) {
    return TX_RECEIVER_RE.test(current.text);
  }
  if (ts.isPropertyAccessExpression(current)) {
    return TX_RECEIVER_RE.test(current.name.text);
  }
  return false;
}

function extractAccessedKey(node) {
  const current = unwrapExpr(node);
  if (!current) return null;
  if (ts.isPropertyAccessExpression(current)) {
    return { base: current.expression, key: current.name.text };
  }
  if (ts.isElementAccessExpression(current)) {
    const arg = unwrapExpr(current.argumentExpression);
    if (
      arg &&
      (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
    ) {
      return { base: current.expression, key: arg.text };
    }
    return { base: current.expression, key: null };
  }
  return null;
}

function bindingPropertyName(elem) {
  if (elem.propertyName) {
    if (
      ts.isIdentifier(elem.propertyName) ||
      ts.isStringLiteral(elem.propertyName)
    ) {
      return elem.propertyName.text;
    }
    return null;
  }
  return ts.isIdentifier(elem.name) ? elem.name.text : null;
}

const K = ts.SyntaxKind;
const NON_REF_PARENT_KINDS = new Set([
  K.ExportSpecifier,
  K.ImportClause,
  K.ImportSpecifier,
  K.JsxClosingElement,
  K.NamespaceExport,
  K.NamespaceImport,
]);

function isRetiredSymbolReference(node) {
  const { parent } = node;
  if (!parent || NON_REF_PARENT_KINDS.has(parent.kind)) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return false;
  }
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isJsxAttribute(parent)) &&
    parent.name === node
  ) {
    return false;
  }
  return true;
}

function makeFinding(rule, file, line, pattern, lineText) {
  const identity = `${pattern} | ${lineText.trim()}`;
  return {
    file,
    identity,
    line,
    pattern,
    rule,
  };
}

function findMatchingParen(text, openIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function scanUpdateChains(lineText, lineNum, pushUnique, memberRule) {
  for (const match of lineText.matchAll(FALLBACK_UPDATE_OPEN_RE)) {
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findMatchingParen(lineText, openIndex);
    if (closeIndex === -1) continue;
    const argsText = lineText.slice(openIndex + 1, closeIndex);
    if (argsText.includes('=>') || /\bfunction\b/u.test(argsText)) continue;
    const tailMatch = UPDATE_CHAIN_TAIL_RE.exec(lineText.slice(closeIndex + 1));
    if (!tailMatch) continue;
    const member = tailMatch[1] ?? '[computed]';
    pushUnique(memberRule, lineNum, `editor.update().${member}`);
  }
}

function scanTextPatterns(lineText, lineNum, pushUnique, ruleNames) {
  for (const match of lineText.matchAll(FALLBACK_BAG_ACCESS_RE)) {
    const bag = match[1] ?? match[2];
    const member = match[3] ?? '[computed]';
    pushUnique(ruleNames.member, lineNum, `editor.${bag}.${member}`);
  }
  scanUpdateChains(lineText, lineNum, pushUnique, ruleNames.member);
  for (const match of lineText.matchAll(FALLBACK_TX_BAG_RE)) {
    const dotBag = match[1];
    const bracketBag = match[3];
    if (dotBag) {
      const member = match[2] ?? '[computed]';
      pushUnique(ruleNames.member, lineNum, `tx.${dotBag}.${member}`);
    } else if (bracketBag) {
      pushUnique(ruleNames.member, lineNum, `tx.${bracketBag}`);
    }
  }
  for (const match of lineText.matchAll(FALLBACK_DESTRUCTURE_EDITOR_RE)) {
    for (const bagMatch of match[1].matchAll(/\b(api|tf)\b/gu)) {
      pushUnique(ruleNames.member, lineNum, `editor.${bagMatch[1]}`);
    }
  }
  for (const match of lineText.matchAll(FALLBACK_DESTRUCTURE_TX_RE)) {
    for (const bagMatch of match[1].matchAll(/\b(nodes|marks|selection)\b/gu)) {
      pushUnique(ruleNames.member, lineNum, `tx.${bagMatch[1]}`);
    }
  }
  for (const match of lineText.matchAll(FALLBACK_GETTER_RE)) {
    const getter = match[1] ?? match[2];
    pushUnique(ruleNames.getter, lineNum, `editor.${getter}()`);
  }
}

function scanUnparseableCodeFallback(file, code, startLine, rawLines) {
  const findings = [];
  const seen = new Set();
  const lines = code.split(/\r?\n/u);

  const pushUnique = (rule, lineNum, pattern) => {
    const key = `${rule}:${lineNum}:${pattern}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(
      makeFinding(rule, file, lineNum, pattern, rawLines[lineNum - 1] ?? '')
    );
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i];
    if (/^\s*\/\//u.test(lineText)) continue;
    const lineNum = startLine + i;

    scanTextPatterns(lineText, lineNum, pushUnique, {
      getter: 'retired-receiver-getter',
      member: 'retired-receiver-member',
    });
    for (const match of lineText.matchAll(RETIRED_SYMBOL_WORD_RE)) {
      pushUnique('retired-symbol', lineNum, match[1]);
    }
  }
  return findings;
}

function scanCodeFenceAst(file, fence, rawLines) {
  const sf = ts.createSourceFile(
    `${file}#L${fence.startLine}.tsx`,
    fence.code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );

  if (sf.parseDiagnostics.length > 0) {
    return scanUnparseableCodeFallback(
      file,
      fence.code,
      fence.startLine,
      rawLines
    );
  }

  const findings = [];
  const seen = new Set();
  const record = (rule, node, pattern) => {
    const lineNum =
      fence.startLine +
      sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
    const key = `${rule}:${lineNum}:${pattern}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(
      makeFinding(rule, file, lineNum, pattern, rawLines[lineNum - 1] ?? '')
    );
  };

  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.importClause?.namedBindings &&
      ts.isNamedImports(stmt.importClause.namedBindings)
    ) {
      for (const elem of stmt.importClause.namedBindings.elements) {
        const imported = elem.propertyName
          ? elem.propertyName.text
          : elem.name.text;
        if (RETIRED_SYMBOLS.has(imported)) {
          record('retired-symbol', elem, imported);
        }
      }
    }
  }

  const visit = (node) => {
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const outer = extractAccessedKey(node);
      const inner = outer ? extractAccessedKey(outer.base) : null;

      // 1. editor.{api,tf,read,update}.<member> / editor['api'].x / editor?.api.x
      //    / useEditor().api.x / editorRef.current.api.x
      if (
        inner?.key &&
        RETIRED_MEMBER_BAGS.has(inner.key) &&
        isEditorReceiver(inner.base)
      ) {
        const member = outer.key ?? '[computed]';
        record(
          'retired-receiver-member',
          node,
          `editor.${inner.key}.${member}`
        );
      }

      // 2. editor.update(policy).value.* (property access chained off editor.update(...))
      //    Allow reading the return value of callback form editor.update((tx) => ...).
      const baseExpr = outer ? unwrapExpr(outer.base) : null;
      if (baseExpr && ts.isCallExpression(baseExpr)) {
        const callTarget = extractAccessedKey(baseExpr.expression);
        if (callTarget?.key === 'update' && isEditorReceiver(callTarget.base)) {
          const hasCallbackArg = baseExpr.arguments.some((arg) => {
            const unwrapped = unwrapExpr(arg);
            return Boolean(
              unwrapped &&
              (ts.isArrowFunction(unwrapped) ||
                ts.isFunctionExpression(unwrapped))
            );
          });
          if (!hasCallbackArg) {
            const member = outer.key ?? '[computed]';
            record(
              'retired-receiver-member',
              node,
              `editor.update().${member}`
            );
          }
        }
      }

      // 3. tx.{nodes,marks,selection}.* / tx['nodes'] / tx?.nodes.*
      if (
        outer?.key &&
        RETIRED_TX_BAGS.has(outer.key) &&
        isTxReceiver(outer.base)
      ) {
        const parentIsAccess =
          (ts.isPropertyAccessExpression(node.parent) ||
            ts.isElementAccessExpression(node.parent)) &&
          node.parent.expression === node;
        if (parentIsAccess) {
          const parentOuter = extractAccessedKey(node.parent);
          const member = parentOuter?.key ?? '[computed]';
          record(
            'retired-receiver-member',
            node.parent,
            `tx.${outer.key}.${member}`
          );
        } else {
          record('retired-receiver-member', node, `tx.${outer.key}`);
        }
      }

      // 4. editor.getApi(...) / editor.getTransforms(...)
      if (
        outer?.key &&
        RETIRED_GETTER_METHODS.has(outer.key) &&
        isEditorReceiver(outer.base)
      ) {
        record('retired-receiver-getter', node, `editor.${outer.key}()`);
      }
    }

    // 5. Destructured bags: const { api, tf } = editor / const { nodes, marks, selection } = tx
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer
    ) {
      if (isEditorReceiver(node.initializer)) {
        for (const elem of node.name.elements) {
          const prop = bindingPropertyName(elem);
          if (prop && RETIRED_DESTRUCTURED_EDITOR_BAGS.has(prop)) {
            record('retired-receiver-member', elem, `editor.${prop}`);
          }
        }
      } else if (isTxReceiver(node.initializer)) {
        for (const elem of node.name.elements) {
          const prop = bindingPropertyName(elem);
          if (prop && RETIRED_TX_BAGS.has(prop)) {
            record('retired-receiver-member', elem, `tx.${prop}`);
          }
        }
      }
    }

    // 6. Retired symbol reference or JSX element
    if (
      ts.isIdentifier(node) &&
      RETIRED_SYMBOLS.has(node.text) &&
      isRetiredSymbolReference(node)
    ) {
      record('retired-symbol', node, node.text);
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return findings;
}

function maskComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/gu, (m) => m.replace(/[^\n]/gu, ' '))
    .replace(/\{\/\*[\s\S]*?\*\/\}/gu, (m) => m.replace(/[^\n]/gu, ' '));
}

function extractInlineCodeSpans(lineText) {
  const spans = [];
  let i = 0;
  while (i < lineText.length) {
    if (lineText[i] !== '`') {
      i += 1;
      continue;
    }
    let ticks = 0;
    while (i + ticks < lineText.length && lineText[i + ticks] === '`') {
      ticks += 1;
    }
    const contentStart = i + ticks;
    let j = contentStart;
    let foundClose = -1;
    while (j < lineText.length) {
      if (lineText[j] === '`') {
        let closeTicks = 0;
        while (
          j + closeTicks < lineText.length &&
          lineText[j + closeTicks] === '`'
        ) {
          closeTicks += 1;
        }
        if (closeTicks === ticks) {
          foundClose = j;
          break;
        }
        j += closeTicks;
        continue;
      }
      j += 1;
    }
    if (foundClose !== -1) {
      spans.push(lineText.slice(contentStart, foundClose).trim());
      i = foundClose + ticks;
    } else {
      i = contentStart;
    }
  }
  return spans;
}

function scanProseInlineBackticks(file, proseLines, rawLines) {
  const findings = [];
  const seen = new Set();
  const maskedText = maskComments(rawLines.join('\n'));
  const maskedLines = maskedText.split('\n');

  const pushUnique = (rule, lineNum, pattern) => {
    const key = `${rule}:${lineNum}:${pattern}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(
      makeFinding(rule, file, lineNum, pattern, rawLines[lineNum - 1] ?? '')
    );
  };

  for (const { line } of proseLines) {
    const maskedLine = maskedLines[line - 1] ?? '';
    scanTextPatterns(maskedLine, line, pushUnique, {
      getter: 'inline-retired-api',
      member: 'inline-retired-api',
    });
    const spans = extractInlineCodeSpans(maskedLine);
    for (const span of spans) {
      for (const match of span.matchAll(RETIRED_SYMBOL_WORD_RE)) {
        pushUnique('inline-retired-api', line, match[1]);
      }
    }
  }

  return findings;
}

export function scanDocumentForRetiredApi(
  file,
  source,
  { includeLegacyFences = false } = {}
) {
  const { fences, proseLines, rawLines } = splitMarkdownDocument(source);
  const findings = [];

  for (const fence of fences) {
    if (fence.isDiff) continue;
    if (!CODE_FENCE_LANGS.has(fence.lang)) continue;
    if (fence.isLegacy) {
      if (includeLegacyFences) {
        const openLineText = rawLines[fence.openLine - 1] ?? '';
        const firstCodeLine = fence.code
          .split(/\r?\n/u)
          .find((l) => l.trim().length > 0);
        const identity =
          fence.isLegacyByComment && firstCodeLine
            ? `${openLineText.trim()} | ${firstCodeLine.trim()}`
            : openLineText.trim();
        findings.push({
          file,
          identity,
          line: fence.openLine,
          pattern: 'legacy-fence',
          rule: 'legacy-fence',
        });
      }
      continue;
    }
    findings.push(...scanCodeFenceAst(file, fence, rawLines));
  }

  findings.push(...scanProseInlineBackticks(file, proseLines, rawLines));
  return findings;
}

export function groupRetiredFindings(findings) {
  const emptyRules = Object.fromEntries(
    RETIRED_API_RULES.map((rule) => [rule, {}])
  );
  return {
    ...emptyRules,
    ...groupFindings(findings),
  };
}

export function checkRetiredApiTeaching({ root = DEFAULT_ROOT } = {}) {
  const startedAt = performance.now();
  const resolvedRoot = path.resolve(root);
  const files = collectTargetFiles(resolvedRoot);
  const findings = [];

  for (const relFile of files) {
    const source = readFileSync(path.join(resolvedRoot, relFile), 'utf-8');
    findings.push(
      ...scanDocumentForRetiredApi(relFile, source, {
        includeLegacyFences: true,
      })
    );
  }

  const grouped = groupRetiredFindings(findings);
  const legacyCount = findings.filter((f) => f.rule === 'legacy-fence').length;
  return {
    elapsedMs: Math.round(performance.now() - startedAt),
    fileCount: files.length,
    findings,
    grouped,
    legacyCount,
  };
}

export function runRetiredApiTeaching({
  base,
  mode = 'check',
  root = DEFAULT_ROOT,
} = {}) {
  const result = checkRetiredApiTeaching({ root });
  if (mode === 'init') {
    mkdirSync(path.dirname(path.join(root, BASELINE_PATH)), {
      recursive: true,
    });
  }
  const exitCode = enforceBaseline({
    base,
    file: BASELINE_PATH,
    found: result.grouped,
    lowerCommand: 'node tooling/scripts/check-retired-api-teaching.mjs --lower',
    mode,
    newFindingsHelp:
      'Replace each newly flagged retired Plate API in docs or skills (and never grow legacy-fence exemptions or retired-api-teaching-baseline.json).',
    root,
    rules: RETIRED_API_RULES,
  });
  return { exitCode, result };
}

function main(argv = process.argv.slice(2)) {
  const noBaseline = argv.includes('--no-baseline');
  const json = argv.includes('--json');
  const mode = argv.includes('--init')
    ? 'init'
    : argv.includes('--lower')
      ? 'lower'
      : argv.includes('--light')
        ? 'light'
        : 'check';

  if (json || noBaseline) {
    const result = checkRetiredApiTeaching({ root: DEFAULT_ROOT });
    const summaryLine = `[retired-api-teaching] files=${result.fileCount} findings=${result.findings.length} legacy=${result.legacyCount} elapsed=${result.elapsedMs}ms`;

    if (json) {
      console.info(
        JSON.stringify(
          {
            elapsedMs: result.elapsedMs,
            fileCount: result.fileCount,
            findings: result.findings.length,
            legacyCount: result.legacyCount,
          },
          null,
          2
        )
      );
      return result.findings.length === 0 ? 0 : 1;
    }

    console.info(summaryLine);
    if (result.findings.length > 0) {
      for (const f of result.findings.slice(0, 60)) {
        console.error(`  [${f.rule}] ${f.file}:${f.line}: ${f.identity}`);
      }
      console.error(
        `[retired-api-teaching] failed with ${result.findings.length} finding(s) (--no-baseline).`
      );
      return 1;
    }
    console.info(
      '[retired-api-teaching] passed with 0 findings (--no-baseline).'
    );
    return 0;
  }

  const { exitCode, result } = runRetiredApiTeaching({
    mode,
    root: DEFAULT_ROOT,
  });
  console.info(
    `[retired-api-teaching] files=${result.fileCount} findings=${result.findings.length} legacy=${result.legacyCount} elapsed=${result.elapsedMs}ms`
  );
  return exitCode;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main();
}
