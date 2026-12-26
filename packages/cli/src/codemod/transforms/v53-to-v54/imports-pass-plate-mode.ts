import { type AstNode, isAstNode, unwrapTsExpr, walkAst } from '../../ast';
import { getImportedName } from '../../imports';
import {
  V53_PLATE_ROOT_PROPS,
  V53_REACT_SIGNAL_IMPORTS,
  V54_PLATE_ONLY_PROPS,
} from '../v53-to-v54-classification';
import { isLegacyScopedSpecifier } from './imports-pass-reexports';

const V54_SHELL_SIGNAL_IMPORTS = new Set([
  'EditorController',
  'EditorControllerProps',
  'EditorProvider',
  'EditorProviderProps',
  'EditorRoot',
  'EditorRootProps',
]);

const EDITABLE_VIEW_IMPORT_NAMES = new Set([
  'EditorContent',
  'EditorView',
  'PlateContent',
  'PlateView',
]);

const HTML_TAG_RE = /^[a-z]/;
const NATIVE_CONTROL_TAG_RE = /^(?:a|button|input|label|select|textarea)$/;

const EDITOR_SURFACE_DESCENDANT_NAMES = new Set([
  'Editor',
  'EditorContainer',
  'EditorContent',
  'PlateContent',
  'PlateView',
]);

const KNOWN_CONTROL_CHILD_RE =
  /(?:Toolbar|Bar|Control|Controls|Menu|Button|Popover|Panel|Sidebar|Header|Footer|Status|Probe|Reader|Counter|Trigger|Toggle|Badge|Icon|Picker|Select|Input|Dialog|Modal|Tooltip)$/;

const jsxElementName = (node: AstNode): string | null => {
  if (node.type !== 'JSXOpeningElement' || !isAstNode(node.name)) return null;
  if (
    node.name.type === 'JSXIdentifier' &&
    typeof node.name.name === 'string'
  ) {
    return node.name.name;
  }
  return null;
};

const hasEditorSurfaceDescendant = (root: AstNode): boolean => {
  let found = false;
  walkAst(root, (desc) => {
    if (found || desc === root) return;
    if (desc.type === 'JSXElement' && isAstNode(desc.openingElement)) {
      const name = jsxElementName(desc.openingElement);
      if (
        name &&
        (EDITOR_SURFACE_DESCENDANT_NAMES.has(name) || name.endsWith('Editor'))
      ) {
        found = true;
      }
    }
  });
  return found;
};

export const collectUnboundReferencedIdentifiers = (
  program: AstNode,
  topLevelBound: ReadonlySet<string>
): Set<string> => {
  const unbound = new Set<string>();
  walkAst(program, (node, walk) => {
    if (node.type !== 'Identifier' || typeof node.name !== 'string') return;
    const { name } = node;
    if (topLevelBound.has(name) || walk.isShadowed(name)) return;
    const { parent } = walk;
    if (!parent) return;
    if (
      parent.type === 'ImportSpecifier' ||
      parent.type === 'ImportDefaultSpecifier' ||
      parent.type === 'ImportNamespaceSpecifier' ||
      parent.type === 'ExportSpecifier' ||
      parent.type === 'LabeledStatement' ||
      parent.type === 'BreakStatement' ||
      parent.type === 'ContinueStatement' ||
      parent.type === 'JSXAttribute' ||
      parent.type === 'TSParameterProperty'
    ) {
      return;
    }
    if (
      (parent.type === 'MemberExpression' ||
        parent.type === 'OptionalMemberExpression') &&
      !parent.computed &&
      parent.property === node
    ) {
      return;
    }
    if (
      (parent.type === 'ObjectProperty' ||
        parent.type === 'ObjectMethod' ||
        parent.type === 'ClassProperty' ||
        parent.type === 'PropertyDefinition' ||
        parent.type === 'ClassMethod' ||
        parent.type === 'MethodDefinition' ||
        parent.type === 'TSPropertySignature' ||
        parent.type === 'TSMethodSignature') &&
      !parent.computed &&
      parent.key === node &&
      !(parent.type === 'ObjectProperty' && parent.shorthand)
    ) {
      return;
    }
    if (
      (parent.type === 'VariableDeclarator' ||
        parent.type === 'FunctionDeclaration' ||
        parent.type === 'FunctionExpression' ||
        parent.type === 'ClassDeclaration' ||
        parent.type === 'ClassExpression' ||
        parent.type === 'TSTypeAliasDeclaration' ||
        parent.type === 'TSInterfaceDeclaration' ||
        parent.type === 'TSEnumDeclaration' ||
        parent.type === 'TSEnumMember' ||
        parent.type === 'TSModuleDeclaration' ||
        parent.type === 'TSDeclareFunction' ||
        parent.type === 'TSImportEqualsDeclaration') &&
      parent.id === node
    ) {
      return;
    }
    if (parent.type === 'TSQualifiedName' && parent.right === node) {
      return;
    }
    unbound.add(name);
  });
  return unbound;
};

