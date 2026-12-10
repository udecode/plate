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
import { assertNotAborted, stampRoot } from './root-order';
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

const isJsonEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => isJsonEqual(item, b[i]))
    );
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aRec = a as Record<string, unknown>;
    const bRec = b as Record<string, unknown>;
    const aKeys = Object.keys(aRec);

    return (
      aKeys.length === Object.keys(bRec).length &&
      aKeys.every(
        (key) => Object.hasOwn(bRec, key) && isJsonEqual(aRec[key], bRec[key])
      )
    );
  }

  return false;
};

const readOwnPath = (
  target: Record<string, unknown>,
  parts: readonly string[]
): Readonly<{ found: boolean; value: unknown }> => {
  let current: unknown = target;

  for (const part of parts) {
    if (
      part.length === 0 ||
      FORBIDDEN_PATH_KEYS.has(part) ||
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

const matchesValue = (
  found: boolean,
  actual: unknown,
  matcher: ValueMatcher,
  regexCache: Map<ValueMatcher, RegExp>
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
      return (
        found &&
        (matcher as { values: readonly EditorJsonValue[] }).values.some((c) =>
          isJsonEqual(actual, c)
        )
      );
    }
    case 'contains': {
      if (!found) return false;
      const needle = (matcher as { value: EditorJsonValue }).value;

      return typeof actual === 'string' && typeof needle === 'string'
        ? actual.includes(needle)
        : Array.isArray(actual) && actual.some((i) => isJsonEqual(i, needle));
    }
    case 'regex': {
      if (!found || typeof actual !== 'string') return false;
      let regex = regexCache.get(matcher);

      if (!regex) {
        const { flags, pattern } = matcher as {
          flags?: string;
          pattern: RegExp | string;
        };
        const rawFlags =
          flags ?? (pattern instanceof RegExp ? pattern.flags : '');

        regex = new RegExp(
          pattern instanceof RegExp ? pattern.source : pattern,
          rawFlags.replace(/[gy]/g, '')
        );
        regexCache.set(matcher, regex);
      }

      return regex.test(actual);
    }
    default: {
      return false;
    }
  }
};

const compileTextPattern = (pattern: TextPattern): CompiledQueryInternal => {
  if (typeof pattern === 'string') return getCompiledQueryInternal(pattern);
  if (pattern instanceof RegExp) {
    return getCompiledQueryInternal(pattern.source, {
      caseSensitive: !pattern.ignoreCase,
      regexp: true,
    });
  }

  return getCompiledQueryInternal(pattern.query, pattern);
};

type CaptureMap = Map<string, NodeEntry[]>;

const mergeCaptures = (target: CaptureMap, source: CaptureMap): void => {
  for (const [key, entries] of source) {
    let list = target.get(key);

    if (!list) {
      list = [];
      target.set(key, list);
    }
    list.push(...entries);
  }
};

const freezeCaptures = (
  captures: CaptureMap
): Readonly<Record<string, readonly NodeEntry[]>> => {
  const out: Record<string, readonly NodeEntry[]> = Object.create(null);

  for (const [key, entries] of captures) {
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

  return elementOnly && !textOnly
    ? 'element'
    : textOnly && !elementOnly
      ? 'text'
      : 'any';
};

const boundaryTextLeaf = (
  node: Descendant,
  path: Path,
  fromEnd: boolean
): NodeEntry<Text> | null => {
  if (TextApi.isText(node)) return [node, path];
  if (!ElementApi.isElement(node)) return null;
  const { children } = node;

  for (
    let i = fromEnd ? children.length - 1 : 0;
    fromEnd ? i >= 0 : i < children.length;
    i += fromEnd ? -1 : 1
  ) {
    const found = boundaryTextLeaf(children[i], path.concat(i), fromEnd);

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
    return stampRoot(
      {
        anchor: { offset: 0, path },
        focus: { offset: node.text.length, path },
      },
      root
    );
  }
  const first = boundaryTextLeaf(node, path, false);
  const last = boundaryTextLeaf(node, path, true);

  return first && last
    ? stampRoot(
        {
          anchor: { offset: 0, path: first[1] },
          focus: { offset: last[0].text.length, path: last[1] },
        },
        root
      )
    : null;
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
  pathPartsCache: Map<string, readonly string[]>;
  regexCache: Map<ValueMatcher, RegExp>;
  root: RootKey;
  schema?: NodeTextRangeView['schema'];
  textPatternCache: Map<TextPattern, CompiledQueryInternal>;
  usesAncestorsCache: Map<NodePattern, boolean>;
}>;

const NO_MATCH: EvalResult = Object.freeze({
  captures: new Map(),
  matched: false,
});

const patternUsesAncestors = (
  pattern: NodePattern,
  cache: Map<NodePattern, boolean>
): boolean => {
  const cached = cache.get(pattern);

  if (cached !== undefined) return cached;
  const uses =
    pattern.parent !== undefined ||
    pattern.ancestor !== undefined ||
    (pattern.allOf?.some((sub) => patternUsesAncestors(sub, cache)) ?? false) ||
    (pattern.anyOf?.some((sub) => patternUsesAncestors(sub, cache)) ?? false) ||
    (pattern.not !== undefined && patternUsesAncestors(pattern.not, cache));

  cache.set(pattern, uses);

  return uses;
};

const evaluatePattern = (
  node: Descendant,
  path: Path,
  ancestors: Array<NodeEntry<Element>>,
  ancDepth: number,
  pattern: NodePattern,
  ctx: EvalContext
): EvalResult => {
  const isElement = ElementApi.isElement(node);
  const isText = TextApi.isText(node);
  const kind = inferPatternKind(pattern);

  if ((kind === 'element' && !isElement) || (kind === 'text' && !isText)) {
    return NO_MATCH;
  }

  if (pattern.type !== undefined) {
    if (!isElement) return NO_MATCH;
    if (
      typeof pattern.type === 'string'
        ? node.type !== pattern.type
        : !pattern.type.includes(node.type)
    ) {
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

      if (
        !matchesValue(
          found,
          found ? record[markKey] : undefined,
          matcher,
          ctx.regexCache
        )
      ) {
        return NO_MATCH;
      }
    }
  }

  if (pattern.props !== undefined) {
    const record = node as unknown as Record<string, unknown>;

    for (const [propPath, matcher] of Object.entries(pattern.props)) {
      let parts = ctx.pathPartsCache.get(propPath);

      if (!parts) {
        parts = propPath.split('.');
        ctx.pathPartsCache.set(propPath, parts);
      }
      const { found, value } = readOwnPath(record, parts);

      if (!matchesValue(found, value, matcher, ctx.regexCache)) {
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
    const first = iterateNodeTextMatches(node, path, compiled, {
      blockId: ctx.blockId,
      blockIndex: ctx.blockIndex,
      maxMatchesPerRun: DEFAULT_MAX_MATCHES_PER_RUN,
      root: ctx.root,
      schema: ctx.schema,
    }).next();

    if (first.done) return NO_MATCH;
    matchedText = first.value;
  }

  if (pattern.parent !== undefined) {
    if (ancDepth === 0) return NO_MATCH;
    const [parentNode, parentPath] = ancestors[ancDepth - 1];
    const res = evaluatePattern(
      parentNode,
      parentPath,
      ancestors,
      ancDepth - 1,
      pattern.parent,
      ctx
    );

    if (!res.matched) return NO_MATCH;
    mergeCaptures(localCaptures, res.captures);
  }

  if (pattern.ancestor !== undefined) {
    let matchedAnc: EvalResult | null = null;

    for (let i = ancDepth - 1; i >= 0; i -= 1) {
      const [ancNode, ancPath] = ancestors[i];
      const res = evaluatePattern(
        ancNode,
        ancPath,
        ancestors,
        i,
        pattern.ancestor,
        ctx
      );

      if (res.matched) {
        matchedAnc = res;
        break;
      }
    }
    if (!matchedAnc) return NO_MATCH;
    mergeCaptures(localCaptures, matchedAnc.captures);
  }

  if (pattern.hasChild !== undefined) {
    if (!isElement) return NO_MATCH;
    const saved = ancestors[ancDepth];

    ancestors[ancDepth] = [node, path];
    let matchedChild: EvalResult | null = null;

    try {
      for (let i = 0; i < node.children.length; i += 1) {
        const res = evaluatePattern(
          node.children[i],
          path.concat(i),
          ancestors,
          ancDepth + 1,
          pattern.hasChild,
          ctx
        );

        if (res.matched) {
          matchedChild = res;
          break;
        }
      }
    } finally {
      if (saved === undefined) ancestors.length = ancDepth;
      else ancestors[ancDepth] = saved;
    }
    if (!matchedChild) return NO_MATCH;
    mergeCaptures(localCaptures, matchedChild.captures);
  }

  if (pattern.hasDescendant !== undefined) {
    if (!isElement) return NO_MATCH;
    const res = evaluateHasDescendant(
      node,
      path,
      ancestors,
      ancDepth,
      pattern.hasDescendant,
      ctx
    );

    if (!res.matched) return NO_MATCH;
    mergeCaptures(localCaptures, res.captures);
  }

  if (pattern.allOf !== undefined) {
    for (const sub of pattern.allOf) {
      const res = evaluatePattern(node, path, ancestors, ancDepth, sub, ctx);

      if (!res.matched) return NO_MATCH;
      mergeCaptures(localCaptures, res.captures);
      if (!matchedText && res.textMatch) matchedText = res.textMatch;
    }
  }

  if (pattern.anyOf !== undefined) {
    let anyResult: EvalResult | null = null;

    for (const sub of pattern.anyOf) {
      const res = evaluatePattern(node, path, ancestors, ancDepth, sub, ctx);

      if (res.matched) {
        anyResult = res;
        break;
      }
    }
    if (!anyResult) return NO_MATCH;
    mergeCaptures(localCaptures, anyResult.captures);
    if (!matchedText && anyResult.textMatch) matchedText = anyResult.textMatch;
  }

  if (
    pattern.not !== undefined &&
    evaluatePattern(node, path, ancestors, ancDepth, pattern.not, ctx).matched
  ) {
    return NO_MATCH;
  }

  if (pattern.capture !== undefined) {
    let list = localCaptures.get(pattern.capture);

    if (!list) {
      list = [];
      localCaptures.set(pattern.capture, list);
    }
    list.push([node, path]);
  }

  return {
    captures: localCaptures,
    matched: true,
    ...(matchedText !== undefined ? { textMatch: matchedText } : {}),
  };
};

const evaluateHasDescendant = (
  element: Element,
  elementPath: Path,
  ancestors: Array<NodeEntry<Element>>,
  ancDepth: number,
  subpattern: NodePattern,
  ctx: EvalContext
): EvalResult => {
  const canMemoize = !patternUsesAncestors(subpattern, ctx.usesAncestorsCache);

  if (canMemoize) {
    const cached = ctx.descendantMemo.get(element)?.get(subpattern);

    if (cached) return cached;
  }

  const saved = ancestors[ancDepth];

  ancestors[ancDepth] = [element, elementPath];
  let result: EvalResult = NO_MATCH;

  try {
    for (let i = 0; i < element.children.length; i += 1) {
      const child = element.children[i];
      const childPath = elementPath.concat(i);
      const direct = evaluatePattern(
        child,
        childPath,
        ancestors,
        ancDepth + 1,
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
          ancestors,
          ancDepth + 1,
          subpattern,
          ctx
        );

        if (nested.matched) {
          result = nested;
          break;
        }
      }
    }
  } finally {
    if (saved === undefined) ancestors.length = ancDepth;
    else ancestors[ancDepth] = saved;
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
  const abortMsg = 'The structural match operation was aborted.';

  assertNotAborted(options?.signal, abortMsg);

  const limit = options?.limit ?? Number.POSITIVE_INFINITY;

  if (limit <= 0) return;

  const maxDepth = options?.maxDepth ?? 64;
  const roots = resolveSearchRoots(source, options);
  const textPatternCache = new Map<TextPattern, CompiledQueryInternal>();
  const pathPartsCache = new Map<string, readonly string[]>();
  const regexCache = new Map<ValueMatcher, RegExp>();
  const usesAncestorsCache = new Map<NodePattern, boolean>();
  const ancestors: Array<NodeEntry<Element>> = [];
  let yielded = 0;

  type WalkFrame =
    | Readonly<{ depth: number; kind: 'enter'; node: Descendant; path: Path }>
    | Readonly<{ depth: number; kind: 'exit' }>;

  for (const searchable of roots) {
    assertNotAborted(options?.signal, abortMsg);
    const descendantMemo = new WeakMap<object, Map<NodePattern, EvalResult>>();

    for (
      let blockIndex = 0;
      blockIndex < searchable.children.length;
      blockIndex += 1
    ) {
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
        pathPartsCache,
        regexCache,
        root: searchable.root,
        schema: searchable.schema,
        textPatternCache,
        usesAncestorsCache,
      };
      const stack: WalkFrame[] = [
        { depth: 0, kind: 'enter', node: topBlock, path: [blockIndex] },
      ];

      try {
        while (stack.length > 0) {
          assertNotAborted(options?.signal, abortMsg);
          const frame = stack.pop();

          if (!frame) break;
          if (frame.kind === 'exit') {
            ancestors.length = frame.depth;
            continue;
          }

          const evalResult = evaluatePattern(
            frame.node,
            frame.path,
            ancestors,
            frame.depth,
            pattern,
            ctx
          );

          if (evalResult.matched) {
            yield {
              ...(blockId !== undefined ? { blockId } : {}),
              blockIndex,
              captures: freezeCaptures(evalResult.captures),
              node: frame.node,
              path: frame.path,
              range: computeNodeRange(
                frame.node,
                frame.path,
                ctx.root,
                evalResult.textMatch
              ),
              ...(ctx.root !== MAIN_ROOT_KEY ? { root: ctx.root } : {}),
              ...(evalResult.textMatch !== undefined
                ? { textMatch: evalResult.textMatch }
                : {}),
            };
            yielded += 1;
            if (yielded >= limit) return;
          }

          if (ElementApi.isElement(frame.node) && frame.depth < maxDepth) {
            ancestors[frame.depth] = [frame.node, frame.path];
            stack.push({ depth: frame.depth, kind: 'exit' });
            for (let i = frame.node.children.length - 1; i >= 0; i -= 1) {
              stack.push({
                depth: frame.depth + 1,
                kind: 'enter',
                node: frame.node.children[i],
                path: frame.path.concat(i),
              });
            }
          }
        }
      } finally {
        ancestors.length = 0;
      }
    }
  }
}
