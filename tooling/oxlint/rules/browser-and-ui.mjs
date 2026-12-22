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

const KEYBOARD_EVENT_PROPS = new Set(['code', 'key']);

const KEYBOARD_EVENT_SIBLING_PROPS = new Set([
  'altKey',
  'ctrlKey',
  'getModifierState',
  'isComposing',
  'keyCode',
  'metaKey',
  'repeat',
  'shiftKey',
  'which',
]);

const KEYBOARD_HANDLER_NAME =
  /^(?:on|handle)?(?:composition)?key(?:down|up|press)(?:capture|event)?$/iu;

const KEYBOARD_LISTENER_EVENTS = new Set(['keydown', 'keypress', 'keyup']);

const typeAnnotationMentionsKeyboardEvent = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (
    node.type === 'Identifier' &&
    (node.name.includes('KeyboardEvent') || node.name === 'GridKey')
  ) {
    return true;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'range' || key === 'loc') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeAnnotationMentionsKeyboardEvent(item)) return true;
      }
    } else if (
      value &&
      typeof value === 'object' &&
      typeAnnotationMentionsKeyboardEvent(value)
    ) {
      return true;
    }
  }
  return false;
};

const enclosingFunctionOf = (node) => {
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (isFunctionValue(cur)) return cur;
  }
  return null;
};

const isKeyboardHandlerFunction = (fn) => {
  if (!fn) return false;
  if (fn.id?.name && KEYBOARD_HANDLER_NAME.test(fn.id.name)) return true;
  const { parent } = fn;
  if (!parent) return false;
  if (
    parent.type === 'VariableDeclarator' &&
    parent.id?.type === 'Identifier' &&
    KEYBOARD_HANDLER_NAME.test(parent.id.name)
  ) {
    return true;
  }
  if (
    parent.type === 'Property' &&
    parent.value === fn &&
    ((parent.key?.type === 'Identifier' &&
      KEYBOARD_HANDLER_NAME.test(parent.key.name)) ||
      (parent.key?.type === 'Literal' &&
        typeof parent.key.value === 'string' &&
        KEYBOARD_HANDLER_NAME.test(parent.key.value)))
  ) {
    return true;
  }
  if (
    parent.type === 'JSXExpressionContainer' &&
    parent.parent?.type === 'JSXAttribute' &&
    parent.parent.name?.type === 'JSXIdentifier' &&
    KEYBOARD_HANDLER_NAME.test(parent.parent.name.name)
  ) {
    return true;
  }
  if (parent.type === 'CallExpression') {
    const callee = stripTsWrappers(parent.callee);
    if (
      callee?.type === 'MemberExpression' &&
      memberName(callee) === 'addEventListener'
    ) {
      const eventArg = stripTsWrappers(parent.arguments[0]);
      if (
        eventArg?.type === 'Literal' &&
        KEYBOARD_LISTENER_EVENTS.has(eventArg.value)
      ) {
        return true;
      }
    }
    const hookName = callHookName(callee);
    if (
      (hookName === 'useCallback' || hookName === 'useEffectEvent') &&
      parent.parent?.type === 'VariableDeclarator' &&
      parent.parent.id?.type === 'Identifier' &&
      KEYBOARD_HANDLER_NAME.test(parent.parent.id.name)
    ) {
      return true;
    }
  }
  if (parent.type === 'ArrayExpression' && parent.elements.length >= 3) {
    const eventArg = stripTsWrappers(parent.elements[1]);
    if (
      eventArg?.type === 'Literal' &&
      KEYBOARD_LISTENER_EVENTS.has(eventArg.value) &&
      parent.elements[2] === fn
    ) {
      return true;
    }
  }
  return false;
};

const hasSiblingKeyboardPropAccess = (fn, identName) => {
  if (!fn?.body) return false;
  let found = false;
  walkSameFunctionScope(fn.body, (child) => {
    if (found) return;
    if (
      child.type === 'MemberExpression' &&
      stripTsWrappers(child.object)?.type === 'Identifier' &&
      stripTsWrappers(child.object).name === identName &&
      KEYBOARD_EVENT_SIBLING_PROPS.has(memberName(child))
    ) {
      found = true;
    }
    if (
      child.type === 'VariableDeclarator' &&
      child.id?.type === 'ObjectPattern' &&
      stripTsWrappers(child.init)?.type === 'Identifier' &&
      stripTsWrappers(child.init).name === identName
    ) {
      for (const prop of child.id.properties ?? []) {
        if (
          prop.type === 'Property' &&
          prop.key?.type === 'Identifier' &&
          KEYBOARD_EVENT_SIBLING_PROPS.has(prop.key.name)
        ) {
          found = true;
        }
      }
    }
  });
  return found;
};