const inspectControlExpression = (
  expr: AstNode,
  insideHtml: boolean
): { ok: boolean; sawControl: boolean } => {
  const unwrapped = unwrapTsExpr(expr);
  if (!unwrapped) return { ok: false, sawControl: false };
  if (
    unwrapped.type === 'JSXEmptyExpression' ||
    unwrapped.type === 'NullLiteral' ||
    (unwrapped.type === 'BooleanLiteral' && unwrapped.value === false) ||
    (unwrapped.type === 'Identifier' && unwrapped.name === 'undefined')
  ) {
    return { ok: true, sawControl: false };
  }
  if (unwrapped.type === 'JSXElement' || unwrapped.type === 'JSXFragment') {
    return inspectControlChildren([unwrapped], insideHtml);
  }
  if (
    unwrapped.type === 'LogicalExpression' &&
    unwrapped.operator === '&&' &&
    isAstNode(unwrapped.right)
  ) {
    return inspectControlExpression(unwrapped.right, insideHtml);
  }
  if (
    unwrapped.type === 'ConditionalExpression' &&
    isAstNode(unwrapped.consequent) &&
    isAstNode(unwrapped.alternate)
  ) {
    const left = inspectControlExpression(unwrapped.consequent, insideHtml);
    if (!left.ok) return { ok: false, sawControl: false };
    const right = inspectControlExpression(unwrapped.alternate, insideHtml);
    if (!right.ok) return { ok: false, sawControl: false };
    return { ok: true, sawControl: left.sawControl || right.sawControl };
  }
  return { ok: false, sawControl: false };
};

const inspectControlChildren = (
  children: readonly AstNode[],
  insideHtml = false
): { ok: boolean; sawControl: boolean } => {
  let sawControl = false;
  for (const ch of children) {
    if (ch.type === 'JSXText' && typeof ch.value === 'string') {
      if (ch.value.trim() === '' || insideHtml) {
        continue;
      }
      return { ok: false, sawControl: false };
    }
    if (ch.type === 'JSXExpressionContainer' && isAstNode(ch.expression)) {
      const sub = inspectControlExpression(ch.expression, insideHtml);
      if (!sub.ok) return { ok: false, sawControl: false };
      if (sub.sawControl) sawControl = true;
      continue;
    }
    if (ch.type === 'JSXFragment') {
      const sub = inspectControlChildren(
        (ch.children as AstNode[]) ?? [],
        insideHtml
      );
      if (!sub.ok) return { ok: false, sawControl: false };
      if (sub.sawControl) sawControl = true;
      continue;
    }
    if (ch.type === 'JSXElement' && isAstNode(ch.openingElement)) {
      const chName = jsxElementName(ch.openingElement);
      if (!chName) return { ok: false, sawControl: false };
      if (NATIVE_CONTROL_TAG_RE.test(chName)) {
        if (hasEditorSurfaceDescendant(ch)) {
          return { ok: false, sawControl: false };
        }
        sawControl = true;
        continue;
      }
      if (HTML_TAG_RE.test(chName)) {
        const sub = inspectControlChildren(
          (ch.children as AstNode[]) ?? [],
          true
        );
        if (!sub.ok) return { ok: false, sawControl: false };
        if (sub.sawControl) sawControl = true;
        continue;
      }
      if (chName.endsWith('Provider')) {
        const sub = inspectControlChildren(
          (ch.children as AstNode[]) ?? [],
          insideHtml
        );
        if (!sub.ok) return { ok: false, sawControl: false };
        if (sub.sawControl) sawControl = true;
        continue;
      }
      if (KNOWN_CONTROL_CHILD_RE.test(chName)) {
        if (hasEditorSurfaceDescendant(ch)) {
          return { ok: false, sawControl: false };
        }
        sawControl = true;
        continue;
      }
    }
    return { ok: false, sawControl: false };
  }
  return { ok: true, sawControl };
};

