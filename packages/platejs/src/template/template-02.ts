import {
  DEFAULT_LIMITS,
  type FlattenedFieldEntry,
  isFilledValue,
  isPlainObject,
  isSafeTemplatePath,
  type TemplateCompileProblem,
  type TemplateFieldValue,
  TOKEN_RE,
} from './template-01';

export function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return (
    isPlainObject(node) &&
    typeof node.text === 'string' &&
    !Array.isArray(node.children)
  );
}

function sameTextMarks(
  left: Record<string, unknown>,
  right: Record<string, unknown>
): boolean {
  const leftKeys = Object.keys(left).filter((key) => key !== 'text');
  const rightKeys = Object.keys(right).filter((key) => key !== 'text');
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) {
      return false;
    }
  }
  return true;
}

export function coalesceAdjacentTextLeaves(
  children: readonly unknown[],
  maxTextLength?: number,
  onLimitExceeded?: () => void
): unknown[] {
  const merged: unknown[] = [];
  for (const child of children) {
    const prev = merged.at(-1);
    if (isTextLeaf(prev) && isTextLeaf(child) && sameTextMarks(prev, child)) {
      const combinedLength = prev.text.length + child.text.length;
      if (maxTextLength !== undefined && combinedLength > maxTextLength) {
        onLimitExceeded?.();
        merged[merged.length - 1] = {
          ...prev,
          text: `${prev.text}${child.text}`.slice(0, maxTextLength),
        };
      } else {
        merged[merged.length - 1] = { ...prev, text: prev.text + child.text };
      }
    } else {
      merged.push(child);
    }
  }
  return merged;
}

export function formatScalarForText(
  value: unknown,
  maxLength?: number,
  onOverflow?: () => void
): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') {
    if (maxLength !== undefined && value.length > maxLength) {
      onOverflow?.();
      return value.slice(0, maxLength);
    }
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    const parts: string[] = [];
    let len = 0;
    for (const entry of value) {
      const remaining =
        maxLength !== undefined ? Math.max(0, maxLength - len) : undefined;
      const formatted = formatScalarForText(entry, remaining, onOverflow);
      if (formatted.length === 0) continue;
      const sep = parts.length > 0 ? 2 : 0;
      if (maxLength !== undefined && len + sep + formatted.length > maxLength) {
        onOverflow?.();
        break;
      }
      parts.push(formatted);
      len += sep + formatted.length;
    }
    return parts.join(', ');
  }
  return '';
}

export function fitsTemplateFieldValue(
  node: Record<string, unknown>,
  value: unknown
): value is TemplateFieldValue {
  const { kind } = node;
  switch (kind) {
    case 'text': {
      return typeof value === 'string' && !/[\n\r]/.test(value);
    }
    case 'initials':
    case 'signature': {
      return typeof value === 'string';
    }
    case 'number': {
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        !Object.is(value, -0)
      );
    }
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
      }
      const parsed = new Date(`${value}T00:00:00.000Z`);
      return (
        !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().startsWith(value)
      );
    }
    case 'checkbox': {
      return typeof value === 'boolean';
    }
    case 'choice': {
      if (typeof value !== 'string') return false;
      const options = Array.isArray(node.options) ? node.options : [];
      return options.some((opt) => isPlainObject(opt) && opt.value === value);
    }
    case 'multiple': {
      if (!Array.isArray(value)) return false;
      const options = Array.isArray(node.options) ? node.options : [];
      const allowed = new Set(
        options
          .filter(
            (opt): opt is Record<string, unknown> =>
              isPlainObject(opt) && typeof opt.value === 'string'
          )
          .map((opt) => opt.value as string)
      );
      const seen = new Set<string>();
      for (const entry of value) {
        if (
          typeof entry !== 'string' ||
          !allowed.has(entry) ||
          seen.has(entry)
        ) {
          return false;
        }
        seen.add(entry);
      }
      if (typeof node.max === 'number' && value.length > node.max) return false;
      return true;
    }
    default: {
      return false;
    }
  }
}