const isKeyboardEventIdentifier = (context, ident, fn) => {
  const variable = resolvedVariable(context, ident);
  const def = variable?.defs?.[0];
  if (def) {
    if (typeAnnotationMentionsKeyboardEvent(def.name?.typeAnnotation)) {
      return true;
    }
    if (def.node?.type === 'VariableDeclarator') {
      if (typeAnnotationMentionsKeyboardEvent(def.node.id?.typeAnnotation)) {
        return true;
      }
      if (
        (def.node.init?.type === 'TSAsExpression' ||
          def.node.init?.type === 'TSTypeAssertion') &&
        typeAnnotationMentionsKeyboardEvent(def.node.init.typeAnnotation)
      ) {
        return true;
      }
    }
    if (def.type === 'Parameter') {
      const param = def.node?.params?.find((p) => {
        if (p === def.name) return true;
        if (p.type === 'AssignmentPattern' && p.left === def.name) return true;
        if (p.type === 'ObjectPattern') {
          return p.properties?.some(
            (prop) =>
              prop.type === 'Property' &&
              (prop.value === def.name ||
                (prop.value?.type === 'AssignmentPattern' &&
                  prop.value.left === def.name))
          );
        }
        return false;
      });
      if (param && typeAnnotationMentionsKeyboardEvent(param.typeAnnotation)) {
        return true;
      }
      if (isKeyboardHandlerFunction(def.node)) {
        if (
          param === def.name ||
          (param?.type === 'AssignmentPattern' && param.left === def.name)
        ) {
          return true;
        }
        if (
          param?.type === 'ObjectPattern' &&
          /^(?:e|ev|evt|event)$/u.test(ident.name)
        ) {
          return true;
        }
      }
    }
  }
  return hasSiblingKeyboardPropAccess(fn, ident.name);
};

const resolveKeyboardKeyTarget = (context, rawObject, fn) => {
  const obj = stripTsWrappers(rawObject);
  if (obj?.type === 'MemberExpression') {
    const prop = memberName(obj);
    if (!KEYBOARD_EVENT_PROPS.has(prop)) return null;
    const rawEv = obj.object;
    const ev = stripTsWrappers(rawEv);
    const typedCast =
      (rawEv?.type === 'TSAsExpression' || rawEv?.type === 'TSTypeAssertion') &&
      typeAnnotationMentionsKeyboardEvent(rawEv.typeAnnotation);
    if (
      typedCast ||
      (ev?.type === 'Identifier' && isKeyboardEventIdentifier(context, ev, fn))
    ) {
      return {
        kind: 'member',
        objectName: ev?.type === 'Identifier' ? ev.name : null,
        prop,
      };
    }
    return null;
  }
  if (obj?.type === 'Identifier') {
    const variable = resolvedVariable(context, obj);
    const def = variable?.defs?.[0];
    if (def?.node?.type !== 'VariableDeclarator') return null;
    const { id, init } = def.node;
    if (!init) return null;
    if (id?.type === 'ObjectPattern') {
      const matchedProp = id.properties?.find(
        (p) =>
          p.type === 'Property' &&
          p.value === def.name &&
          p.key?.type === 'Identifier' &&
          KEYBOARD_EVENT_PROPS.has(p.key.name)
      );
      if (!matchedProp) return null;
      const ev = stripTsWrappers(init);
      const typedCast =
        (init.type === 'TSAsExpression' || init.type === 'TSTypeAssertion') &&
        typeAnnotationMentionsKeyboardEvent(init.typeAnnotation);
      if (
        typedCast ||
        (ev?.type === 'Identifier' &&
          isKeyboardEventIdentifier(context, ev, fn))
      ) {
        return {
          kind: 'ident',
          name: obj.name,
          prop: matchedProp.key.name,
          sourceObjectName: ev?.type === 'Identifier' ? ev.name : null,
        };
      }
    }
    if (id === def.name) {
      const initStripped = stripTsWrappers(init);
      if (initStripped?.type === 'MemberExpression') {
        const innerTarget = resolveKeyboardKeyTarget(context, initStripped, fn);
        if (innerTarget?.kind === 'member') {
          return {
            kind: 'ident',
            name: obj.name,
            prop: innerTarget.prop,
            sourceObjectName: innerTarget.objectName,
          };
        }
      }
    }
  }
  return null;
};

