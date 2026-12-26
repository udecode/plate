type AnyFn = (...args: never[]) => unknown;

const serializeDeps = (deps: Record<string, AnyFn>) =>
  Object.entries(deps)
    .map(([key, fn]) => `    ${JSON.stringify(key)}: (${fn.toString()})`)
    .join(',\n');

/**
 * Compose a closure-free Playwright evaluate callback from modular helper
 * functions so Playwright serializes it in one round-trip while Happy DOM
 * and Vitest unit tests invoke it directly.
 */
export const composePageEvaluator = <
  Deps extends Record<string, AnyFn>,
  Args extends unknown[],
  Result,
>(
  name: string,
  deps: Deps,
  entry: (deps: Deps, ...args: Args) => Result
): ((...args: Args) => Result) => {
  const source = [
    `return function ${name}() {`,
    `  const __deps__ = {\n${serializeDeps(deps)}\n  };`,
    `  return (${entry.toString()}).apply(this, [__deps__, ...arguments]);`,
    `};`,
  ].join('\n');

  return new Function(source)() as (...args: Args) => Result;
};

/**
 * Compose a self-caching editor browser-op entrypoint that installs itself on
 * the target window slot and dispatches `(deps, element, arg)`.
 */
export const composeCachedBrowserOp = <
  Arg extends { key: string },
  Deps extends Record<string, AnyFn>,
>(
  name: string,
  slotKey: string,
  deps: Deps,
  execute: (deps: Deps, element: HTMLElement, arg: Arg) => unknown
): ((first: HTMLElement | Arg, second?: Arg) => unknown) => {
  const source = [
    `return function ${name}(first, second) {`,
    `  const isElement = first !== null && typeof first === 'object' && 'nodeType' in first;`,
    `  const host = isElement ? (first.ownerDocument.defaultView ?? globalThis) : globalThis;`,
    `  host[${JSON.stringify(slotKey)}] = ${name};`,
    `  const arg = isElement ? second : first;`,
    `  const element = isElement ? first : document.querySelector('[data-editor="true"]');`,
    `  if (!element) return null;`,
    `  const __deps__ = {\n${serializeDeps(deps)}\n  };`,
    `  return (${execute.toString()})(__deps__, element, arg);`,
    `};`,
  ].join('\n');

  return new Function(source)() as (
    first: HTMLElement | Arg,
    second?: Arg
  ) => unknown;
};
