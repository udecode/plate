import {
  callHookName,
  extractListenerOptions,
  isFunction,
  isFunctionValue,
  lineOf,
  memberName,
  resolvedVariable,
  stripTsWrappers,
  walkSameFunctionScope,
} from './shared.mjs';

const TIMER_METHODS = new Set([
  'clearInterval',
  'clearTimeout',
  'setInterval',
  'setTimeout',
]);

const REALM_GLOBALS = new Set(['globalThis', 'self', 'window']);

export const noDOMWindowTimer = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression') return;
        const method = callee.computed
          ? callee.property.type === 'Literal' && callee.property.value
          : callee.property.name;
        if (!TIMER_METHODS.has(method)) return;
        if (
          callee.object.type === 'Identifier' &&
          REALM_GLOBALS.has(callee.object.name) &&
          !resolvedVariable(context, callee.object)?.defs.length
        ) {
          return;
        }
        context.report({
          data: {
            method,
            receiver: context.sourceCode.getText(callee.object),
          },
          messageId: 'domWindowTimer',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Editor code takes timers from its own realm, never from the window of the document it renders into.',
    },
    messages: {
      domWindowTimer:
        '`{{receiver}}.{{method}}` uses the timers of a DOM window, which never run in a frame sandboxed without `allow-scripts`. Call `globalThis.{{method}}`.',
    },
    type: 'problem',
  },
};

const BASE_UI_DATA_VARIANT =
  /(?:^|[\s:])data-(checked|closed|ending-style|indeterminate|open|popup-open|pressed|starting-style|unchecked)(?=[:/])/;