const matchesTargetExpr = (rawExpr, target) => {
  const expr = stripTsWrappers(rawExpr);
  if (!expr) return false;
  if (target.kind === 'member') {
    if (expr.type !== 'MemberExpression') return false;
    if (memberName(expr) !== target.prop) return false;
    const obj = stripTsWrappers(expr.object);
    return (
      target.objectName !== null &&
      obj?.type === 'Identifier' &&
      obj.name === target.objectName
    );
  }
  if (expr.type === 'Identifier' && expr.name === target.name) return true;
  if (
    target.sourceObjectName !== null &&
    expr.type === 'MemberExpression' &&
    memberName(expr) === target.prop
  ) {
    const obj = stripTsWrappers(expr.object);
    return obj?.type === 'Identifier' && obj.name === target.sourceObjectName;
  }
  return false;
};

const isTypeofTarget = (rawExpr, target) => {
  const expr = stripTsWrappers(rawExpr);
  return (
    expr?.type === 'UnaryExpression' &&
    expr.operator === 'typeof' &&
    matchesTargetExpr(expr.argument, target)
  );
};

const isStringLiteral = (rawExpr, value) => {
  const expr = stripTsWrappers(rawExpr);
  return (
    expr?.type === 'Literal' &&
    typeof expr.value === 'string' &&
    (value === undefined || expr.value === value)
  );
};

const isPositiveStringGuard = (rawExpr, target) => {
  const expr = stripTsWrappers(rawExpr);
  if (!expr) return false;
  if (matchesTargetExpr(expr, target)) return true;
  if (expr.type === 'UnaryExpression' && expr.operator === '!') {
    return isNegativeStringGuard(expr.argument, target);
  }
  if (expr.type === 'LogicalExpression' && expr.operator === '&&') {
    return (
      isPositiveStringGuard(expr.left, target) ||
      isPositiveStringGuard(expr.right, target)
    );
  }
  if (expr.type === 'CallExpression') {
    const callee = stripTsWrappers(expr.callee);
    if (
      callee?.type === 'Identifier' &&
      (callee.name === 'Boolean' || callee.name === 'isString') &&
      expr.arguments.length === 1 &&
      matchesTargetExpr(expr.arguments[0], target)
    ) {
      return true;
    }
  }
  if (
    expr.type === 'BinaryExpression' &&
    (expr.operator === '===' || expr.operator === '==')
  ) {
    if (
      (isTypeofTarget(expr.left, target) &&
        isStringLiteral(expr.right, 'string')) ||
      (isTypeofTarget(expr.right, target) &&
        isStringLiteral(expr.left, 'string'))
    ) {
      return true;
    }
    if (
      (matchesTargetExpr(expr.left, target) && isStringLiteral(expr.right)) ||
      (matchesTargetExpr(expr.right, target) && isStringLiteral(expr.left))
    ) {
      return true;
    }
  }
  return false;
};

