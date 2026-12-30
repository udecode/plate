import { isElementNode, type NodeJSON as Descendant } from '../core';
import { partitionErrorFirstDiagnostics } from '../interchange/conversion-laws';
import type {
  IrNode,
  MarkdownDiagnostic,
  MarkdownErrorDiagnostic,
  MarkdownModelLocation,
  MarkdownParseLimits,
  MarkdownSourceLocation,
  MarkdownWarningDiagnostic,
} from './types';

export const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const item of Array.isArray(v) ? v : Object.values(v)) {
      deepFreeze(item);
    }
  }
  return v;
};

const reportLimit = (
  report: (d: MarkdownDiagnostic) => void,
  limit: keyof MarkdownParseLimits,
  actual: number,
  maximum: number,
  message: string
) =>
  report({
    actual,
    code: 'markdown-limit-exceeded',
    limit,
    maximum,
    message,
    severity: 'error',
  });

export const reportMarkdownByteLimit = (
  bytes: number,
  maxBytes: number,
  diagnostics: MarkdownDiagnostics
): boolean => {
  if (bytes <= maxBytes) return false;
  reportLimit(
    diagnostics.report,
    'maxBytes',
    bytes,
    maxBytes,
    `Markdown source exceeds ${maxBytes} UTF-8 bytes.`
  );
  return true;
};

export const reportMarkdownDepthLimit = (
  depth: number,
  maxDepth: number,
  report: (d: MarkdownDiagnostic) => void
) =>
  reportLimit(
    report,
    'maxDepth',
    depth,
    maxDepth,
    `Markdown syntax depth exceeds ${maxDepth}.`
  );

type DiagLoc = Readonly<{
  model?: MarkdownModelLocation;
  source?: MarkdownSourceLocation;
}>;
export const unsupportedDiag = (
  action: 'dropped' | 'replaced' | 'unwrapped',
  impact: 'lossless' | 'lossy',
  message: string,
  nodeType: string,
  phase: 'parse' | 'serialize',
  severity: 'error' | 'warning',
  owner = 'markdown',
  loc?: DiagLoc
): MarkdownDiagnostic => ({
  ...loc,
  action,
  code: 'markdown-unsupported-node',
  impact,
  message,
  nodeType,
  owner,
  phase,
  severity,
});
export const omittedPropDiag = (
  key: string,
  message: string,
  owner: string,
  phase: 'parse' | 'serialize',
  reason: 'invalid' | 'unsupported' = 'unsupported',
  loc?: DiagLoc
): MarkdownDiagnostic => ({
  ...loc,
  code: 'markdown-property-omitted',
  impact: 'lossy',
  key,
  message,
  owner,
  phase,
  reason,
  severity: 'warning',
});
export const unsafeDiag = (
  impact: 'lossless' | 'lossy',
  message: string,
  nodeType: string,
  phase: 'parse' | 'serialize',
  severity: 'error' | 'warning',
  loc?: DiagLoc
): MarkdownDiagnostic => ({
  ...loc,
  code: 'markdown-unsafe-content',
  impact,
  message,
  nodeType,
  phase,
  severity,
});

const bySource = (a: MarkdownDiagnostic, b: MarkdownDiagnostic) => {
  const l = 'source' in a ? a.source?.start : undefined;
  const r = 'source' in b ? b.source?.start : undefined;
  return !l || !r
    ? l
      ? -1
      : r
        ? 1
        : 0
    : l.line - r.line || l.column - r.column;
};

export class MarkdownDiagnostics {
  readonly #items: MarkdownDiagnostic[] = [];
  readonly #keys = new Set<string>();
  constructor(initial: readonly MarkdownDiagnostic[] = []) {
    for (const i of initial) this.report(i);
  }
  readonly report = (d: MarkdownDiagnostic): void => {
    const f = deepFreeze(d);
    const k = JSON.stringify(f);
    if (!this.#keys.has(k)) {
      this.#keys.add(k);
      this.#items.push(f);
    }
  };
  readonly #ordered = () => [...this.#items].sort(bySource);
  all = (): readonly MarkdownDiagnostic[] => Object.freeze(this.#ordered());
  failure = ():
    | readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]]
    | null => partitionErrorFirstDiagnostics(this.#ordered());
  warnings = (): readonly MarkdownWarningDiagnostic[] =>
    Object.freeze(
      this.#ordered().filter(
        (d): d is MarkdownWarningDiagnostic => d.severity === 'warning'
      )
    );
}

