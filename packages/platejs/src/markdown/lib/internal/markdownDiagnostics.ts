import type { Node as UnistNode, Position } from 'unist';

import { ElementApi, type Descendant } from '../../../core';
import type {
  MarkdownDiagnostic,
  MarkdownErrorDiagnostic,
  MarkdownModelLocation,
  MarkdownParseLimits,
  MarkdownSourceLocation,
  MarkdownWarningDiagnostic,
} from '../types';

export const DEFAULT_MARKDOWN_PARSE_LIMITS: MarkdownParseLimits = Object.freeze(
  {
    maxBytes: 5 * 1024 * 1024,
    maxDepth: 256,
    maxNodes: 100_000,
  }
);

const MARKDOWN_LIMIT_KEYS: ReadonlyArray<keyof MarkdownParseLimits> = [
  'maxBytes',
  'maxDepth',
  'maxNodes',
];

export const resolveMarkdownLossPolicy = (
  lossPolicy?: 'allow' | 'reject'
): 'allow' | 'reject' => {
  if (
    lossPolicy !== undefined &&
    lossPolicy !== 'allow' &&
    lossPolicy !== 'reject'
  ) {
    throw new TypeError('lossPolicy must be "allow" or "reject".');
  }

  return lossPolicy ?? 'reject';
};

export const resolveMarkdownParseLimits = (
  overrides?: Partial<MarkdownParseLimits>
): MarkdownParseLimits => {
  if (overrides === undefined) return DEFAULT_MARKDOWN_PARSE_LIMITS;
  if (
    typeof overrides !== 'object' ||
    overrides === null ||
    Array.isArray(overrides)
  ) {
    throw new TypeError('Markdown parse limits must be an object.');
  }

  const resolved: Record<keyof MarkdownParseLimits, number> = {
    ...DEFAULT_MARKDOWN_PARSE_LIMITS,
  };

  for (const key of MARKDOWN_LIMIT_KEYS) {
    const value = overrides[key];

    if (value === undefined) continue;
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      throw new TypeError(
        `Markdown parse limit "${key}" must be a positive safe integer.`
      );
    }
    resolved[key] = value;
  }

  return Object.freeze(resolved);
};

const freezeSourceLocation = (
  source: MarkdownSourceLocation
): MarkdownSourceLocation =>
  Object.freeze({
    ...(source.end ? { end: Object.freeze({ ...source.end }) } : {}),
    ...(source.excerpt === undefined ? {} : { excerpt: source.excerpt }),
    ...(source.nodeType === undefined ? {} : { nodeType: source.nodeType }),
    ...(source.start ? { start: Object.freeze({ ...source.start }) } : {}),
  });

const freezeModelLocation = (
  model: MarkdownModelLocation
): MarkdownModelLocation =>
  Object.freeze({
    ...(model.path ? { path: Object.freeze([...model.path]) } : {}),
    ...(model.property === undefined ? {} : { property: model.property }),
    ...(model.root === undefined ? {} : { root: model.root }),
  });

const freezeDiagnostic = (
  diagnostic: MarkdownDiagnostic
): MarkdownDiagnostic => {
  const contextual = diagnostic as MarkdownDiagnostic & {
    model?: MarkdownModelLocation;
    source?: MarkdownSourceLocation;
  };

  return Object.freeze({
    ...diagnostic,
    ...(contextual.model
      ? { model: freezeModelLocation(contextual.model) }
      : {}),
    ...(contextual.source
      ? { source: freezeSourceLocation(contextual.source) }
      : {}),
  });
};

const sourceStart = (diagnostic: MarkdownDiagnostic) =>
  'source' in diagnostic ? diagnostic.source?.start : undefined;

// A diagnostic with a source place sorts by it, so a parse that reads the
// source in parts reports what a parse of the whole reports, in its order.
const bySource = (a: MarkdownDiagnostic, b: MarkdownDiagnostic) => {
  const left = sourceStart(a);
  const right = sourceStart(b);

  if (!left || !right) return left ? -1 : right ? 1 : 0;

  return left.line - right.line || left.column - right.column;
};

export class MarkdownDiagnostics {
  readonly #diagnostics: MarkdownDiagnostic[] = [];
  readonly #keys = new Set<string>();

  constructor(initial: readonly MarkdownDiagnostic[] = []) {
    initial.forEach(this.report);
  }

