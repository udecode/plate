import { parse as parseBabel } from '@babel/parser';

const VOID_CHILDREN_FLEX_GAP_FIX_HINT =
  'Render {props.children} as a direct sibling outside the flex/grid gap-* or space-* pill/card chrome inside <EditorElement as="span" className="inline-block ..."> (matching dropdown-chip.tsx) so flexbox gap never adds asymmetric edge padding.';

const FLEX_OR_GRID_RE = /\b(?:inline-)?(?:flex|grid)\b/;
const NON_ZERO_GAP_RE =
  /\b(?:gap|gap-x|gap-y)-(?:px|(?:[1-9]\d*(?:\.\d+)?|0\.[1-9]\d*)|\[[^\]]+\])\b/;
const NON_ZERO_SPACE_RE =
  /\b(?:space-x|space-y)-(?:px|(?:[1-9]\d*(?:\.\d+)?|0\.[1-9]\d*)|\[[^\]]+\])\b/;

function walkBabelAst(node, visitor, fnStack = []) {
  if (!node || typeof node !== 'object') return;
  const isFn =
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression';
  if (isFn) fnStack.push(node);
  visitor(node, fnStack);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === 'string') {
          walkBabelAst(item, visitor, fnStack);
        }
      }
    } else if (value && typeof value.type === 'string') {
      walkBabelAst(value, visitor, fnStack);
    }
  }
  if (isFn) fnStack.pop();
}

function collectStringLiteralsFromNode(node, constMap, out) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'StringLiteral') {
    out.push(node.value);
    return;
  }
  if (node.type === 'TemplateLiteral') {
    for (const q of node.quasis) {
      if (q.value?.raw) out.push(q.value.raw);
    }
    for (const expr of node.expressions) {
      collectStringLiteralsFromNode(expr, constMap, out);
    }
    return;
  }
  if (node.type === 'Identifier') {
    const bound = constMap.get(node.name);
    if (bound) out.push(bound);
    return;
  }
  if (node.type === 'JSXExpressionContainer') {
    collectStringLiteralsFromNode(node.expression, constMap, out);
    return;
  }
  if (node.type === 'CallExpression') {
    for (const arg of node.arguments) {
      collectStringLiteralsFromNode(arg, constMap, out);
    }
    return;
  }
  if (node.type === 'ArrayExpression') {
    for (const elem of node.elements) {
      if (elem) collectStringLiteralsFromNode(elem, constMap, out);
    }
    return;
  }
  if (node.type === 'ConditionalExpression') {
    collectStringLiteralsFromNode(node.consequent, constMap, out);
    collectStringLiteralsFromNode(node.alternate, constMap, out);
    return;
  }
  if (node.type === 'LogicalExpression') {
    collectStringLiteralsFromNode(node.left, constMap, out);
    collectStringLiteralsFromNode(node.right, constMap, out);
    return;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    collectStringLiteralsFromNode(node.left, constMap, out);
    collectStringLiteralsFromNode(node.right, constMap, out);
  }
}

function hasFlexGapOrSpaceClasses(classText) {
  if (!classText) return false;
  if (NON_ZERO_SPACE_RE.test(classText)) return true;
  return FLEX_OR_GRID_RE.test(classText) && NON_ZERO_GAP_RE.test(classText);
}

function findChildrenKindInExpr(expr, content) {
  if (!expr) return null;
  if (
    expr.type === 'MemberExpression' &&
    !expr.computed &&
    expr.property?.type === 'Identifier' &&
    expr.property.name === 'children' &&
    expr.object?.type === 'Identifier'
  ) {
    return { kind: 'member', objectName: expr.object.name };
  }
  if (expr.type === 'Identifier' && expr.name === 'children') {
    return { kind: 'ident' };
  }
  if (expr.type === 'ConditionalExpression') {
    return (
      findChildrenKindInExpr(expr.consequent, content) ||
      findChildrenKindInExpr(expr.alternate, content)
    );
  }
  if (expr.type === 'LogicalExpression') {
    return (
      findChildrenKindInExpr(expr.right, content) ||
      findChildrenKindInExpr(expr.left, content)
    );
  }
  if (expr.type === 'JSXFragment') {
    for (const child of expr.children) {
      const hit = findChildrenKindInJsxChild(child, content);
      if (hit) return hit;
    }
  }
  return null;
}

function findChildrenKindInJsxChild(child, content) {
  if (child.type === 'JSXExpressionContainer') {
    return findChildrenKindInExpr(child.expression, content);
  }
  if (child.type === 'JSXFragment') {
    for (const nested of child.children) {
      const hit = findChildrenKindInJsxChild(nested, content);
      if (hit) return hit;
    }
  }
  return null;
}