export const createMarkdownSourceLocation = (
  node: IrNode,
  source: string
): MarkdownSourceLocation | undefined => {
  if (!node.position) return undefined;
  const { end, start } = node.position;
  const pt = (p: typeof start) => ({
    column: p.column,
    line: p.line,
    ...(p.offset === undefined ? {} : { offset: p.offset }),
  });
  const excerpt =
    start.offset !== undefined && end.offset !== undefined
      ? source.slice(start.offset, end.offset)
      : undefined;
  return deepFreeze({
    end: pt(end),
    ...(excerpt === undefined ? {} : { excerpt }),
    nodeType: node.type,
    start: pt(start),
  });
};

export const createMarkdownModelLocator = (
  document: Readonly<{
    children: readonly Descendant[];
    roots?: Readonly<Record<string, readonly Descendant[]>>;
  }>,
  { from = 0 }: Readonly<{ from?: number }> = {}
): ((node: Descendant) => MarkdownModelLocation | undefined) => {
  const locs = new WeakMap<object, MarkdownModelLocation>();
  const visit = (
    nodes: readonly Descendant[],
    path: readonly number[],
    root?: string,
    off = 0
  ) => {
    nodes.forEach((node, i) => {
      const p = Object.freeze([...path, off + i]);
      locs.set(
        node,
        Object.freeze({ path: p, ...(root === undefined ? {} : { root }) })
      );
      if (isElementNode(node)) visit(node.children, p, root);
    });
  };
  visit(document.children, [], undefined, from);
  for (const [root, nodes] of Object.entries(document.roots ?? {})) {
    visit(nodes, [], root);
  }
  return (node) => locs.get(node);
};

export const checkMarkdownTreeLimits = (
  root: IrNode,
  limits: MarkdownParseLimits,
  report: (d: MarkdownDiagnostic) => void,
  before = 0
): boolean => {
  const stack: Array<{ depth: number; node: IrNode }> = [
    { depth: 0, node: root },
  ];
  let nodes = before;
  for (let cur = stack.pop(); cur; cur = stack.pop()) {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      reportLimit(
        report,
        'maxNodes',
        nodes,
        limits.maxNodes,
        `Markdown contains more than ${limits.maxNodes} syntax nodes.`
      );
      return false;
    }
    if (cur.depth > limits.maxDepth) {
      reportMarkdownDepthLimit(cur.depth, limits.maxDepth, report);
      return false;
    }
    for (const c of cur.node.children ?? []) {
      stack.push({ depth: cur.depth + 1, node: c });
    }
  }
  return true;
};

export class ReportedMarkdownFailureError extends Error {
  override name = 'ReportedMarkdownFailureError';
}
export class MarkdownPluginConfigurationError extends TypeError {
  override name = 'MarkdownPluginConfigurationError';
}

export const utf8ByteLength = (
  text: string,
  prevHigh = false
): Readonly<{ bytes: number; endsHighSurrogate: boolean }> => {
  if (!text) return { bytes: 0, endsHighSurrogate: prevHigh };
  const joined =
    prevHigh && text.charCodeAt(0) >= 0xdc_00 && text.charCodeAt(0) <= 0xdf_ff;
  let bytes = joined ? 1 : 0;
  let endsHighSurrogate = false;
  for (let i = joined ? 1 : 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x8_00) bytes += 2;
    else if (c >= 0xd8_00 && c <= 0xdb_ff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
        if (i === text.length - 1) endsHighSurrogate = true;
      }
    } else bytes += 3;
  }
  return { bytes, endsHighSurrogate };
};
