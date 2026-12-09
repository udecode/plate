import type { NodeKey, RootKey } from '../index';
import {
  type Diagnostic,
  type DiagnosticAction,
  type DiagnosticInput,
  type DiagnosticQuery,
  type DiagnosticTarget,
  SEVERITY_RANK,
} from './types';

export const targetBlockKey = (
  target: DiagnosticTarget
): NodeKey | undefined =>
  target.kind === 'block-text' || target.kind === 'node'
    ? target.blockKey
    : undefined;

export const targetBlockId = (target: DiagnosticTarget): string | undefined =>
  target.kind === 'block-text'
    ? target.blockId
    : target.kind === 'node'
      ? target.nodeId
      : target.kind === 'quote'
        ? target.anchor.hint?.start.elementId
        : undefined;

const targetRoot = (target: DiagnosticTarget): RootKey | undefined =>
  target.kind === 'record'
    ? undefined
    : target.kind === 'quote'
      ? target.anchor.root
      : target.root;

const sameActions = (
  a: readonly DiagnosticAction[],
  b: readonly DiagnosticAction[]
): boolean =>
  a.length === b.length &&
  a.every((left, index) => {
    const right = b[index];

    if (
      left.id !== right.id ||
      left.title !== right.title ||
      left.kind !== right.kind ||
      left.isPreferred !== right.isPreferred ||
      left.edit.kind !== right.edit.kind
    ) {
      return false;
    }

    if (
      left.edit.kind === 'replace-text' &&
      right.edit.kind === 'replace-text'
    ) {
      return (
        left.edit.text === right.edit.text &&
        left.edit.preserveMarks === right.edit.preserveMarks
      );
    }

    if (left.edit.kind === 'custom' && right.edit.kind === 'custom') {
      return left.edit.apply === right.edit.apply;
    }

    return false;
  });

const samePath = (a?: readonly number[], b?: readonly number[]): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    a.every((value, index) => value === b[index]));

const sameTarget = (a: DiagnosticTarget, b: DiagnosticTarget): boolean => {
  if (a.kind !== b.kind) return false;

  switch (a.kind) {
    case 'block-text': {
      const other = b as typeof a;

      return (
        a.blockKey === other.blockKey &&
        a.blockId === other.blockId &&
        a.start === other.start &&
        a.end === other.end &&
        a.root === other.root &&
        a.quote?.quote.exact === other.quote?.quote.exact
      );
    }
    case 'document': {
      return a.root === (b as typeof a).root;
    }
    case 'node': {
      const other = b as typeof a;

      return (
        a.blockKey === other.blockKey &&
        a.nodeId === other.nodeId &&
        a.root === other.root &&
        samePath(a.path, other.path)
      );
    }
    case 'quote': {
      const other = b as typeof a;

      return (
        a.anchor.root === other.anchor.root &&
        a.anchor.quote.exact === other.anchor.quote.exact &&
        a.anchor.quote.prefix === other.anchor.quote.prefix &&
        a.anchor.quote.suffix === other.anchor.quote.suffix &&
        a.anchor.hint?.start.elementId === other.anchor.hint?.start.elementId &&
        a.anchor.hint?.start.offset === other.anchor.hint?.start.offset
      );
    }
    case 'range': {
      const other = b as typeof a;

      return (
        a.root === other.root &&
        a.range.anchor.offset === other.range.anchor.offset &&
        a.range.focus.offset === other.range.focus.offset &&
        samePath(a.range.anchor.path, other.range.anchor.path) &&
        samePath(a.range.focus.path, other.range.focus.path)
      );
    }
    case 'record': {
      const other = b as typeof a;

      return (
        a.recordSet === other.recordSet &&
        a.recordId === other.recordId &&
        a.field === other.field
      );
    }
    default: {
      return false;
    }
  }
};