export const classifyReactPlateImport = (
  program: AstNode,
  body: readonly AstNode[]
): 'ambiguous' | 'v53' | 'v54' => {
  const plateLocalNames = new Set<string>();
  let hasV53Import = false;
  let hasV54Import = false;
  const editableViewLocalNames = new Set<string>([
    'EditorContent',
    'PlateContent',
    'PlateView',
  ]);

  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const mod = String((stmt.source as AstNode).value);
    if (isLegacyScopedSpecifier(mod)) {
      hasV53Import = true;
      for (const spec of (stmt.specifiers as AstNode[]) ?? []) {
        if (spec.type !== 'ImportSpecifier') continue;
        const name = getImportedName(spec.imported as AstNode);
        if (EDITABLE_VIEW_IMPORT_NAMES.has(name)) {
          editableViewLocalNames.add(String((spec.local as AstNode).name));
        }
      }
      continue;
    }
    if (mod !== 'platejs' && mod !== 'platejs/react') continue;
    for (const spec of (stmt.specifiers as AstNode[]) ?? []) {
      if (spec.type !== 'ImportSpecifier') continue;
      const name = getImportedName(spec.imported as AstNode);
      if (V53_REACT_SIGNAL_IMPORTS.has(name)) hasV53Import = true;
      if (mod === 'platejs/react') {
        if (name === 'Plate') {
          plateLocalNames.add(String((spec.local as AstNode).name));
        }
        if (V54_SHELL_SIGNAL_IMPORTS.has(name)) hasV54Import = true;
        if (EDITABLE_VIEW_IMPORT_NAMES.has(name)) {
          editableViewLocalNames.add(String((spec.local as AstNode).name));
        }
      }
    }
  }

  let sawJsx = false;
  let jsxHasV53Prop = false;
  let jsxAllV54 = true;
  let hasExplicitV54Prop = false;
  let wrapsEditable = false;
  let allChildrenAreControls = true;

  if (plateLocalNames.size > 0) {
    walkAst(program, (node, walk) => {
      if (node.type !== 'JSXElement' || !isAstNode(node.openingElement)) {
        return;
      }
      const open = node.openingElement;
      const tagName = jsxElementName(open);
      if (
        !tagName ||
        !plateLocalNames.has(tagName) ||
        walk.isShadowed(tagName)
      ) {
        return;
      }
      sawJsx = true;
      const attrs = (open.attributes as AstNode[]) ?? [];
      let hasEditorAttr = false;
      let hasSpread = false;
      for (const attr of attrs) {
        if (attr.type === 'JSXSpreadAttribute') {
          hasSpread = true;
          jsxAllV54 = false;
          continue;
        }
        if (
          attr.type !== 'JSXAttribute' ||
          !isAstNode(attr.name) ||
          attr.name.type !== 'JSXIdentifier' ||
          typeof attr.name.name !== 'string'
        ) {
          continue;
        }
        const propName = attr.name.name;
        if (propName === 'editor') hasEditorAttr = true;
        if (propName === 'editableRef') hasExplicitV54Prop = true;
        if (V53_PLATE_ROOT_PROPS.has(propName)) {
          jsxHasV53Prop = true;
          jsxAllV54 = false;
        } else if (!V54_PLATE_ONLY_PROPS.has(propName)) {
          jsxAllV54 = false;
        }
      }
      if (!hasEditorAttr && !hasSpread) {
        // Controller mode (<Plate>{children}</Plate>) is v53/EditorRoot, never v54 <Plate>.
        jsxHasV53Prop = true;
        jsxAllV54 = false;
      }

      walkAst(node, (desc) => {
        if (desc === node) return;
        if (desc.type === 'JSXElement' && isAstNode(desc.openingElement)) {
          const descName = jsxElementName(desc.openingElement);
          if (descName && editableViewLocalNames.has(descName)) {
            wrapsEditable = true;
          }
        }
      });
      const childCheck = inspectControlChildren(
        (node.children as AstNode[]) ?? []
      );
      if (!childCheck.ok || !childCheck.sawControl) {
        allChildrenAreControls = false;
      }
    });
  }

  if (hasV53Import || jsxHasV53Prop) return 'v53';
  if (wrapsEditable && !hasV54Import) return 'v53';
  if (hasV54Import || hasExplicitV54Prop) return 'v54';
  if (sawJsx && jsxAllV54 && allChildrenAreControls) return 'v54';
  return 'ambiguous';
};