export const radixStateVariant = {
  create(context) {
    let radix = false;
    const hits = [];
    const check = (node, text) => {
      const match = BASE_UI_DATA_VARIANT.exec(text);
      if (match) hits.push({ name: match[1], node });
    };

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (source === 'radix-ui' || source.startsWith('@radix-ui/')) {
          radix = true;
        }
      },
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      'Program:exit'() {
        if (!radix) return;
        for (const { name, node } of hits) {
          context.report({ data: { name }, messageId: 'baseUi', node });
        }
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
  meta: {
    docs: {
      description:
        'A Radix component styles its state through data-state variants.',
    },
    messages: {
      baseUi:
        '`data-{{name}}:` matches a Base UI attribute that Radix never sets, so this class never applies. Write the Radix form, such as `data-[state=checked]:`, as the upstream new-york-v4 component does.',
    },
    type: 'problem',
  },
};

const NATIVE_OVERRIDE_COMMENT = /\bnative-override:\s*(.+)$/iu;

const NATIVE_OVERRIDE_PLACEHOLDER =
  /^(?:todo|tbd|needed|required|fix|fixme|prevent\s+default|n\/a|none|temporary|temp|ok|yes)\.?$/iu;

const isValidNativeOverrideReason = (raw) => {
  const text = raw.replace(/\*+\/\s*$/u, '').trim();
  if (text.length < 20) return false;
  if (NATIVE_OVERRIDE_PLACEHOLDER.test(text)) return false;
  const words = text.split(/\s+/u).filter((word) => /[a-z0-9]/iu.test(word));
  return words.length >= 4;
};

const commentHasNativeOverride = (comment) => {
  const value =
    comment.type === 'Block'
      ? comment.value
          .split('\n')
          .map((line) => line.replace(/^\s*\*?\s?/u, '').trim())
          .join(' ')
      : comment.value;
  const match = NATIVE_OVERRIDE_COMMENT.exec(value);
  return Boolean(match && isValidNativeOverrideReason(match[1]));
};

const buildCommentIndex = (sourceCode) => {
  const { text } = sourceCode;
  const lines = text.split('\n');
  const byEndLine = new Map();
  for (const comment of sourceCode.getAllComments()) {
    const startLine = lineOf(text, comment.range[0]);
    const endLine = lineOf(text, comment.range[1]);
    const list = byEndLine.get(endLine) ?? [];
    list.push({ comment, endLine, startLine });
    byEndLine.set(endLine, list);
  }
  return { byEndLine, lines, text };
};

const hasNativeOverrideComment = (index, node) => {
  const { byEndLine, lines, text } = index;
  const callLine = lineOf(text, node.range[0]);
  for (const { comment } of byEndLine.get(callLine) ?? []) {
    if (commentHasNativeOverride(comment)) return true;
  }
  let line = callLine - 1;
  while (line >= 1) {
    const rawLine = lines[line - 1] ?? '';
    if (rawLine.trim() === '') break;
    const endingHere = byEndLine.get(line);
    if (!endingHere?.length) break;
    const first = endingHere[0];
    const firstStartLineText = lines[first.startLine - 1] ?? '';
    const firstLineOffset =
      first.comment.range[0] === 0
        ? 0
        : first.comment.range[0] -
          (text.lastIndexOf('\n', first.comment.range[0] - 1) + 1);
    if (firstStartLineText.slice(0, firstLineOffset).trim() !== '') break;
    const last = endingHere.at(-1);
    const lastLineStart =
      last.comment.range[1] === 0
        ? 0
        : text.lastIndexOf('\n', last.comment.range[1] - 1) + 1;
    if (rawLine.slice(last.comment.range[1] - lastLineStart).trim() !== '') {
      break;
    }
    let earliestStart = line;
    for (const entry of endingHere) {
      if (commentHasNativeOverride(entry.comment)) return true;
      if (entry.startLine < earliestStart) earliestStart = entry.startLine;
    }
    line = earliestStart - 1;
  }
  return false;
};

export const noUnjustifiedPreventDefault = {
  create(context) {
    let commentIndex = null;
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression') return;
        const method = callee.computed
          ? callee.property.type === 'Literal' && callee.property.value
          : callee.property.name;
        if (method !== 'preventDefault') return;
        commentIndex ??= buildCommentIndex(context.sourceCode);
        if (hasNativeOverrideComment(commentIndex, node)) return;
        context.report({
          messageId: 'unjustified',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Calls to preventDefault() in editor runtime packages must either be removed so the browser owns the event natively or carry an adjacent `// native-override: <reason>` justification.',
    },
    messages: {
      unjustified:
        'Unjustified `preventDefault()` risks hijacking native browser input, clicks, or selection. Prefer letting the browser own the event; if a narrow override is required, add an adjacent `// native-override: <specific why>` comment (at least 4 words and 20 chars).',
    },
    type: 'problem',
  },
};

const HAS_COMBINATOR = /[\s>+~]/u;

const HAS_NARROWING = /[.#[]|^[a-z]/iu;

const HAS_ROOT_COMPOUND = /^(?:html|body|:root)(?![\w-])/iu;

const HAS_GROUP_PREFIX = /(?:^|:)(?:group|peer)-$/u;

const HAS_ANCESTOR_PREFIX = /(?:^|:)in-$/u;

const HAS_ATTR_PREFIX = /(?:^|:)(?:data|aria)-$/u;

const HAS_QUOTED = /(["'])(?:\\.|(?!\1).)*\1/gu;

const HAS_VARIANT_END = /^(?:\/[\w-]+)?:/u;

const extractVariantGroups = (token) => {
  const groups = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === '[') {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (ch === ']' && depth > 0) {
      depth -= 1;
      if (depth === 0 && HAS_VARIANT_END.test(token.slice(i + 1))) {
        groups.push({
          group: token.slice(start, i),
          prefix: token.slice(0, start - 1),
        });
      }
    }
  }
  return groups;
};

const closingParenIndex = (selector, open) => {
  let depth = 0;
  for (let i = open; i < selector.length; i += 1) {
    if (selector[i] === '(') {
      depth += 1;
    } else if (selector[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return selector.length;
};

const isWrapperSubject = (selector, from) => {
  let depth = 0;
  for (let i = from; i < selector.length; i += 1) {
    const ch = selector[i] ?? '';
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      if (depth === 0) return true;
      depth -= 1;
    } else if (depth > 0) continue;
    else if (ch === ',') return true;
    else if (HAS_COMBINATOR.test(ch)) {
      const next = selector.slice(i).trimStart()[0];
      if (
        /\s/u.test(ch) &&
        (next === undefined || next === ')' || next === ',')
      ) {
        continue;
      }
      return false;
    }
  }
  return true;
};

const extractHasCompounds = (selector) => {
  const compounds = [];
  let idx = selector.indexOf(':has(');
  while (idx !== -1) {
    let compound = '';
    let parenDepth = 0;
    let bracketDepth = 0;
    let subjectEnd = closingParenIndex(selector, idx + ':has'.length) + 1;
    let skippingBranch = false;
    for (let pos = idx - 1; pos >= 0; pos -= 1) {
      const ch = selector[pos] ?? '';
      if (ch === ']') bracketDepth += 1;
      else if (ch === '[') {
        if (bracketDepth > 0) bracketDepth -= 1;
      } else if (bracketDepth === 0 && ch === ')') parenDepth += 1;
      else if (bracketDepth === 0 && ch === '(') {
        if (parenDepth > 0) parenDepth -= 1;
        else {
          if (!isWrapperSubject(selector, subjectEnd)) break;
          skippingBranch = false;
          subjectEnd = closingParenIndex(selector, pos) + 1;
        }
      } else if (bracketDepth === 0 && parenDepth === 0 && ch === ',') {
        skippingBranch = true;
        continue;
      } else if (
        bracketDepth === 0 &&
        parenDepth === 0 &&
        !skippingBranch &&
        HAS_COMBINATOR.test(ch)
      ) {
        break;
      }
      if (!skippingBranch) compound = ch + compound;
    }
    compounds.push(compound);
    idx = selector.indexOf(':has(', idx + 1);
  }
  return compounds;
};

const stripNotWrappers = (compound) => {
  let out = '';
  for (let i = 0; i < compound.length; i += 1) {
    if (!compound.startsWith(':not(', i)) {
      out += compound[i];
      continue;
    }
    let depth = 0;
    for (i += ':not'.length; i < compound.length; i += 1) {
      if (compound[i] === '(') {
        depth += 1;
      } else if (compound[i] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
  }
  return out;
};

const findUnscopedHasVariants = (text) => {
  if (!text.toLowerCase().includes(':has(')) return [];
  const offenders = [];
  for (const token of text.split(/\s+/u)) {
    for (const { group, prefix } of extractVariantGroups(token)) {
      if (HAS_ATTR_PREFIX.test(prefix)) continue;
      const relative = group
        .toLowerCase()
        .replace(HAS_QUOTED, '""')
        .replaceAll('_', ' ');
      const owner = HAS_GROUP_PREFIX.test(prefix) ? '.group' : '.self';
      const selector = HAS_ANCESTOR_PREFIX.test(prefix)
        ? `:is(${relative.replaceAll('&', '*')}) .self`
        : relative.includes('&')
          ? relative.replaceAll('&', owner)
          : `${owner}:is(${relative})`;
      const unscoped = extractHasCompounds(selector).some((compound) => {
        const anchor = stripNotWrappers(compound);
        return !HAS_NARROWING.test(anchor) || HAS_ROOT_COMPOUND.test(anchor);
      });
      if (unscoped) offenders.push(`[${group}]`);
    }
  }
  return offenders;
};

export const noUnscopedHas = {
  create(context) {
    const check = (node, text) => {
      for (const variant of findUnscopedHasVariants(text)) {
        context.report({
          data: { variant },
          messageId: 'unscopedHas',
          node,
        });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow Tailwind arbitrary variants with an unanchored or root-anchored :has().',
    },
    messages: {
      unscopedHas:
        'Anchor `:has()` in {{variant}} to a class, attribute, id, or tag below the document root (baselined in this file: {{baselined}}). Unanchored `:has()` forces Blink to invalidate styles across ancestors on every DOM edit.',
    },
    type: 'problem',
  },
};

const RESIZE_GLOBAL_HOSTS = new Set(['globalThis', 'self', 'window']);

const isResizeObserverCtor = (callee) => {
  if (callee?.type === 'Identifier') return callee.name === 'ResizeObserver';
  if (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    RESIZE_GLOBAL_HOSTS.has(callee.object.name)
  ) {
    return memberName(callee) === 'ResizeObserver';
  }
  return false;
};

export const noRawResizeObserver = {
  create(context) {
    return {
      NewExpression(node) {
        if (!isResizeObserverCtor(node.callee)) return;
        context.report({
          messageId: 'rawResizeObserver',
          node: node.callee,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow per-component `new ResizeObserver(...)` construction in UI/editor code.',
    },
    messages: {
      rawResizeObserver:
        'Avoid constructing `new ResizeObserver` directly (baselined in this file: {{baselined}}). Batch resize observations through a shared observer so layout updates flush before paint instead of landing one frame late.',
    },
    type: 'problem',
  },
};

const INTL_EXPENSIVE_CTORS = new Set([
  'Collator',
  'DateTimeFormat',
  'DisplayNames',
  'ListFormat',
  'NumberFormat',
  'PluralRules',
  'RelativeTimeFormat',
  'Segmenter',
]);

const isIntlCachedContext = (node) => {
  let child = node;
  let cur = node.parent;
  while (cur && !isFunctionValue(cur)) {
    if (
      cur.type === 'AssignmentExpression' &&
      cur.right === child &&
      (cur.operator === '??=' || cur.operator === '||=')
    ) {
      return true;
    }
    if (
      cur.type === 'CallExpression' &&
      cur.callee?.type === 'MemberExpression' &&
      memberName(cur.callee) === 'set' &&
      cur.arguments.includes(child)
    ) {
      return true;
    }
    if (
      cur.type === 'LogicalExpression' &&
      (cur.operator === '??' || cur.operator === '||') &&
      cur.right === child
    ) {
      return true;
    }
    if (cur.type === 'IfStatement') {
      let hasCacheOp = false;
      walkSameFunctionScope(cur, (inner) => {
        if (hasCacheOp) return;
        if (
          inner.type === 'CallExpression' &&
          inner.callee?.type === 'MemberExpression' &&
          (memberName(inner.callee) === 'set' ||
            memberName(inner.callee) === 'get' ||
            memberName(inner.callee) === 'has')
        ) {
          hasCacheOp = true;
        }
      });
      if (hasCacheOp) return true;
    }
    if (
      cur.type === 'ExpressionStatement' &&
      cur.parent?.type === 'BlockStatement' &&
      cur.parent.parent?.type === 'TryStatement' &&
      cur.parent.parent.block === cur.parent
    ) {
      return true;
    }
    child = cur;
    cur = cur.parent;
  }
  if (cur && isFunctionValue(cur) && cur.parent?.type === 'CallExpression') {
    const hookName = callHookName(cur.parent.callee);
    if (hookName === 'useMemo') return true;
  }
  return false;
};

export const jsHoistIntl = {
  create(context) {
    return {
      NewExpression(node) {
        const callee = stripTsWrappers(node.callee);
        if (
          callee?.type !== 'MemberExpression' ||
          callee.object?.type !== 'Identifier' ||
          callee.object.name !== 'Intl'
        ) {
          return;
        }
        const ctor = memberName(callee);
        if (!ctor || !INTL_EXPENSIVE_CTORS.has(ctor)) return;

        let insideFnOrLoop = false;
        for (let cur = node.parent; cur; cur = cur.parent) {
          if (
            isFunctionValue(cur) ||
            cur.type === 'ForStatement' ||
            cur.type === 'ForInStatement' ||
            cur.type === 'ForOfStatement' ||
            cur.type === 'WhileStatement' ||
            cur.type === 'DoWhileStatement'
          ) {
            insideFnOrLoop = true;
            break;
          }
        }
        if (!insideFnOrLoop) return;
        if (isIntlCachedContext(node)) return;

        context.report({
          data: { ctor },
          messageId: 'hoistIntl',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require expensive Intl.* formatter/segmenter instances to be hoisted or cached instead of allocated per call or render.',
    },
    messages: {
      hoistIntl:
        '`new Intl.{{ctor}}()` allocates locale tables on every call (baselined in this file: {{baselined}}). Hoist it to module scope, cache by locale/options in a Map, or memoize with `useMemo`.',
    },
    type: 'suggestion',
  },
};

const PASSIVE_SCROLL_EVENTS = new Set([
  'mousewheel',
  'touchmove',
  'touchstart',
  'wheel',
]);

const fnCallsPreventDefault = (fnNode) => {
  if (!isFunctionValue(fnNode)) return false;
  let found = false;
  walkSameFunctionScope(fnNode.body, (child) => {
    if (found) return;
    if (
      child.type === 'CallExpression' &&
      child.callee?.type === 'MemberExpression' &&
      memberName(child.callee) === 'preventDefault'
    ) {
      found = true;
    }
  });
  return found;
};

const findLocalHandlerFn = (identNode) => {
  const { name } = identNode;
  for (let cur = identNode.parent; cur; cur = cur.parent) {
    if (cur.type !== 'BlockStatement' && cur.type !== 'Program') continue;
    for (const stmt of cur.body ?? []) {
      if (stmt.type === 'FunctionDeclaration' && stmt.id?.name === name) {
        return stmt;
      }
      if (stmt.type === 'VariableDeclaration') {
        for (const decl of stmt.declarations ?? []) {
          if (decl.id?.type === 'Identifier' && decl.id.name === name) {
            return isFunction(decl.init) ? decl.init : null;
          }
        }
      }
    }
  }
  return null;
};

export const clientPassiveEventListeners = {
  create(context) {
    return {
      CallExpression(node) {
        const callee = stripTsWrappers(node.callee);
        if (
          callee?.type !== 'MemberExpression' ||
          memberName(callee) !== 'addEventListener'
        ) {
          return;
        }
        const eventArg = stripTsWrappers(node.arguments[0]);
        if (
          eventArg?.type !== 'Literal' ||
          typeof eventArg.value !== 'string' ||
          !PASSIVE_SCROLL_EVENTS.has(eventArg.value)
        ) {
          return;
        }
        const opts = extractListenerOptions(node.arguments[2]);
        if (opts.passive !== null) return;

        const handlerArg = stripTsWrappers(node.arguments[1]);
        let resolvedFn = null;
        if (isFunction(handlerArg)) {
          resolvedFn = handlerArg;
        } else if (handlerArg?.type === 'Identifier') {
          resolvedFn = findLocalHandlerFn(handlerArg);
        }
        if (!resolvedFn) return;
        if (fnCallsPreventDefault(resolvedFn)) return;

        context.report({
          data: { event: eventArg.value },
          messageId: 'missingPassive',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require `{ passive: true }` on wheel/touch listeners that do not call `preventDefault()`.',
    },
    messages: {
      missingPassive:
        '`addEventListener("{{event}}")` blocks compositor scrolling without `{ passive: true }` (baselined in this file: {{baselined}}). Pass `{ passive: true }` when the handler never calls `preventDefault()`.',
    },
    type: 'suggestion',
  },
};