export const sameDiagnosticInput = (
  existing: Diagnostic,
  input: DiagnosticInput
): boolean =>
  existing.severity === input.severity &&
  existing.message === input.message &&
  existing.code === input.code &&
  existing.source === input.source &&
  existing.matchedText === input.matchedText &&
  existing.hasLazyActions === Boolean(input.hasLazyActions) &&
  sameTarget(existing.target, input.target) &&
  sameActions(existing.actions, input.actions ?? []) &&
  (existing.tags?.length ?? 0) === (input.tags?.length ?? 0) &&
  (existing.tags ?? []).every((tag, idx) => tag === input.tags?.[idx]) &&
  existing.data === input.data;

const toStringList = (
  value?: string | readonly string[]
): readonly string[] | null => {
  if (value === undefined) return null;

  return typeof value === 'string' ? [value] : value;
};

export const canonicalQueryKey = (query?: DiagnosticQuery): string => {
  if (!query) return '';

  const parts: string[] = [];

  if (query.docId !== undefined) {
    const docs = toStringList(query.docId) ?? [];

    parts.push(`d:${[...docs].sort().join('\u0001')}`);
  }
  if (query.owner !== undefined) {
    const owners = toStringList(query.owner) ?? [];

    parts.push(`o:${[...owners].sort().join('\u0001')}`);
  }
  if (query.severity !== undefined) {
    const sevs =
      typeof query.severity === 'string' ? [query.severity] : query.severity;

    parts.push(`s:${[...sevs].sort().join('\u0001')}`);
  }
  if (query.minSeverity !== undefined) parts.push(`m:${query.minSeverity}`);
  if (query.code !== undefined) parts.push(`c:${query.code}`);
  if (query.blockKey !== undefined) parts.push(`b:${query.blockKey}`);
  if (query.recordSet !== undefined) parts.push(`rs:${query.recordSet}`);
  if (query.recordId !== undefined) parts.push(`ri:${query.recordId}`);
  if (query.root !== undefined) parts.push(`r:${query.root}`);

  return parts.join('\u0002');
};

export const compareDiagnostics = (a: Diagnostic, b: Diagnostic): number => {
  if (a.docId !== b.docId) return a.docId < b.docId ? -1 : 1;

  const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];

  if (sevDiff !== 0) return sevDiff;
  if (a.owner !== b.owner) return a.owner < b.owner ? -1 : 1;

  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

export const matchesDiagnosticQuery = (
  diag: Diagnostic,
  query?: DiagnosticQuery
): boolean => {
  if (!query) return true;

  if (query.docId !== undefined) {
    if (typeof query.docId === 'string') {
      if (diag.docId !== query.docId) return false;
    } else if (!query.docId.includes(diag.docId)) {
      return false;
    }
  }

  if (query.owner !== undefined) {
    if (typeof query.owner === 'string') {
      if (diag.owner !== query.owner) return false;
    } else if (!query.owner.includes(diag.owner)) {
      return false;
    }
  }

  if (query.severity !== undefined) {
    if (typeof query.severity === 'string') {
      if (diag.severity !== query.severity) return false;
    } else if (!query.severity.includes(diag.severity)) {
      return false;
    }
  }

  if (
    query.minSeverity !== undefined &&
    SEVERITY_RANK[diag.severity] < SEVERITY_RANK[query.minSeverity]
  ) {
    return false;
  }

  if (query.code !== undefined && diag.code !== query.code) return false;

  if (
    query.blockKey !== undefined &&
    targetBlockKey(diag.target) !== query.blockKey
  ) {
    return false;
  }

  if (
    query.recordSet !== undefined &&
    (diag.target.kind !== 'record' || diag.target.recordSet !== query.recordSet)
  ) {
    return false;
  }

  if (
    query.recordId !== undefined &&
    (diag.target.kind !== 'record' || diag.target.recordId !== query.recordId)
  ) {
    return false;
  }

  if (query.root !== undefined) {
    const diagRoot = targetRoot(diag.target);

    if (diagRoot !== query.root) return false;
  }

  return true;
};
