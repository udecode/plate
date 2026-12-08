import type {
  Descendant,
  Editor,
  EditorJsonValue,
  Element,
  NodeEntry,
  NodeTextRangeView,
  Path,
  Range,
  RootKey,
  Text,
} from '../index';
import { ElementApi, TextApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { iterateNodeTextMatches, resolveSearchRoots } from './cursor';
import {
  type CompiledQueryInternal,
  DEFAULT_MAX_MATCHES_PER_RUN,
  getCompiledQueryInternal,
} from './query';
import type {
  MatchNodesOptions,
  NodePattern,
  NodePatternMatch,
  SearchMatch,
  TextPattern,
  ValueMatcher,
} from './types';

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_OPS = new Set([
  'contains',
  'eq',
  'exists',
  'gt',
  'gte',
  'in',
  'lt',
  'lte',
  'neq',
  'regex',
]);

const assertNotAborted = (signal?: AbortSignal): void => {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException(
    'The structural match operation was aborted.',
    'AbortError'
  );
};

const isJsonEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }

    for (let i = 0; i < a.length; i += 1) {
      if (!isJsonEqual(a[i], b[i])) return false;
    }

    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aRec = a as Record<string, unknown>;
    const bRec = b as Record<string, unknown>;
    const aKeys = Object.keys(aRec);
    const bKeys = Object.keys(bRec);

    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.hasOwn(bRec, key) || !isJsonEqual(aRec[key], bRec[key])) {
        return false;
      }
    }

    return true;
  }

  return false;
};

