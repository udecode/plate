import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  getPropertyName,
  isAstNode,
  unwrapTsExpr,
} from '../../ast';
import { detectQuote } from '../../imports';
import type { CodemodEdit } from '../../types';
import {
  V53_STRUCTURAL_ELEMENT_DIAGNOSTICS,
  V53_TO_V54_ELEMENT_TYPE_RENAMES,
} from '../v53-to-v54-classification';

const LEGACY_HEADING_RE = /^h([1-6])$/;
const V54_DEFINE_PLUGIN_VALID_KEYS = new Set([
  'build',
  'conflicts',
  'key',
  'options',
  'requires',
]);

export type ScheduleTodoFn = (
  node: AstNode,
  ancestors: readonly AstNode[],
  kind: 'manual' | 'warning',
  code: string,
  message: string,
  hint?: string
) => void;

export const checkLegacyPluginBuilderShape = (
  node: AstNode,
  args: readonly AstNode[],
  ancestors: readonly AstNode[],
  scheduleTodo: ScheduleTodoFn
): void => {
  const firstArg = unwrapTsExpr(args[0]);
  const pluginShapeHint =
    'In v54, definePlugin requires { key, build: ({ options }) => [...] } (valid keys: key, options, requires, conflicts, build). Move render to nodeView/markView, handlers to domEventFacet/keymap, overrideEditor to override(Command, ...), and plugin state to pluginStoreFacet.';
  if (
    firstArg?.type === 'ArrowFunctionExpression' ||
    firstArg?.type === 'FunctionExpression'
  ) {
    scheduleTodo(
      node,
      ancestors,
      'manual',
      'v53-plugin-builder-shape',
      'Legacy v53 plugin builder function argument is not supported by definePlugin in v54; port to definePlugin({ key, build: () => [...] }) with facets, nodeView, or markView.',
      pluginShapeHint
    );
    return;
  }
  if (firstArg?.type !== 'ObjectExpression') return;

  const props = (firstArg.properties as AstNode[]) ?? [];
  const invalidKeys: string[] = [];
  let hasBuild = false;
  let hasSpread = false;
  let hasOptions = false;
  let hasLegacyFunctionOptions = false;
  for (const prop of props) {
    if (prop.type === 'SpreadElement') {
      hasSpread = true;
      continue;
    }
    if (prop.type !== 'ObjectProperty' && prop.type !== 'ObjectMethod') {
      continue;
    }
    const propName = getPropertyName(prop);
    if (!propName) continue;
    if (propName === 'build') {
      hasBuild = true;
    } else if (propName === 'options') {
      hasOptions = true;
      if (
        prop.type === 'ObjectMethod' ||
        (prop.type === 'ObjectProperty' &&
          isAstNode(prop.value) &&
          (prop.value.type === 'ArrowFunctionExpression' ||
            prop.value.type === 'FunctionExpression'))
      ) {
        hasLegacyFunctionOptions = true;
      }
    } else if (!V54_DEFINE_PLUGIN_VALID_KEYS.has(propName)) {
      invalidKeys.push(propName);
    }
  }
  if (hasOptions && ((!hasBuild && !hasSpread) || hasLegacyFunctionOptions)) {
    invalidKeys.push('options');
  }
  if (!hasBuild && !hasSpread) {
    invalidKeys.push('missing build');
  }
  if (invalidKeys.length > 0) {
    scheduleTodo(
      node,
      ancestors,
      'manual',
      'v53-plugin-builder-shape',
      `Legacy v53 plugin builder config (${invalidKeys.join(', ')}) is not supported by definePlugin in v54; port to definePlugin({ key, build: () => [...] }) with facets, nodeView, or markView.`,
      pluginShapeHint
    );
  }
};

