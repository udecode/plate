import {
  callHookName,
  isFunctionValue,
  memberName,
  resolvedVariable,
  stripTsWrappers,
  walkSameFunctionScope,
} from '../shared.mjs';
import { isTargetGuarded } from './keyboard-event-guards.mjs';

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

export const noUnguardedKeyboardEventKey = {
  create(context) {
    const keyAliasNames = new Set();
    const recordKeyAlias = (id, init) => {
      if (!init) return;
      if (id?.type === 'ObjectPattern') {
        for (const prop of id.properties ?? []) {
          if (
            prop.type === 'Property' &&
            prop.key?.type === 'Identifier' &&
            KEYBOARD_EVENT_PROPS.has(prop.key.name)
          ) {
            const target =
              prop.value?.type === 'AssignmentPattern'
                ? prop.value.left
                : prop.value;
            if (target?.type === 'Identifier') keyAliasNames.add(target.name);
          }
        }
        return;
      }
      if (id?.type === 'Identifier') {
        const initStripped = stripTsWrappers(init);
        if (
          initStripped?.type === 'MemberExpression' &&
          KEYBOARD_EVENT_PROPS.has(memberName(initStripped))
        ) {
          keyAliasNames.add(id.name);
        }
      }
    };
    const hasVarKeyword = /\bvar\b/u.test(context.sourceCode.text);
    return {
      MemberExpression(node) {
        const obj = stripTsWrappers(node.object);
        if (obj?.type === 'MemberExpression') {
          if (!KEYBOARD_EVENT_PROPS.has(memberName(obj))) return;
        } else if (obj?.type === 'Identifier') {
          if (!hasVarKeyword && !keyAliasNames.has(obj.name)) return;
        } else {
          return;
        }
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
      VariableDeclarator(node) {
        recordKeyAlias(node.id, node.init);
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
