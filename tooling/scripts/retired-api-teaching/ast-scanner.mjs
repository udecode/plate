import { createRequire } from 'node:module';

import {
  EDITOR_CALL_CALLEE_RE,
  EDITOR_RECEIVER_RE,
  EDITOR_REF_RECEIVER_RE,
  makeFinding,
  RETIRED_DESTRUCTURED_EDITOR_BAGS,
  RETIRED_GETTER_METHODS,
  RETIRED_MEMBER_BAGS,
  RETIRED_SYMBOL_WORD_RE,
  RETIRED_SYMBOLS,
  RETIRED_TX_BAGS,
  scanTextPatterns,
  TX_RECEIVER_RE,
} from './patterns.mjs';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const K = ts.SyntaxKind;
const NON_REF_PARENT_KINDS = new Set([
  K.ExportSpecifier,
  K.ImportClause,
  K.ImportSpecifier,
  K.JsxClosingElement,
  K.NamespaceExport,
  K.NamespaceImport,
]);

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

export function scanCodeFenceAst(file, fence, rawLines) {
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

      // Allow reading the return value of callback form editor.update((tx) => ...).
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

      if (
        outer?.key &&
        RETIRED_GETTER_METHODS.has(outer.key) &&
        isEditorReceiver(outer.base)
      ) {
        record('retired-receiver-getter', node, `editor.${outer.key}()`);
      }
    }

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