export function formatFieldForFlattenedText(
  node: Record<string, unknown>,
  value: TemplateFieldValue,
  maxLength?: number,
  onOverflow?: () => void
): string {
  const { kind } = node;
  if (kind === 'choice' && Array.isArray(node.options)) {
    const match = node.options.find(
      (opt) => isPlainObject(opt) && opt.value === value
    );
    if (isPlainObject(match) && typeof match.label === 'string') {
      if (maxLength !== undefined && match.label.length > maxLength) {
        onOverflow?.();
        return match.label.slice(0, maxLength);
      }
      return match.label;
    }
  }
  if (
    kind === 'multiple' &&
    Array.isArray(value) &&
    Array.isArray(node.options)
  ) {
    const labels = new Map<string, string>();
    for (const opt of node.options) {
      if (
        isPlainObject(opt) &&
        typeof opt.value === 'string' &&
        typeof opt.label === 'string'
      ) {
        labels.set(opt.value, opt.label);
      }
    }
    const parts: string[] = [];
    let len = 0;
    for (const item of value) {
      const label = labels.get(item) ?? item;
      const sep = parts.length > 0 ? 2 : 0;
      if (maxLength !== undefined && len + sep + label.length > maxLength) {
        onOverflow?.();
        break;
      }
      parts.push(label);
      len += sep + label.length;
    }
    return parts.join(', ');
  }
  return formatScalarForText(value, maxLength, onOverflow);
}

export function extractFieldConditionRefs(condition: unknown): string[] {
  if (!isPlainObject(condition)) return [];
  if (Array.isArray(condition.all)) {
    return condition.all.flatMap((entry) => extractFieldConditionRefs(entry));
  }
  if (Array.isArray(condition.any)) {
    return condition.any.flatMap((entry) => extractFieldConditionRefs(entry));
  }
  if (typeof condition.ref === 'string') return [condition.ref];
  return [];
}

export function remapFieldConditionRefs(
  condition: unknown,
  renameMap: ReadonlyMap<string, string>
): unknown {
  if (!isPlainObject(condition)) return condition;
  if (Array.isArray(condition.all)) {
    return {
      ...condition,
      all: condition.all.map((entry) =>
        remapFieldConditionRefs(entry, renameMap)
      ),
    };
  }
  if (Array.isArray(condition.any)) {
    return {
      ...condition,
      any: condition.any.map((entry) =>
        remapFieldConditionRefs(entry, renameMap)
      ),
    };
  }
  if (typeof condition.ref === 'string') {
    const mapped = renameMap.get(condition.ref);
    return mapped ? { ...condition, ref: mapped } : { ...condition };
  }
  return condition;
}

function evaluateFieldTestAgainstNoAnswer(
  test: Record<string, unknown>
): boolean {
  switch (test.test) {
    case 'blank':
    case 'not-equals':
    case 'not-includes': {
      return true;
    }
    default: {
      return false;
    }
  }
}

function isFieldFilledValue(value: TemplateFieldValue, kind?: string): boolean {
  if (kind === 'checkbox' || typeof value === 'boolean') {
    return value === true;
  }
  return isFilledValue(value);
}

function evaluateFieldTestAgainstValue(
  test: Record<string, unknown>,
  entry: FlattenedFieldEntry
): boolean {
  const { kind, value } = entry;
  switch (test.test) {
    case 'filled': {
      return isFieldFilledValue(value, kind);
    }
    case 'blank': {
      return !isFieldFilledValue(value, kind);
    }
    case 'equals': {
      return value === test.value;
    }
    case 'not-equals': {
      return value !== test.value;
    }
    case 'above': {
      if (typeof value === 'number' && typeof test.value === 'number') {
        return value > test.value;
      }
      if (typeof value === 'string' && typeof test.value === 'string') {
        return value > test.value;
      }
      return false;
    }
    case 'below': {
      if (typeof value === 'number' && typeof test.value === 'number') {
        return value < test.value;
      }
      if (typeof value === 'string' && typeof test.value === 'string') {
        return value < test.value;
      }
      return false;
    }
    case 'includes': {
      return Array.isArray(value) && typeof test.value === 'string'
        ? value.includes(test.value)
        : false;
    }
    case 'not-includes': {
      return Array.isArray(value) && typeof test.value === 'string'
        ? !value.includes(test.value)
        : true;
    }
    default: {
      return false;
    }
  }
}

