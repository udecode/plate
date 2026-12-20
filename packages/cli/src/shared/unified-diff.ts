type DiffOp =
  | { kind: 'add'; line: string }
  | { kind: 'del'; line: string }
  | { kind: 'eq'; line: string };

type EditSpan = {
  end: number;
  replacement: string[];
  start: number;
};

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function diffLinesExact(
  before: readonly string[],
  after: readonly string[]
): DiffOp[] | null {
  let prefix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    before[prefix] === after[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = before.slice(prefix, before.length - suffix);
  const bMid = after.slice(prefix, after.length - suffix);

  const n = aMid.length;
  const m = bMid.length;

  // Bound DP table size so multi-thousand-line files fail closed for merges
  // and fall back cleanly for display diffs.
  if (n * m > 2_000_000) {
    return null;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: 'eq', line: before[i] });
  }

  const dp = new Int32Array((n + 1) * (m + 1));
  const stride = m + 1;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * stride + j] =
        aMid[i] === bMid[j]
          ? dp[(i + 1) * stride + (j + 1)] + 1
          : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
    }
  }

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (aMid[i] === bMid[j]) {
      ops.push({ kind: 'eq', line: aMid[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
      ops.push({ kind: 'del', line: aMid[i] });
      i += 1;
    } else {
      ops.push({ kind: 'add', line: bMid[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ kind: 'del', line: aMid[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ kind: 'add', line: bMid[j] });
    j += 1;
  }

  for (let k = before.length - suffix; k < before.length; k += 1) {
    ops.push({ kind: 'eq', line: before[k] });
  }

  return ops;
}

function diffLines(
  before: readonly string[],
  after: readonly string[]
): DiffOp[] {
  const exact = diffLinesExact(before, after);
  if (exact) return exact;

  const ops: DiffOp[] = [];
  for (const line of before) ops.push({ kind: 'del', line });
  for (const line of after) ops.push({ kind: 'add', line });
  return ops;
}

function extractEditSpans(ops: readonly DiffOp[]): EditSpan[] {
  const spans: EditSpan[] = [];
  let baseLine = 0;
  let i = 0;

  while (i < ops.length) {
    if (ops[i].kind === 'eq') {
      baseLine += 1;
      i += 1;
      continue;
    }

    const start = baseLine;
    const replacement: string[] = [];
    while (i < ops.length && ops[i].kind !== 'eq') {
      const op = ops[i];
      if (op.kind === 'del') {
        baseLine += 1;
      } else if (op.kind === 'add') {
        replacement.push(op.line);
      }
      i += 1;
    }
    spans.push({ end: baseLine, replacement, start });
  }

  return spans;
}

function stringArraysEqual(
  left: readonly string[],
  right: readonly string[]
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function detectEol(text: string): '\r\n' | '\n' | 'mixed' | 'none' {
  const hasCrlf = text.includes('\r\n');
  const withoutCrlf = hasCrlf ? text.replaceAll('\r\n', '') : text;
  const hasLf = withoutCrlf.includes('\n');
  const hasCr = withoutCrlf.includes('\r');
  if (hasCr) return 'mixed';
  if (hasCrlf && hasLf) return 'mixed';
  if (hasCrlf) return '\r\n';
  if (hasLf) return '\n';
  return 'none';
}

export type ThreeWayMergeResult = { content: string; ok: true } | { ok: false };

/**
 * Performs a fail-closed line-level three-way merge.
 * Succeeds only when local and upstream edits are identical or separated by at
 * least one unchanged base line; otherwise returns `{ ok: false }` without
 * emitting conflict markers.
 */
export function mergeThreeWay(
  baseText: string,
  localText: string,
  upstreamText: string
): ThreeWayMergeResult {
  if (localText === upstreamText) return { content: localText, ok: true };
  if (baseText === localText) return { content: upstreamText, ok: true };
  if (baseText === upstreamText) return { content: localText, ok: true };

  const eols = [
    detectEol(baseText),
    detectEol(localText),
    detectEol(upstreamText),
  ];
  if (eols.includes('mixed')) return { ok: false };
  const concreteEols = new Set(eols.filter((eol) => eol !== 'none'));
  if (concreteEols.size > 1) return { ok: false };
  const eol = concreteEols.has('\r\n') ? '\r\n' : '\n';

  const normalize = (text: string) =>
    eol === '\r\n' ? text.replaceAll('\r\n', '\n') : text;
  const normBase = normalize(baseText);
  const normLocal = normalize(localText);
  const normUpstream = normalize(upstreamText);

  const baseTrailing = normBase.endsWith('\n');
  const localTrailing = normLocal.endsWith('\n');
  const upstreamTrailing = normUpstream.endsWith('\n');
  const mergedTrailing =
    localTrailing !== baseTrailing ? localTrailing : upstreamTrailing;

  const baseLines = splitLines(normBase);
  const localOps = diffLinesExact(baseLines, splitLines(normLocal));
  const upstreamOps = diffLinesExact(baseLines, splitLines(normUpstream));
  if (!localOps || !upstreamOps) return { ok: false };

  const localSpans = extractEditSpans(localOps);
  const upstreamSpans = extractEditSpans(upstreamOps);

  const touchesEof = (spans: readonly EditSpan[]) =>
    spans.some((span) => span.end === baseLines.length);
  if (
    (localTrailing !== baseTrailing && touchesEof(upstreamSpans)) ||
    (upstreamTrailing !== baseTrailing && touchesEof(localSpans))
  ) {
    return { ok: false };
  }

  const mergedLines: string[] = [];
  let baseCursor = 0;
  let li = 0;
  let ui = 0;

  while (li < localSpans.length && ui < upstreamSpans.length) {
    const a = localSpans[li];
    const b = upstreamSpans[ui];

    if (
      a.start === b.start &&
      a.end === b.end &&
      stringArraysEqual(a.replacement, b.replacement)
    ) {
      mergedLines.push(
        ...baseLines.slice(baseCursor, a.start),
        ...a.replacement
      );
      baseCursor = a.end;
      li += 1;
      ui += 1;
    } else if (a.end < b.start) {
      mergedLines.push(
        ...baseLines.slice(baseCursor, a.start),
        ...a.replacement
      );
      baseCursor = a.end;
      li += 1;
    } else if (b.end < a.start) {
      mergedLines.push(
        ...baseLines.slice(baseCursor, b.start),
        ...b.replacement
      );
      baseCursor = b.end;
      ui += 1;
    } else {
      return { ok: false };
    }
  }

  while (li < localSpans.length) {
    const a = localSpans[li];
    mergedLines.push(...baseLines.slice(baseCursor, a.start), ...a.replacement);
    baseCursor = a.end;
    li += 1;
  }

  while (ui < upstreamSpans.length) {
    const b = upstreamSpans[ui];
    mergedLines.push(...baseLines.slice(baseCursor, b.start), ...b.replacement);
    baseCursor = b.end;
    ui += 1;
  }

  mergedLines.push(...baseLines.slice(baseCursor));

  if (mergedLines.length === 0) {
    return { content: '', ok: true };
  }

  const joined = mergedLines.join(eol);
  return {
    content: mergedTrailing ? `${joined}${eol}` : joined,
    ok: true,
  };
}

export function createUnifiedDiff(
  relPath: string,
  beforeText: string,
  afterText: string,
  contextLines = 3
): string {
  if (beforeText === afterText) return '';

  const before = splitLines(beforeText);
  const after = splitLines(afterText);
  const ops = diffLines(before, after);

  const changedIndices: number[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i].kind !== 'eq') changedIndices.push(i);
  }
  if (changedIndices.length === 0) return '';

  const hunks: Array<{ end: number; start: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = hunks.at(-1);
    if (prev && start <= prev.end + 1) {
      prev.end = end;
    } else {
      hunks.push({ end, start });
    }
  }

  const out: string[] = [`--- a/${relPath}`, `+++ b/${relPath}`];

  for (const hunk of hunks) {
    let oldLine = 1;
    let newLine = 1;
    for (let i = 0; i < hunk.start; i += 1) {
      const { kind } = ops[i];
      if (kind !== 'add') oldLine += 1;
      if (kind !== 'del') newLine += 1;
    }

    let oldCount = 0;
    let newCount = 0;
    const body: string[] = [];
    for (let i = hunk.start; i <= hunk.end; i += 1) {
      const op = ops[i];
      if (op.kind === 'eq') {
        oldCount += 1;
        newCount += 1;
        body.push(` ${op.line}`);
      } else if (op.kind === 'del') {
        oldCount += 1;
        body.push(`-${op.line}`);
      } else {
        newCount += 1;
        body.push(`+${op.line}`);
      }
    }

    const oldStart = oldCount === 0 ? oldLine - 1 : oldLine;
    const newStart = newCount === 0 ? newLine - 1 : newLine;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    out.push(...body);
  }

  return `${out.join('\n')}\n`;
}