export const rewriteBaseUploadIdentifier = (
  source: string,
  node: AstNode,
  parent: AstNode | null | undefined,
  ancestors: readonly AstNode[],
  edits: CodemodEdit[]
): void => {
  if (
    !parent ||
    parent.type === 'ImportSpecifier' ||
    parent.type === 'ExportSpecifier' ||
    parent.type === 'TSTypeQuery' ||
    parent.type === 'TSTypeReference' ||
    (parent.type === 'MemberExpression' &&
      !parent.computed &&
      parent.property === node) ||
    (parent.type === 'ObjectProperty' &&
      !parent.computed &&
      parent.key === node &&
      !parent.shorthand)
  ) {
    return;
  }

  const grand = ancestors.at(-2);
  if (
    parent.type === 'MemberExpression' &&
    parent.object === node &&
    !parent.computed &&
    isAstNode(parent.property) &&
    parent.property.type === 'Identifier' &&
    parent.property.name === 'configure' &&
    grand &&
    grand.type === 'CallExpression' &&
    grand.callee === parent
  ) {
    const callArgs = (grand.arguments as AstNode[]) ?? [];
    const firstArg = callArgs[0];
    if (!firstArg) {
      edits.push({
        end: getNodeEnd(grand),
        replacement: 'configure({ dragDrop: false })',
        start: getNodeStart(parent.property),
      });
    } else if (firstArg.type === 'ObjectExpression') {
      const props = (firstArg.properties as AstNode[]) ?? [];
      const hasDragDrop = props.some(
        (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'dragDrop'
      );
      if (!hasDragDrop) {
        if (props.length === 0) {
          edits.push({
            end: getNodeEnd(firstArg),
            replacement: '{ dragDrop: false }',
            start: getNodeStart(firstArg),
          });
        } else {
          const firstPropStart = getNodeStart(props[0]);
          edits.push({
            end: firstPropStart,
            replacement: 'dragDrop: false, ',
            start: firstPropStart,
          });
        }
      }
    } else {
      const argText = source.slice(
        getNodeStart(firstArg),
        getNodeEnd(firstArg)
      );
      edits.push({
        end: getNodeEnd(firstArg),
        replacement: `{ dragDrop: false, ...${argText} }`,
        start: getNodeStart(firstArg),
      });
    }
    return;
  }

  const localName = String(node.name);
  if (
    parent.type === 'ObjectProperty' &&
    parent.shorthand &&
    parent.value === node
  ) {
    edits.push({
      end: getNodeEnd(node),
      replacement: `${localName}: ${localName}.configure({ dragDrop: false })`,
      start: getNodeStart(node),
    });
  } else {
    edits.push({
      end: getNodeEnd(node),
      replacement: `${localName}.configure({ dragDrop: false })`,
      start: getNodeStart(node),
    });
  }
};

export const rewriteLegacyElementObject = (
  source: string,
  node: AstNode,
  ancestors: readonly AstNode[],
  edits: CodemodEdit[],
  scheduleTodo: ScheduleTodoFn
): void => {
  const props = (node.properties as AstNode[]) ?? [];
  const hasChildren = props.some(
    (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'children'
  );
  if (!hasChildren) return;

  const typeProp = props.find(
    (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'type'
  );
  if (!typeProp || !isAstNode(typeProp.value)) return;
  if (typeProp.value.type !== 'StringLiteral') return;

  const rawType = String(typeProp.value.value);
  const quote = detectQuote(
    source.slice(getNodeStart(typeProp.value), getNodeEnd(typeProp.value))
  );

  const directRename = V53_TO_V54_ELEMENT_TYPE_RENAMES[rawType];
  if (directRename) {
    edits.push({
      end: getNodeEnd(typeProp.value),
      replacement: `${quote}${directRename}${quote}`,
      start: getNodeStart(typeProp.value),
    });
    return;
  }

  const headingMatch = LEGACY_HEADING_RE.exec(rawType);
  if (headingMatch) {
    const hasLevel = props.some(
      (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'level'
    );
    if (!hasLevel) {
      edits.push({
        end: getNodeEnd(typeProp),
        replacement: `${source.slice(getNodeStart(typeProp), getNodeStart(typeProp.value))}${quote}heading${quote}, level: ${headingMatch[1]}`,
        start: getNodeStart(typeProp),
      });
    }
    return;
  }

  if (rawType === 'th') {
    const hasHeader = props.some(
      (p) => p.type === 'ObjectProperty' && getPropertyName(p) === 'header'
    );
    if (!hasHeader) {
      edits.push({
        end: getNodeEnd(typeProp),
        replacement: `${source.slice(getNodeStart(typeProp), getNodeStart(typeProp.value))}${quote}tableCell${quote}, header: true`,
        start: getNodeStart(typeProp),
      });
    }
    return;
  }

  const structuralDiag = V53_STRUCTURAL_ELEMENT_DIAGNOSTICS[rawType];
  if (structuralDiag) {
    scheduleTodo(
      typeProp,
      ancestors,
      'manual',
      `v53-element-${rawType}`,
      structuralDiag
    );
  }
};