  readonly report = (diagnostic: MarkdownDiagnostic): void => {
    const frozen = freezeDiagnostic(diagnostic);
    const key = JSON.stringify(frozen);

    if (this.#keys.has(key)) return;
    this.#keys.add(key);
    this.#diagnostics.push(frozen);
  };

  #ordered(): MarkdownDiagnostic[] {
    return [...this.#diagnostics].sort(bySource);
  }

  all(): readonly MarkdownDiagnostic[] {
    return Object.freeze(this.#ordered());
  }

  failure():
    | readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]]
    | null {
    const errorIndex = this.#diagnostics.findIndex(
      (diagnostic) => diagnostic.severity === 'error'
    );

    if (errorIndex === -1) return null;
    const ordered = this.#ordered();

    return Object.freeze([
      ...ordered.filter(
        (diagnostic): diagnostic is MarkdownErrorDiagnostic =>
          diagnostic.severity === 'error'
      ),
      ...ordered.filter(
        (diagnostic): diagnostic is MarkdownWarningDiagnostic =>
          diagnostic.severity === 'warning'
      ),
    ]) as readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
  }

  warnings(): readonly MarkdownWarningDiagnostic[] {
    return Object.freeze(
      this.#ordered().filter(
        (diagnostic): diagnostic is MarkdownWarningDiagnostic =>
          diagnostic.severity === 'warning'
      )
    );
  }
}

const pointFromPosition = (point: Position['start']) =>
  Object.freeze({
    column: point.column,
    line: point.line,
    ...(point.offset === undefined ? {} : { offset: point.offset }),
  });

export const createMarkdownSourceLocation = (
  node: UnistNode,
  source: string,
  positionsReferToSource: boolean,
  sourceOffset = 0
): MarkdownSourceLocation | undefined => {
  if (!positionsReferToSource || !node.position) return undefined;
  const { end, start } = node.position;
  const excerpt =
    start.offset === undefined || end.offset === undefined
      ? undefined
      : source.slice(start.offset - sourceOffset, end.offset - sourceOffset);

  return Object.freeze({
    end: pointFromPosition(end),
    ...(excerpt === undefined ? {} : { excerpt }),
    nodeType: node.type,
    start: pointFromPosition(start),
  });
};

export const createMarkdownModelLocator = (
  document: Readonly<{
    children: readonly Descendant[];
    roots?: Readonly<Record<string, readonly Descendant[]>>;
  }>,
  { from = 0 }: Readonly<{ from?: number }> = {}
): ((node: Descendant) => MarkdownModelLocation | undefined) => {
  const locations = new WeakMap<object, MarkdownModelLocation>();
  const visit = (
    nodes: readonly Descendant[],
    path: readonly number[],
    root?: string,
    offset = 0
  ) => {
    nodes.forEach((node, index) => {
      const nodePath = Object.freeze([...path, offset + index]);

      locations.set(
        node,
        Object.freeze({
          path: nodePath,
          ...(root === undefined ? {} : { root }),
        })
      );
      if (ElementApi.isElement(node)) visit(node.children, nodePath, root);
    });
  };

  visit(document.children.slice(from), [], undefined, from);
  Object.entries(document.roots ?? {}).forEach(([root, nodes]) => {
    visit(nodes, [], root);
  });

  return (node) => locations.get(node);
};

type TreeNode = UnistNode & { children?: readonly UnistNode[] };

/** Check syntax-tree limits; returns the node count, or `null` when exceeded. */
export const checkMarkdownTreeLimits = (
  root: UnistNode,
  limits: MarkdownParseLimits,
  report: (diagnostic: MarkdownDiagnostic) => void
): number | null => {
  const stack: Array<Readonly<{ depth: number; node: TreeNode }>> = [
    { depth: 0, node: root },
  ];
  let nodes = 0;

  while (stack.length > 0) {
    const current = stack.pop();

    if (!current) break;
    nodes += 1;
    if (nodes > limits.maxNodes) {
      report({
        actual: nodes,
        code: 'markdown-limit-exceeded',
        limit: 'maxNodes',
        maximum: limits.maxNodes,
        message: `Markdown contains more than ${limits.maxNodes} syntax nodes.`,
        severity: 'error',
      });

      return null;
    }
    if (current.depth > limits.maxDepth) {
      report({
        actual: current.depth,
        code: 'markdown-limit-exceeded',
        limit: 'maxDepth',
        maximum: limits.maxDepth,
        message: `Markdown syntax depth exceeds ${limits.maxDepth}.`,
        severity: 'error',
      });

      return null;
    }
    current.node.children?.forEach((child) => {
      stack.push({ depth: current.depth + 1, node: child });
    });
  }

  return nodes;
};

export class ReportedMarkdownFailureError extends Error {
  override name = 'ReportedMarkdownFailureError';
}

export class MarkdownPluginConfigurationError extends TypeError {
  override name = 'MarkdownPluginConfigurationError';
}