const isNegativeStringGuard = (rawExpr, target) => {
  const expr = stripTsWrappers(rawExpr);
  if (!expr) return false;
  if (expr.type === 'UnaryExpression' && expr.operator === '!') {
    return isPositiveStringGuard(expr.argument, target);
  }
  if (expr.type === 'LogicalExpression' && expr.operator === '||') {
    return (
      isNegativeStringGuard(expr.left, target) ||
      isNegativeStringGuard(expr.right, target)
    );
  }
  if (expr.type === 'BinaryExpression') {
    if (
      (expr.operator === '!==' || expr.operator === '!=') &&
      ((isTypeofTarget(expr.left, target) &&
        isStringLiteral(expr.right, 'string')) ||
        (isTypeofTarget(expr.right, target) &&
          isStringLiteral(expr.left, 'string')))
    ) {
      return true;
    }
    if (
      (expr.operator === '==' &&
        ((matchesTargetExpr(expr.left, target) &&
          stripTsWrappers(expr.right)?.type === 'Literal' &&
          stripTsWrappers(expr.right)?.value === null) ||
          (matchesTargetExpr(expr.right, target) &&
            stripTsWrappers(expr.left)?.type === 'Literal' &&
            stripTsWrappers(expr.left)?.value === null))) ||
      (expr.operator === '===' &&
        ((matchesTargetExpr(expr.left, target) &&
          stripTsWrappers(expr.right)?.type === 'Identifier' &&
          stripTsWrappers(expr.right)?.name === 'undefined') ||
          (matchesTargetExpr(expr.right, target) &&
            stripTsWrappers(expr.left)?.type === 'Identifier' &&
            stripTsWrappers(expr.left)?.name === 'undefined')))
    ) {
      return true;
    }
  }
  return false;
};

const statementAlwaysTerminates = (stmt) => {
  if (!stmt) return false;
  if (
    stmt.type === 'ReturnStatement' ||
    stmt.type === 'ThrowStatement' ||
    stmt.type === 'ContinueStatement' ||
    stmt.type === 'BreakStatement'
  ) {
    return true;
  }
  if (stmt.type === 'BlockStatement' && stmt.body.length > 0) {
    return statementAlwaysTerminates(stmt.body.at(-1));
  }
  return false;
};

const isTargetGuarded = (node, target, fn) => {
  if (node.optional) return true;
  let child = node;
  let cur = node.parent;
  while (cur) {
    if (cur.type === 'LogicalExpression' && cur.right === child) {
      if (cur.operator === '&&' && isPositiveStringGuard(cur.left, target)) {
        return true;
      }
      if (cur.operator === '||' && isNegativeStringGuard(cur.left, target)) {
        return true;
      }
    }
    if (cur.type === 'ConditionalExpression') {
      if (cur.consequent === child && isPositiveStringGuard(cur.test, target)) {
        return true;
      }
      if (cur.alternate === child && isNegativeStringGuard(cur.test, target)) {
        return true;
      }
    }
    if (cur.type === 'IfStatement') {
      if (cur.consequent === child && isPositiveStringGuard(cur.test, target)) {
        return true;
      }
      if (cur.alternate === child && isNegativeStringGuard(cur.test, target)) {
        return true;
      }
    }
    if (cur.type === 'BlockStatement' || cur.type === 'SwitchCase') {
      const list = cur.type === 'BlockStatement' ? cur.body : cur.consequent;
      const idx = list.indexOf(child);
      for (let i = idx - 1; i >= 0; i -= 1) {
        const stmt = list[i];
        if (stmt?.type !== 'IfStatement') continue;
        if (
          isNegativeStringGuard(stmt.test, target) &&
          statementAlwaysTerminates(stmt.consequent)
        ) {
          return true;
        }
        if (
          isPositiveStringGuard(stmt.test, target) &&
          statementAlwaysTerminates(stmt.alternate)
        ) {
          return true;
        }
      }
    }
    if (cur === fn) break;
    child = cur;
    cur = cur.parent;
  }
  return false;
};

export const noUnguardedKeyboardEventKey = {
  create(context) {
    return {
      MemberExpression(node) {
        const fn = enclosingFunctionOf(node);
        const target = resolveKeyboardKeyTarget(context, node.object, fn);
        if (!target) return;
        if (isTargetGuarded(node, target, fn)) return;
        context.report({
          data: {
            access: context.sourceCode.getText(node),
            prop: target.prop,
          },
          messageId: 'unguardedKey',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require a string guard before dereferencing properties or methods on keyboard event `.key` or `.code`.',
    },
    messages: {
      unguardedKey:
        '`{{access}}` throws on synthetic, autofill, or iPadOS Apple Pencil Scribble keyboard events whose `.{{prop}}` is missing. Guard with `typeof event.{{prop}} === "string"` or optional chaining before dereferencing it.',
    },
    type: 'problem',
  },
};
