import { privatePackageNamePattern } from '../../scripts/finalize-plate-declarations.mjs';
import { DISABLE_DIRECTIVE, isFunction } from './shared.mjs';

const INFERRING_METHODS = new Set(['read', 'transaction', 'update']);

const INFERRING_HOOKS = new Set([
  'useEditorSelector',
  'useElementSelector',
  'usePluginOption',
]);

const STRUCTURAL_WRAPPERS = new Set([
  'Omit',
  'Partial',
  'Pick',
  'Readonly',
  'Required',
]);

const EXCEPTION_HORIZON_DAYS = 90;

// ISO dates order correctly as text.
const isoDay = (date) => date.toISOString().slice(0, 10);

const EXCEPTION_SUFFIX =
  /--\s*\S.*;\s*expires\s+(\d{4}-\d{2}-\d{2})\s*;\s*approved\s+\S+/u;

const annotatedParams = (fn) =>
  fn.params.filter(
    (param) =>
      param.typeAnnotation ||
      (param.type === 'AssignmentPattern' && param.left.typeAnnotation) ||
      (param.type === 'RestElement' && param.typeAnnotation)
  );

// A `@ts-expect-error` on the line above proves an annotation is rejected,
// which AGENTS.md keeps as an intentional type assertion.
const isTypeRejectionAssertion = (context, node) => {
  const { text } = context.sourceCode;
  const lineStart = text.lastIndexOf('\n', node.range[0] - 1);
  const previousLineStart = text.lastIndexOf('\n', lineStart - 1);
  return text
    .slice(previousLineStart + 1, node.range[0])
    .includes('@ts-expect-error');
};

