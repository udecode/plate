const activePreservedStack: Array<ReadonlyMap<object, ReadonlySet<string>>> =
  [];

/**
 * Scope preserved descendant properties to an enclosing synchronous Markdown
 * `encode(...)` call (for example, uniform column `textAlign` serialized via
 * GFM `table.align`) so child omission accounting does not report a false loss.
 */
export const withPreservedMarkdownProperties = <T>(
  nodes: readonly object[],
  key: string,
  run: () => T
): T => {
  if (nodes.length === 0) return run();

  const keys = new Set([key]);
  const map = new Map<object, ReadonlySet<string>>();

  for (const node of nodes) {
    map.set(node, keys);
  }
  activePreservedStack.push(map);
  try {
    return run();
  } finally {
    activePreservedStack.pop();
  }
};

export const isMarkdownPropertyPreserved = (
  node: object,
  key: string
): boolean => {
  for (let i = activePreservedStack.length - 1; i >= 0; i -= 1) {
    if (activePreservedStack[i]?.get(node)?.has(key)) return true;
  }

  return false;
};