export function foldFieldConditionForSurvivingTargets(
  condition: unknown,
  survivingFieldIds: ReadonlySet<string>,
  flattenedValues: ReadonlyMap<string, FlattenedFieldEntry>
):
  | { kind: 'always-false' }
  | { kind: 'always-true' }
  | { condition: unknown; kind: 'keep' } {
  if (!isPlainObject(condition)) return { condition, kind: 'keep' };

  const evalLeaf = (
    leaf: Record<string, unknown>
  ):
    | { kind: 'bool'; value: boolean }
    | { kind: 'keep'; test: Record<string, unknown> } => {
    const ref = typeof leaf.ref === 'string' ? leaf.ref : '';
    if (survivingFieldIds.has(ref)) {
      return { kind: 'keep', test: leaf };
    }
    const flattened = flattenedValues.get(ref);
    if (flattened !== undefined) {
      return {
        kind: 'bool',
        value: evaluateFieldTestAgainstValue(leaf, flattened),
      };
    }
    return { kind: 'bool', value: evaluateFieldTestAgainstNoAnswer(leaf) };
  };

  if (Array.isArray(condition.all)) {
    const kept: Array<Record<string, unknown>> = [];
    for (const entry of condition.all) {
      if (!isPlainObject(entry)) continue;
      const res = evalLeaf(entry);
      if (res.kind === 'bool') {
        if (!res.value) return { kind: 'always-false' };
      } else {
        kept.push(res.test);
      }
    }
    if (kept.length === 0) return { kind: 'always-true' };
    if (kept.length === 1) return { condition: kept[0], kind: 'keep' };
    return { condition: { all: kept }, kind: 'keep' };
  }

  if (Array.isArray(condition.any)) {
    const kept: Array<Record<string, unknown>> = [];
    for (const entry of condition.any) {
      if (!isPlainObject(entry)) continue;
      const res = evalLeaf(entry);
      if (res.kind === 'bool') {
        if (res.value) return { kind: 'always-true' };
      } else {
        kept.push(res.test);
      }
    }
    if (kept.length === 0) return { kind: 'always-false' };
    if (kept.length === 1) return { condition: kept[0], kind: 'keep' };
    return { condition: { any: kept }, kind: 'keep' };
  }

  const single = evalLeaf(condition);
  if (single.kind === 'bool') {
    return single.value ? { kind: 'always-true' } : { kind: 'always-false' };
  }
  return { condition: single.test, kind: 'keep' };
}

export function collectFieldIdsInSubtree(
  node: unknown,
  fieldType: string,
  out: Set<string>,
  maxDepth: number = DEFAULT_LIMITS.maxDepth,
  depth = 0
): void {
  if (depth > maxDepth || !isPlainObject(node)) return;
  if (node.type === fieldType && typeof node.fieldId === 'string') {
    out.add(node.fieldId);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectFieldIdsInSubtree(child, fieldType, out, maxDepth, depth + 1);
    }
  }
}

export function findUnbalancedBraces(text: string): boolean {
  const stripped = text.replaceAll(TOKEN_RE, '');
  return stripped.includes('{{') || stripped.includes('}}');
}

export function extractTextTokens(
  text: string,
  path: ReadonlyArray<number | string>,
  problems: TemplateCompileProblem[]
): string[] {
  const tokens: string[] = [];
  if (findUnbalancedBraces(text)) {
    problems.push({
      code: 'invalid-token',
      detail: 'Unclosed or malformed {{variable}} token in text.',
      path,
    });
  }
  TOKEN_RE.lastIndex = 0;
  let match = TOKEN_RE.exec(text);
  while (match !== null) {
    const raw = match[1]?.trim() ?? '';
    if (!isSafeTemplatePath(raw)) {
      const invalidRaw: string = raw;
      problems.push({
        code: 'invalid-token',
        detail: `Invalid template token "${invalidRaw}".`,
        path,
      });
    } else {
      tokens.push(raw);
    }
    match = TOKEN_RE.exec(text);
  }
  return tokens;
}

export function makeEmptyParagraph(
  paragraphType: string
): Record<string, unknown> {
  return { children: [{ text: '' }], type: paragraphType };
}