const readOwnPath = (
  target: Record<string, unknown>,
  dotPath: string
): Readonly<{ found: boolean; value: unknown }> => {
  const parts = dotPath.split('.');
  let current: unknown = target;

  for (const part of parts) {
    if (part.length === 0 || FORBIDDEN_PATH_KEYS.has(part)) {
      return { found: false, value: undefined };
    }
    if (
      current === null ||
      typeof current !== 'object' ||
      !Object.hasOwn(current, part)
    ) {
      return { found: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[part];
  }

  return { found: true, value: current };
};

const compileMatcherRegex = (
  pattern: RegExp | string,
  flags?: string
): RegExp => {
  const rawSource = pattern instanceof RegExp ? pattern.source : pattern;
  const rawFlags =
    flags !== undefined
      ? flags
      : pattern instanceof RegExp
        ? pattern.flags
        : '';
  const safeFlags = rawFlags.replace(/[gy]/g, '');

  return new RegExp(rawSource, safeFlags);
};

const matchesValue = (
  found: boolean,
  actual: unknown,
  matcher: ValueMatcher
): boolean => {
  if (
    matcher === null ||
    typeof matcher === 'string' ||
    typeof matcher === 'number' ||
    typeof matcher === 'boolean'
  ) {
    return found && isJsonEqual(actual, matcher);
  }

  if (typeof matcher !== 'object' || Array.isArray(matcher)) {
    throw new TypeError(
      'Invalid ValueMatcher: plain object/array literals must use `{ op: "eq", value }`.'
    );
  }

  const { op } = matcher as { op?: unknown };

  if (typeof op !== 'string' || !VALID_OPS.has(op)) {
    throw new TypeError(
      `Invalid ValueMatcher operator "${String(op)}": object literals must use \`{ op: "eq", value }\`.`
    );
  }

  switch (op) {
    case 'exists': {
      const expected = (matcher as { value?: boolean }).value ?? true;

      return expected
        ? found && actual !== undefined
        : !found || actual === undefined;
    }
    case 'eq': {
      return (
        found &&
        isJsonEqual(actual, (matcher as { value: EditorJsonValue }).value)
      );
    }
    case 'neq': {
      return (
        !found ||
        !isJsonEqual(actual, (matcher as { value: EditorJsonValue }).value)
      );
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (!found) return false;
      const expected = (matcher as { value: EditorJsonValue }).value;

      if (
        (typeof actual !== 'number' && typeof actual !== 'string') ||
        (typeof expected !== 'number' && typeof expected !== 'string') ||
        typeof actual !== typeof expected
      ) {
        return false;
      }
      if (op === 'gt') return actual > expected;
      if (op === 'gte') return actual >= expected;
      if (op === 'lt') return actual < expected;

      return actual <= expected;
    }
    case 'in': {
      if (!found) return false;
      const { values } = matcher as { values: readonly EditorJsonValue[] };

      return values.some((candidate) => isJsonEqual(actual, candidate));
    }
    case 'contains': {
      if (!found) return false;
      const needle = (matcher as { value: EditorJsonValue }).value;

      if (typeof actual === 'string' && typeof needle === 'string') {
        return actual.includes(needle);
      }
      if (Array.isArray(actual)) {
        return actual.some((item) => isJsonEqual(item, needle));
      }

      return false;
    }
    case 'regex': {
      if (!found || typeof actual !== 'string') return false;
      const { flags, pattern } = matcher as {
        flags?: string;
        pattern: RegExp | string;
      };
      const regex = compileMatcherRegex(pattern, flags);

      return regex.test(actual);
    }
    default: {
      return false;
    }
  }
};

const compileTextPattern = (pattern: TextPattern): CompiledQueryInternal => {
  if (typeof pattern === 'string') {
    return getCompiledQueryInternal(pattern);
  }
  if (pattern instanceof RegExp) {
    return getCompiledQueryInternal(pattern.source, {
      caseSensitive: !pattern.ignoreCase,
      regexp: true,
    });
  }

  return getCompiledQueryInternal(pattern.query, {
    caseSensitive: pattern.caseSensitive,
    regexp: pattern.regexp,
    wholeWord: pattern.wholeWord,
  });
};

type CaptureMap = Map<string, NodeEntry[]>;

const addCapture = (captures: CaptureMap, name: string, entry: NodeEntry) => {
  let list = captures.get(name);

  if (!list) {
    list = [];
    captures.set(name, list);
  }
  list.push(entry);
};

const mergeCaptures = (target: CaptureMap, source: CaptureMap) => {
  for (const [key, entries] of source.entries()) {
    let list = target.get(key);

    if (!list) {
      list = [];
      target.set(key, list);
    }
    for (const entry of entries) {
      list.push(entry);
    }
  }
};

const freezeCaptures = (
  captures: CaptureMap
): Readonly<Record<string, readonly NodeEntry[]>> => {
  const out: Record<string, readonly NodeEntry[]> = Object.create(null);

  for (const [key, entries] of captures.entries()) {
    out[key] = Object.freeze(entries.slice());
  }

  return Object.freeze(out);
};

const inferPatternKind = (pattern: NodePattern): 'any' | 'element' | 'text' => {
  if (pattern.kind !== undefined) return pattern.kind;
  const elementOnly =
    pattern.type !== undefined ||
    pattern.hasChild !== undefined ||
    pattern.hasDescendant !== undefined;
  const textOnly = pattern.marks !== undefined;

  if (elementOnly && !textOnly) return 'element';
  if (textOnly && !elementOnly) return 'text';

  return 'any';
};

const stampRootRange = (range: Range, root: RootKey): Range =>
  root === MAIN_ROOT_KEY
    ? range
    : {
        anchor: { ...range.anchor, root },
        focus: { ...range.focus, root },
      };

const firstTextLeaf = (
  node: Descendant,
  path: Path
): NodeEntry<Text> | null => {
  if (TextApi.isText(node)) return [node, path];
  if (!ElementApi.isElement(node)) return null;

  for (let i = 0; i < node.children.length; i += 1) {
    const found = firstTextLeaf(node.children[i], path.concat(i));

    if (found) return found;
  }

  return null;
};

const lastTextLeaf = (node: Descendant, path: Path): NodeEntry<Text> | null => {
  if (TextApi.isText(node)) return [node, path];
  if (!ElementApi.isElement(node)) return null;

  for (let i = node.children.length - 1; i >= 0; i -= 1) {
    const found = lastTextLeaf(node.children[i], path.concat(i));

    if (found) return found;
  }

  return null;
};

const computeNodeRange = (
  node: Descendant,
  path: Path,
  root: RootKey,
  textMatch?: SearchMatch
): Range | null => {
  if (textMatch) return textMatch.range;
  if (TextApi.isText(node)) {
    return stampRootRange(
      {
        anchor: { offset: 0, path },
        focus: { offset: node.text.length, path },
      },
      root
    );
  }
  const first = firstTextLeaf(node, path);
  const last = lastTextLeaf(node, path);

  if (!first || !last) return null;

  return stampRootRange(
    {
      anchor: { offset: 0, path: first[1] },
      focus: { offset: last[0].text.length, path: last[1] },
    },
    root
  );
};

type EvalResult = Readonly<{
  captures: CaptureMap;
  matched: boolean;
  textMatch?: SearchMatch;
}>;

type EvalContext = Readonly<{
  blockId?: string;
  blockIndex: number;
  descendantMemo: WeakMap<object, Map<NodePattern, EvalResult>>;
  root: RootKey;
  schema?: NodeTextRangeView['schema'];
  textPatternCache: Map<TextPattern, CompiledQueryInternal>;
}>;

const NO_MATCH: EvalResult = Object.freeze({
  captures: new Map(),
  matched: false,
});

const evaluatePattern = (
  node: Descendant,
  path: Path,
  ancestors: ReadonlyArray<NodeEntry<Element>>,
  pattern: NodePattern,
  ctx: EvalContext
): EvalResult => {
  const isElement = ElementApi.isElement(node);
  const isText = TextApi.isText(node);
  const kind = inferPatternKind(pattern);

  if (kind === 'element' && !isElement) return NO_MATCH;
  if (kind === 'text' && !isText) return NO_MATCH;

  if (pattern.type !== undefined) {
    if (!isElement) return NO_MATCH;
    const nodeType = node.type;

    if (typeof pattern.type === 'string') {
      if (nodeType !== pattern.type) return NO_MATCH;
    } else if (!pattern.type.includes(nodeType)) {
      return NO_MATCH;
    }
  }

  if (pattern.marks !== undefined) {
    if (!isText) return NO_MATCH;
    const record = node as unknown as Record<string, unknown>;

    for (const [markKey, matcher] of Object.entries(pattern.marks)) {
      if (markKey === 'text' || FORBIDDEN_PATH_KEYS.has(markKey)) {
        return NO_MATCH;
      }
      const found = Object.hasOwn(record, markKey);

      if (!matchesValue(found, found ? record[markKey] : undefined, matcher)) {
        return NO_MATCH;
      }
    }
  }

  if (pattern.props !== undefined) {
    const record = node as unknown as Record<string, unknown>;

    for (const [propPath, matcher] of Object.entries(pattern.props)) {
      const { found, value } = readOwnPath(record, propPath);

      if (!matchesValue(found, value, matcher)) {
        return NO_MATCH;
      }
    }
  }

  const localCaptures: CaptureMap = new Map();
  let matchedText: SearchMatch | undefined;

  if (pattern.text !== undefined) {
    let compiled = ctx.textPatternCache.get(pattern.text);

    if (!compiled) {
      compiled = compileTextPattern(pattern.text);
      ctx.textPatternCache.set(pattern.text, compiled);
    }

    const iter = iterateNodeTextMatches(node, path, compiled, {
      blockId: ctx.blockId,
      blockIndex: ctx.blockIndex,
      maxMatchesPerRun: DEFAULT_MAX_MATCHES_PER_RUN,
      root: ctx.root,
      schema: ctx.schema,
    });
    const first = iter.next();

    if (first.done) return NO_MATCH;
    matchedText = first.value;
  }

  if (pattern.parent !== undefined) {
    const parentEntry = ancestors.at(-1);

    if (!parentEntry) return NO_MATCH;
    const [parentNode, parentPath] = parentEntry;
    const parentResult = evaluatePattern(
      parentNode,
      parentPath,
      ancestors.slice(0, -1),
      pattern.parent,
      ctx
    );

    if (!parentResult.matched) return NO_MATCH;
    mergeCaptures(localCaptures, parentResult.captures);
  }

  if (pattern.ancestor !== undefined) {
    let ancestorResult: EvalResult | null = null;

    for (let i = ancestors.length - 1; i >= 0; i -= 1) {
      const [ancNode, ancPath] = ancestors[i];
      const res = evaluatePattern(
        ancNode,
        ancPath,
        ancestors.slice(0, i),
        pattern.ancestor,
        ctx
      );

      if (res.matched) {
        ancestorResult = res;
        break;
      }
    }
    if (!ancestorResult) return NO_MATCH;
    mergeCaptures(localCaptures, ancestorResult.captures);
  }

  if (pattern.hasChild !== undefined) {
    if (!isElement) return NO_MATCH;
    const childAncestors = [...ancestors, [node, path] as NodeEntry<Element>];
    let childResult: EvalResult | null = null;

    for (let i = 0; i < node.children.length; i += 1) {
      const res = evaluatePattern(
        node.children[i],
        path.concat(i),
        childAncestors,
        pattern.hasChild,
        ctx
      );

      if (res.matched) {
        childResult = res;
        break;
      }
    }
    if (!childResult) return NO_MATCH;
    mergeCaptures(localCaptures, childResult.captures);
  }

  if (pattern.hasDescendant !== undefined) {
    if (!isElement) return NO_MATCH;
    const descendantResult = evaluateHasDescendant(
      node,
      path,
      ancestors,
      pattern.hasDescendant,
      ctx
    );

    if (!descendantResult.matched) return NO_MATCH;
    mergeCaptures(localCaptures, descendantResult.captures);
  }

  if (pattern.allOf !== undefined) {
    for (const sub of pattern.allOf) {
      const res = evaluatePattern(node, path, ancestors, sub, ctx);

      if (!res.matched) return NO_MATCH;
      mergeCaptures(localCaptures, res.captures);
      if (!matchedText && res.textMatch) matchedText = res.textMatch;
    }
  }

  if (pattern.anyOf !== undefined) {
    let anyResult: EvalResult | null = null;

    for (const sub of pattern.anyOf) {
      const res = evaluatePattern(node, path, ancestors, sub, ctx);

      if (res.matched) {
        anyResult = res;
        break;
      }
    }
    if (!anyResult) return NO_MATCH;
    mergeCaptures(localCaptures, anyResult.captures);
    if (!matchedText && anyResult.textMatch) matchedText = anyResult.textMatch;
  }

  if (pattern.not !== undefined) {
    const negated = evaluatePattern(node, path, ancestors, pattern.not, ctx);

    if (negated.matched) return NO_MATCH;
  }

  if (pattern.capture !== undefined) {
    addCapture(localCaptures, pattern.capture, [node, path]);
  }

  return {
    captures: localCaptures,
    matched: true,
    ...(matchedText !== undefined ? { textMatch: matchedText } : {}),
  };
};

const patternUsesAncestors = (pattern: NodePattern): boolean =>
  pattern.parent !== undefined ||
  pattern.ancestor !== undefined ||
  (pattern.allOf?.some(patternUsesAncestors) ?? false) ||
  (pattern.anyOf?.some(patternUsesAncestors) ?? false) ||
  (pattern.not !== undefined && patternUsesAncestors(pattern.not));

const evaluateHasDescendant = (
  element: Element,
  elementPath: Path,
  ancestors: ReadonlyArray<NodeEntry<Element>>,
  subpattern: NodePattern,
  ctx: EvalContext
): EvalResult => {
  const canMemoize = !patternUsesAncestors(subpattern);

  if (canMemoize) {
    const byPattern = ctx.descendantMemo.get(element);
    const cached = byPattern?.get(subpattern);

    if (cached) return cached;
  }

  const nextAncestors = [
    ...ancestors,
    [element, elementPath] as NodeEntry<Element>,
  ];
  let result: EvalResult = NO_MATCH;

  for (let i = 0; i < element.children.length; i += 1) {
    const child = element.children[i];
    const childPath = elementPath.concat(i);
    const direct = evaluatePattern(
      child,
      childPath,
      nextAncestors,
      subpattern,
      ctx
    );

    if (direct.matched) {
      result = direct;
      break;
    }
    if (ElementApi.isElement(child)) {
      const nested = evaluateHasDescendant(
        child,
        childPath,
        nextAncestors,
        subpattern,
        ctx
      );

      if (nested.matched) {
        result = nested;
        break;
      }
    }
  }

  if (canMemoize) {
    let byPattern = ctx.descendantMemo.get(element);

    if (!byPattern) {
      byPattern = new Map();
      ctx.descendantMemo.set(element, byPattern);
    }
    byPattern.set(subpattern, result);
  }

  return result;
};

/**
 * Pure-TypeScript structural AST pattern matcher yielding `NodePatternMatch`es in document order.
 * Supports type, own-property `ValueMatcher`s, leaf marks, streaming text checks, structural
 * combinators (`hasChild`, `hasDescendant`, `parent`, `ancestor`, `allOf`, `anyOf`, `not`),
 * and branch-isolated named captures.
 *
 * @yields {NodePatternMatch} Matching nodes with captures and nullable ranges.
 */
export function* matchNodes(
  source: Editor | NodeTextRangeView | readonly Descendant[],
  pattern: NodePattern,
  options?: MatchNodesOptions
): IterableIterator<NodePatternMatch> {
  assertNotAborted(options?.signal);

  const limit = options?.limit ?? Number.POSITIVE_INFINITY;

  if (limit <= 0) return;

  const maxDepth = options?.maxDepth ?? 64;
  const roots = resolveSearchRoots(source, options);
  const textPatternCache = new Map<TextPattern, CompiledQueryInternal>();

  let yielded = 0;

  for (const searchable of roots) {
    assertNotAborted(options?.signal);
    const descendantMemo = new WeakMap<object, Map<NodePattern, EvalResult>>();

    for (
      let blockIndex = 0;
      blockIndex < searchable.children.length;
      blockIndex += 1
    ) {
      assertNotAborted(options?.signal);
      const topBlock = searchable.children[blockIndex];

      if (!topBlock) continue;

      const blockId =
        ElementApi.isElement(topBlock) && typeof topBlock.id === 'string'
          ? topBlock.id
          : undefined;
      const ctx: EvalContext = {
        blockId,
        blockIndex,
        descendantMemo,
        root: searchable.root,
        schema: searchable.schema,
        textPatternCache,
      };

      const stack: Array<
        Readonly<{
          ancestors: ReadonlyArray<NodeEntry<Element>>;
          depth: number;
          node: Descendant;
          path: Path;
        }>
      > = [{ ancestors: [], depth: 0, node: topBlock, path: [blockIndex] }];

      while (stack.length > 0) {
        assertNotAborted(options?.signal);
        const frame = stack.pop();

        if (!frame) break;
        const evalResult = evaluatePattern(
          frame.node,
          frame.path,
          frame.ancestors,
          pattern,
          ctx
        );

        if (evalResult.matched) {
          const range = computeNodeRange(
            frame.node,
            frame.path,
            searchable.root,
            evalResult.textMatch
          );

          yield {
            ...(blockId !== undefined ? { blockId } : {}),
            blockIndex,
            captures: freezeCaptures(evalResult.captures),
            node: frame.node,
            path: frame.path,
            range,
            ...(searchable.root !== MAIN_ROOT_KEY
              ? { root: searchable.root }
              : {}),
            ...(evalResult.textMatch !== undefined
              ? { textMatch: evalResult.textMatch }
              : {}),
          };
          yielded += 1;
          if (yielded >= limit) return;
        }

        if (ElementApi.isElement(frame.node) && frame.depth < maxDepth) {
          const nextAncestors = [
            ...frame.ancestors,
            [frame.node, frame.path] as NodeEntry<Element>,
          ];

          for (let i = frame.node.children.length - 1; i >= 0; i -= 1) {
            stack.push({
              ancestors: nextAncestors,
              depth: frame.depth + 1,
              node: frame.node.children[i],
              path: frame.path.concat(i),
            });
          }
        }
      }
    }
  }
}
