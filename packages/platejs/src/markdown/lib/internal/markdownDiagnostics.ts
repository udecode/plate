import { isElementNode } from '../../../core';
import { partitionErrorFirstDiagnostics } from '../../../interchange/conversion-laws';
import type { UnistNode, Position } from '../mdast';
import type {
  MarkdownDiagnostic,
  MarkdownErrorDiagnostic,
  MarkdownModelLocation,
  MarkdownParseLimits,
  MarkdownSourceLocation,
  MarkdownWarningDiagnostic,
} from '../types';
import type { Descendant } from './coreCompat';

export const reportMarkdownByteLimit = (
  byteLength: number,
  maxBytes: number,
  diagnostics: MarkdownDiagnostics
): boolean => {
  if (byteLength <= maxBytes) return false;
  diagnostics.report({
    actual: byteLength,
    code: 'markdown-limit-exceeded',
    limit: 'maxBytes',
    maximum: maxBytes,
    message: `Markdown source exceeds ${maxBytes} UTF-8 bytes.`,
    severity: 'error',
  });

  return true;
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
    return partitionErrorFirstDiagnostics(this.#ordered());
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
      if (isElementNode(node)) visit(node.children, nodePath, root);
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

/**
 * Counts UTF-8 bytes without allocating a `Uint8Array`, preserving split
 * surrogate pairs across streaming chunks via `prevHighSurrogate`.
 */
export const utf8ByteLength = (
  text: string,
  prevHighSurrogate = false
): Readonly<{ bytes: number; endsHighSurrogate: boolean }> => {
  if (!text) return { bytes: 0, endsHighSurrogate: prevHighSurrogate };
  let bytes = 0;
  let start = 0;

  if (prevHighSurrogate) {
    const first = text.charCodeAt(0);

    if (first >= 0xdc_00 && first <= 0xdf_ff) {
      bytes += 1;
      start = 1;
    }
  }

  let endsHighSurrogate = false;

  for (let i = start; i < text.length; i += 1) {
    const code = text.charCodeAt(i);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x8_00) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      if (
        i + 1 < text.length &&
        text.charCodeAt(i + 1) >= 0xdc_00 &&
        text.charCodeAt(i + 1) <= 0xdf_ff
      ) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
        if (i === text.length - 1) endsHighSurrogate = true;
      }
    } else {
      bytes += 3;
    }
  }

  return { bytes, endsHighSurrogate };
};