export const noAnnotatedInferredCallback = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          INFERRING_METHODS.has(callee.property.name)
            ? `.${callee.property.name}`
            : callee.type === 'Identifier' && INFERRING_HOOKS.has(callee.name)
              ? callee.name
              : null;
        if (!name) return;

        for (const argument of node.arguments) {
          if (
            !isFunction(argument) ||
            isTypeRejectionAssertion(context, argument)
          ) {
            continue;
          }
          for (const param of annotatedParams(argument)) {
            context.report({
              data: { name },
              messageId: 'annotated',
              node: param,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Callbacks passed to editor reads, updates and selector hooks infer their parameters.',
    },
    messages: {
      annotated:
        '{{name}} infers this parameter. Remove the annotation; when inference fails, fix the editor or plugin generic at its owner instead of annotating the caller.',
    },
    type: 'problem',
  },
};

export const noAsNever = {
  create(context) {
    return {
      TSAsExpression(node) {
        if (node.typeAnnotation.type !== 'TSNeverKeyword') return;
        context.report({ messageId: 'asNever', node });
      },
    };
  },
  meta: {
    docs: {
      description: 'Source widens a callee instead of casting to never.',
    },
    messages: {
      asNever:
        '`as never` silences a callee that rejects this value (baselined in this file: {{baselined}}). Widen the callee parameter, such as a runtime lookup taking the carrier `getEditorRuntimeOwner` takes, instead of casting.',
    },
    type: 'problem',
  },
};

// TypeScript's scanner tests a line comment whole and a block comment from the
// start of its last line. It reads `@ts-nocheck` only as a `//` pragma before
// the file's first token, in any case.
const SUPPRESSION_LINE = /^\/\/\/?\s*@(ts-expect-error|ts-ignore)/u;

const SUPPRESSION_BLOCK = /^(?:\/|\*)*\s*@(ts-expect-error|ts-ignore)/u;

const NOCHECK_PRAGMA = /^\/\/\/?\s*@(ts-nocheck)(?:[^\S\r\n]|:|$)/iu;

const TS_SUPPRESSION_FAST_RE = /@ts-/iu;

const LAST_LINE = /[^\n\r\u2028\u2029]*$/u;

const directiveAt = (pattern, text, start) => {
  const trimmed = text.trimStart();
  const match = pattern.exec(trimmed);
  if (!match) return null;
  const at = start + text.length - trimmed.length + trimmed.indexOf('@');
  return { directive: match[1], range: [at, at + 1 + match[1].length] };
};

const suppressionIn = (comment, leading) => {
  const [start] = comment.range;
  if (comment.type === 'Line') {
    const text = `//${comment.value}`;
    return (
      directiveAt(SUPPRESSION_LINE, text, start) ??
      (leading ? directiveAt(NOCHECK_PRAGMA, text, start) : null)
    );
  }
  if (comment.type !== 'Block') return null;
  const text = `/*${comment.value}*/`;
  const lastLine = text.search(LAST_LINE);
  return directiveAt(SUPPRESSION_BLOCK, text.slice(lastLine), start + lastLine);
};

export const noTsSuppression = {
  create(context) {
    return {
      Program(node) {
        if (!TS_SUPPRESSION_FAST_RE.test(context.sourceCode.text)) return;
        const firstToken = node.body[0]?.range[0] ?? Number.POSITIVE_INFINITY;
        for (const comment of context.sourceCode.getAllComments()) {
          const found = suppressionIn(comment, comment.range[1] <= firstToken);
          if (!found) continue;
          context.report({
            data: { directive: found.directive },
            messageId: 'suppressed',
            node: { range: found.range },
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source declares the types it is missing instead of suppressing the type error.',
    },
    messages: {
      suppressed:
        "`@{{directive}}` hides a type error instead of fixing it (baselined in this file: {{baselined}}). Declare the missing types, such as a `declare module` in a local `.d.ts` or the dependency's own types, or repair the owning API type.",
    },
    type: 'problem',
  },
};

const isStructuralEditorShape = (annotation) => {
  if (!annotation) return false;
  if (annotation.type === 'TSTypeLiteral') return true;
  if (
    annotation.type === 'TSTypeReference' &&
    annotation.typeName.type === 'Identifier' &&
    STRUCTURAL_WRAPPERS.has(annotation.typeName.name)
  ) {
    return true;
  }
  if (annotation.type === 'TSIntersectionType') {
    return annotation.types.some(isStructuralEditorShape);
  }
  return false;
};

const EDITOR_HANDLE_TYPES = new Set([
  'BaseEditor',
  'Editor',
  'EditorCoreStateView',
  'EditorStateView',
  'EditorUpdateTransaction',
  'PlateEditor',
  'ReactEditor',
]);

const editorHandleName = (annotation) => {
  if (!annotation) return null;
  if (
    annotation.type === 'TSTypeReference' &&
    annotation.typeName.type === 'Identifier' &&
    EDITOR_HANDLE_TYPES.has(annotation.typeName.name)
  ) {
    return annotation.typeName.name;
  }
  if (annotation.type === 'TSIndexedAccessType') {
    return editorHandleName(annotation.objectType);
  }
  return null;
};

export const noEditorPick = {
  create(context) {
    return {
      TSTypeReference(node) {
        if (
          node.typeName.type !== 'Identifier' ||
          node.typeName.name !== 'Pick'
        ) {
          return;
        }
        const firstArg =
          node.typeArguments?.params?.[0] ?? node.typeParameters?.params?.[0];
        const target = editorHandleName(firstArg);
        if (!target) return;
        context.report({
          data: { target },
          messageId: 'editorPick',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source accepts Editor, EditorStateView, or EditorUpdateTransaction directly instead of Pick<Editor*, ...> structural slices.',
    },
    messages: {
      editorPick:
        '`Pick<{{target}}, ...>` creates a one-off structural editor slice (baselined in this file: {{baselined}}). Accept `{{target}}`, read `editor.plugin(Plugin)`, or pass the domain value.',
    },
    type: 'problem',
  },
};

export const noOneOffEditorType = {
  create(context) {
    const check = (id, shape) => {
      if (!id.name.endsWith('Editor') || !shape) return;
      if (
        id.name === 'Editor' &&
        (context.filename.endsWith('/vnext/core/editor.ts') ||
          context.filename.endsWith('/core/editor.ts'))
      ) {
        return;
      }
      context.report({
        data: { name: id.name },
        messageId: 'oneOff',
        node: id,
      });
    };

    return {
      TSInterfaceDeclaration(node) {
        check(node.id, (node.extends ?? []).length === 0);
      },
      TSTypeAliasDeclaration(node) {
        check(node.id, isStructuralEditorShape(node.typeAnnotation));
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source uses Editor or a plugin-scoped editor instead of a one-off structural editor type.',
    },
    messages: {
      oneOff:
        '`{{name}}` is a one-off structural editor type (baselined in this file: {{baselined}}). Accept `Editor`, read `editor.plugin(Plugin)`, or pass the domain value.',
    },
    type: 'problem',
  },
};

export const noSecondName = {
  create(context) {
    const report = (node, name) =>
      context.report({ data: { name }, messageId: 'alias', node });

    return {
      ExportNamedDeclaration(node) {
        const { declaration } = node;

        if (
          declaration?.type === 'TSTypeAliasDeclaration' &&
          declaration.typeAnnotation.type === 'TSTypeReference' &&
          declaration.typeAnnotation.typeName.type === 'Identifier' &&
          !declaration.typeAnnotation.typeArguments &&
          !declaration.typeParameters &&
          declaration.typeAnnotation.typeName.name !== declaration.id.name
        ) {
          report(declaration.id, declaration.typeAnnotation.typeName.name);
        }

        if (declaration?.type === 'VariableDeclaration') {
          for (const declarator of declaration.declarations) {
            if (declarator.init?.type === 'Identifier') {
              report(declarator.id, declarator.init.name);
            }
          }
        }
      },
      Program() {
        if (!context.sourceCode.text.includes('@deprecated')) return;
        for (const comment of context.sourceCode.getAllComments()) {
          if (
            comment.type === 'Block' &&
            /@deprecated\b/u.test(comment.value)
          ) {
            report(comment, 'a deprecated export');
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'A rename moves the owner and its callers instead of keeping a second name.',
    },
    messages: {
      alias:
        'Second name for {{name}} (baselined in this file: {{baselined}}). Rename at the owner and migrate callers instead of keeping an alias, shim or @deprecated export.',
    },
    type: 'problem',
  },
};

export const noPliteJsdoc = {
  create(context) {
    return {
      Program() {
        const { text } = context.sourceCode;
        if (!text.includes('/**') || !privatePackageNamePattern.test(text)) {
          return;
        }
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type !== 'Block' || !comment.value.startsWith('*')) {
            continue;
          }
          const match = privatePackageNamePattern.exec(comment.value);
          if (!match) continue;
          const mentionStart = comment.range[0] + '/*'.length + match.index;
          context.report({
            messageId: 'named',
            node: { range: [mentionStart, mentionStart + match[0].length] },
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'JSDoc in platejs source never names Plite, because the build copies it into the published declarations.',
    },
    messages: {
      named:
        'This JSDoc names Plite (baselined in this file: {{baselined}}). The platejs build copies JSDoc into its published declarations, where `tooling/scripts/finalize-plate-declarations.mjs` refuses any Plite mention at `pnpm build`. Describe the behavior without naming the private layer.',
    },
    type: 'problem',
  },
};

const todayIso = () => isoDay(new Date());
const horizonIso = () => {
  const horizon = new Date();
  horizon.setUTCDate(horizon.getUTCDate() + EXCEPTION_HORIZON_DAYS);
  return isoDay(horizon);
};

export const exceptionFormat = {
  create(context) {
    return {
      Program() {
        const { text } = context.sourceCode;
        if (
          !text.includes('plate/') ||
          (!text.includes('oxlint-disable') && !text.includes('eslint-disable'))
        ) {
          return;
        }
        const nowDay = todayIso();
        const maxDay = horizonIso();
        for (const comment of context.sourceCode.getAllComments()) {
          const directive = DISABLE_DIRECTIVE.exec(comment.value);
          if (!directive || !/\bplate\//u.test(directive[2])) continue;

          const date = EXCEPTION_SUFFIX.exec(directive[2])?.[1];
          const expires = date && new Date(`${date}T00:00:00Z`);

          if (
            !expires ||
            Number.isNaN(expires.getTime()) ||
            isoDay(expires) !== date
          ) {
            context.report({ messageId: 'format', node: comment });
          } else if (date < nowDay) {
            context.report({
              data: { date },
              messageId: 'expired',
              node: comment,
            });
          } else if (date > maxDay) {
            context.report({
              data: { date, days: String(EXCEPTION_HORIZON_DAYS) },
              messageId: 'tooLong',
              node: comment,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'An exception to a plate/* rule names its reason, expiry date and approver.',
    },
    messages: {
      expired:
        'This plate/* exception expired on {{date}}. Fix the code, or renew it with a human approver.',
      format:
        'A plate/* exception ends with `-- <reason>; expires <YYYY-MM-DD>; approved <name>`, with a real date.',
      tooLong:
        'This plate/* exception runs to {{date}}; an exception lasts at most {{days}} days.',
    },
    type: 'problem',
  },
};

const BUILDER_CALLEES = new Set([
  'createEditor',
  'createPlatePlugin',
  'createPliteEditor',
  'createSlatePlugin',
  'createTSlatePlugin',
  'definePlugin',
]);

const BUILDER_CHAIN_METHODS = new Set([
  'configure',
  'extend',
  'extendApi',
  'extendEditorApi',
  'extendEditorTransforms',
  'extendTransforms',
  'overrideEditor',
  'withComponent',
]);

const isPluginOrEditorBuilderCall = (expr) => {
  let current = expr;
  while (current?.type === 'CallExpression') {
    const { callee } = current;
    if (callee.type === 'Identifier' && BUILDER_CALLEES.has(callee.name)) {
      return true;
    }
    if (
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.property.type === 'Identifier' &&
      BUILDER_CHAIN_METHODS.has(callee.property.name)
    ) {
      if (
        callee.object.type === 'Identifier' &&
        callee.object.name.endsWith('Plugin')
      ) {
        return true;
      }
      current = callee.object;
      continue;
    }
    break;
  }
  return false;
};

export const noBuilderSatisfies = {
  create(context) {
    return {
      TSSatisfiesExpression(node) {
        if (!isPluginOrEditorBuilderCall(node.expression)) return;
        context.report({ messageId: 'builderSatisfies', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow `satisfies` on Plate/Plite plugin or editor builder calls; fix the owning generic or API type instead.',
    },
    messages: {
      builderSatisfies:
        'Do not attach `satisfies` to a Plate/Plite plugin or editor builder call. Fix the owning generic or API type instead of widening or checking the builder result externally.',
    },
    type: 'problem',
  },
};

export const noParametersTypeof = {
  create(context) {
    return {
      TSTypeReference(node) {
        if (
          node.typeName?.type !== 'Identifier' ||
          node.typeName.name !== 'Parameters'
        ) {
          return;
        }
        const params =
          node.typeArguments?.params ?? node.typeParameters?.params;
        if (params?.[0]?.type !== 'TSTypeQuery') return;
        context.report({ messageId: 'parametersTypeof', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow local `Parameters<typeof fn>` plumbing in package source; import or define the owning parameter type directly.',
    },
    messages: {
      parametersTypeof:
        'Avoid local `Parameters<typeof fn>` plumbing in package source. Import or export the owning parameter type directly instead.',
    },
    type: 'problem',
  },
};

const COMMENT_DIRECTIVE_RE =
  /^\s*(?:oxlint-|eslint-|@ts-|biome-|prettier-|istanbul\b|v8\b|c8\b|webpack|vite|rollup|@vitest|@jest|TODO\b|FIXME\b|NOTE\b|HACK\b|XXX\b|Copyright\b|SPDX-)/iu;

const DIVIDER_COMMENT_RE =
  /^(?:[-=*─━═~#/+]{4,}\s*[^a-zA-Z0-9]*|[-=*─━═]{3,}\s+.+?\s+[-=*─━═]{3,})$/u;

const AAA_NARRATOR_RE =
  /^(?:arrange|act|assert|given|when|then|step\s+\d+)\s*[:.]?$/iu;

const FILLER_NARRATOR_RE =
  /^(?:helper\s+(?:function|method)\s+to\b|return\s+the\s+result\b|initialize\s+variables?\b|import\s+dependencies\b|define\s+constants?\b)/iu;

export const noLowValueComments = {
  create(context) {
    return {
      Program() {
        const { text } = context.sourceCode;
        if (!text.includes('//') && !text.includes('/*')) return;
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === 'Block' && comment.value.startsWith('*')) {
            continue;
          }
          const trimmed = comment.value.trim();
          if (
            !trimmed ||
            COMMENT_DIRECTIVE_RE.test(trimmed) ||
            trimmed.includes('http://') ||
            trimmed.includes('https://')
          ) {
            continue;
          }
          if (
            DIVIDER_COMMENT_RE.test(trimmed) ||
            AAA_NARRATOR_RE.test(trimmed) ||
            FILLER_NARRATOR_RE.test(trimmed)
          ) {
            context.report({
              messageId: 'lowValue',
              node: comment,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow visual divider banners and narrator comments that restate the code.',
    },
    messages: {
      lowValue:
        'Remove divider or narrator comment (baselined in this file: {{baselined}}). Keep comments only for non-obvious reasons, invariants, or external quirks.',
    },
    type: 'problem',
  },
};

const TS_SUPPRESSION_RE = /^\s*@(ts-expect-error|ts-ignore)\b(.*)$/su;

export const requireSuppressionReason = {
  create(context) {
    return {
      Program() {
        const { text } = context.sourceCode;
        if (
          !text.includes('oxlint-disable') &&
          !text.includes('eslint-disable') &&
          !text.includes('@ts-')
        ) {
          return;
        }
        for (const comment of context.sourceCode.getAllComments()) {
          const disable = DISABLE_DIRECTIVE.exec(comment.value);
          if (disable) {
            const rest = disable[2].trim();
            if (/\bplate\//u.test(rest)) continue;
            const reasonIdx = rest.indexOf('--');
            const reason =
              reasonIdx === -1 ? '' : rest.slice(reasonIdx + 2).trim();
            if (reason.length < 3) {
              context.report({
                messageId: 'missingDisableReason',
                node: comment,
              });
            }
            continue;
          }

          const tsMatch = TS_SUPPRESSION_RE.exec(comment.value);
          if (tsMatch) {
            const reason = tsMatch[2].replace(/^[\s:—–-]+/u, '').trim();
            if (reason.length < 3) {
              context.report({
                data: { directive: `@${tsMatch[1]}` },
                messageId: 'missingTsReason',
                node: comment,
              });
            }
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require every lint disable and TypeScript suppression comment to state why.',
    },
    messages: {
      missingDisableReason:
        'Lint suppression needs a reason after `--` (baselined in this file: {{baselined}}), e.g. `// oxlint-disable-next-line <rule> -- <why>`.',
      missingTsReason:
        '`{{directive}}` needs a short reason explaining why the error is expected (baselined in this file: {{baselined}}).',
    },
    type: 'problem',
  },
};