function getParamBindingNames(fnNode) {
  const firstParam = fnNode.params?.[0];
  if (!firstParam) return { hasDestructuredChildren: false, propsName: null };
  if (firstParam.type === 'Identifier') {
    return { hasDestructuredChildren: false, propsName: firstParam.name };
  }
  if (firstParam.type === 'ObjectPattern') {
    const hasDestructuredChildren = firstParam.properties.some(
      (p) =>
        p.type === 'ObjectProperty' &&
        p.key?.type === 'Identifier' &&
        p.key.name === 'children'
    );
    return { hasDestructuredChildren, propsName: null };
  }
  return { hasDestructuredChildren: false, propsName: null };
}

function isVoidOrInlineEditorElementFn(fnNode, content) {
  const fnSource = content.slice(fnNode.start, fnNode.end);
  if (!fnSource.includes('<EditorElement')) return false;
  if (/<EditorElement\b[^>]*\bas\s*=\s*['"](?:span|sup)['"]/.test(fnSource)) {
    return true;
  }
  if (
    /contentEditable\s*[:=]\s*\{?\s*false\s*\}?/.test(fnSource) &&
    /\bIS_APPLE\b/.test(fnSource)
  ) {
    return true;
  }
  if (
    /<EditorElement\b[\s\S]{0,500}?contentEditable\s*:\s*false/.test(fnSource)
  ) {
    return true;
  }
  return false;
}

export function findVoidChildrenInFlexGapContainers(relativePath, content) {
  if (
    !content.includes('EditorElement') ||
    !content.includes('children') ||
    (!content.includes('gap-') &&
      !content.includes('space-x-') &&
      !content.includes('space-y-'))
  ) {
    return [];
  }

  let ast;
  try {
    ast = parseBabel(content, {
      plugins: ['jsx', 'typescript'],
      sourceType: 'module',
    });
  } catch {
    return [];
  }

  const constMap = new Map();
  walkBabelAst(ast, (node) => {
    if (
      node.type === 'VariableDeclarator' &&
      node.id?.type === 'Identifier' &&
      node.init
    ) {
      const parts = [];
      collectStringLiteralsFromNode(node.init, constMap, parts);
      if (parts.length > 0) {
        constMap.set(node.id.name, parts.join(' '));
      }
    }
  });

  const findings = [];
  const seenLines = new Set();

  walkBabelAst(ast, (node, fnStack) => {
    if (node.type !== 'JSXElement' || fnStack.length === 0) return;

    const classAttr = node.openingElement.attributes.find(
      (attr) =>
        attr.type === 'JSXAttribute' &&
        attr.name?.type === 'JSXIdentifier' &&
        attr.name.name === 'className'
    );
    if (!classAttr?.value) return;

    const classParts = [];
    collectStringLiteralsFromNode(classAttr.value, constMap, classParts);
    const resolvedClass = classParts.join(' ');
    if (!hasFlexGapOrSpaceClasses(resolvedClass)) return;

    let childHit = null;
    for (const child of node.children) {
      childHit = findChildrenKindInJsxChild(child, content);
      if (childHit) break;
    }
    if (!childHit) return;

    let owningFn = null;
    for (let i = fnStack.length - 1; i >= 0; i -= 1) {
      const fn = fnStack[i];
      const { hasDestructuredChildren, propsName } = getParamBindingNames(fn);
      if (childHit.kind === 'member' && propsName === childHit.objectName) {
        owningFn = fn;
        break;
      }
      if (childHit.kind === 'ident') {
        if (hasDestructuredChildren) {
          owningFn = fn;
          break;
        }
        const fnSrc = content.slice(fn.start, fn.end);
        if (
          propsName &&
          new RegExp(
            `\\bconst\\s*\\{[^}]*\\bchildren\\b[^}]*\\}\\s*=\\s*${propsName}\\b`
          ).test(fnSrc)
        ) {
          owningFn = fn;
          break;
        }
      }
    }
    if (!owningFn || !isVoidOrInlineEditorElementFn(owningFn, content)) return;

    const line = node.openingElement.loc?.start.line ?? 1;
    if (seenLines.has(line)) return;
    seenLines.add(line);

    const tagName = content.slice(
      node.openingElement.name.start,
      node.openingElement.name.end
    );
    findings.push(
      `${relativePath}:${line}: inline/void EditorElement renders void children directly inside flex/grid gap or space-* container "<${tagName}>". ${VOID_CHILDREN_FLEX_GAP_FIX_HINT}`
    );
  });

  return findings;
}
