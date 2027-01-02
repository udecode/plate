import {
  isFunction,
  stripTsWrappers,
  walkSameFunctionScope,
} from '../shared.mjs';

export const EFFECT_CLEANUP_HOOKS = new Set([
  'useEffect',
  'useIsomorphicLayoutEffect',
  'useLayoutEffect',
]);

export const GLOBAL_HOST_NAMES = new Set([
  'document',
  'globalThis',
  'self',
  'window',
]);

export const walkAstDeep = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  if (visit(node) === false) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'range' || key === 'loc') continue;
    if (Array.isArray(value)) {
      for (const item of value) walkAstDeep(item, visit);
    } else if (value && typeof value === 'object') {
      walkAstDeep(value, visit);
    }
  }
};

export const collectEffectReturnBodies = (callback) => {
  const cleanupFns = [];
  const localFnBodies = new Map();
  walkSameFunctionScope(callback.body, (child) => {
    if (child.type === 'FunctionDeclaration' && child.id?.name) {
      localFnBodies.set(child.id.name, child.body);
    }
    if (
      child.type === 'VariableDeclarator' &&
      child.id?.type === 'Identifier' &&
      isFunction(child.init)
    ) {
      localFnBodies.set(child.id.name, child.init.body);
    }
  });
  walkSameFunctionScope(callback.body, (child) => {
    if (child.type !== 'ReturnStatement' || !child.argument) return;
    const arg = stripTsWrappers(child.argument);
    if (isFunction(arg)) {
      cleanupFns.push(arg.body);
    } else if (arg?.type === 'Identifier' && localFnBodies.has(arg.name)) {
      cleanupFns.push(localFnBodies.get(arg.name));
    }
  });
  return { cleanupFns, localFnBodies };
};
