import {
  type Point,
  type Editor as CoreEditor,
  type ElementNode,
  type Path,
  decorationFacet,
  getPluginStore,
  isElementNode,
  type Descendant,
  isTextNode,
  type NodeKey,
  pluginOptions,
  provide,
  slotFacet,
  childrenGet,
  nodeGet,
  selectionGet,
  valueGet,
} from '../../../core';
import { runtimeDecoratorOps } from '../../../dom/mount-decorators';
import { withReactExtensions } from '../../../react/react-facets';
import { CodeHighlightPlugin as CoreCodeHighlightPlugin } from '../../root/base';

type FastCodeHighlightToken = Readonly<{
  readonly className: string;
  readonly end: number;
  readonly start: number;
}>;

type FastCodeHighlightDecoration = Readonly<{
  readonly attributes: Readonly<{
    readonly className: string;
    readonly 'data-code-block-syntax': '';
  }>;
  readonly className: string;
  readonly key: string;
  readonly range: Readonly<{
    readonly anchor: Point;
    readonly focus: Point;
  }>;
}>;

type FastCodeBlockHighlightCache = Readonly<{
  readonly all: readonly FastCodeHighlightDecoration[];
  readonly byLeafPath: ReadonlyMap<
    string,
    readonly FastCodeHighlightDecoration[]
  >;
  readonly language: string | null;
  readonly lowlight: unknown;
  readonly pathKey: string;
  readonly windowKey: string;
}>;

const FAST_CODE_HIGHLIGHT_FULL_CHAR_LIMIT = 24_000;

const FAST_CODE_HIGHLIGHT_CHUNK_LINES = 64;

const FAST_CODE_HIGHLIGHT_CHUNK_CACHE_MAX = 512;

const FAST_CODE_HIGHLIGHT_EMPTY: readonly FastCodeHighlightDecoration[] =
  Object.freeze([]);

const FAST_CODE_HIGHLIGHT_BLOCK_CACHE = new WeakMap<
  CoreEditor,
  WeakMap<ElementNode, FastCodeBlockHighlightCache>
>();

const FAST_CODE_HIGHLIGHT_CHUNK_CACHE = new WeakMap<
  object,
  Map<string, readonly FastCodeHighlightToken[]>
>();

const isFastCodeBlockType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

const isFastCodeLineType = (type: string): boolean =>
  type === 'codeLine' || type === 'code_line' || type === 'code-line';

function parseFastHighlightTokens(
  nodes: readonly unknown[]
): readonly FastCodeHighlightToken[] {
  const tokens: FastCodeHighlightToken[] = [];
  let cursor = 0;
  const visit = (
    list: readonly unknown[],
    inheritedClasses: readonly string[]
  ) => {
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const node = raw as {
        readonly children?: readonly unknown[];
        readonly properties?: { readonly className?: unknown };
        readonly type?: string;
        readonly value?: unknown;
      };
      if (node.type === 'text' && typeof node.value === 'string') {
        const len = node.value.length;
        if (len > 0 && inheritedClasses.length > 0) {
          const className = inheritedClasses.join(' ').trim();
          if (className) {
            tokens.push({ className, end: cursor + len, start: cursor });
          }
        }
        cursor += len;
      } else if (Array.isArray(node.children)) {
        const ownRaw = node.properties?.className;
        const ownClasses = Array.isArray(ownRaw)
          ? ownRaw.filter(
              (c): c is string => typeof c === 'string' && c.length > 0
            )
          : typeof ownRaw === 'string' && ownRaw.length > 0
            ? ownRaw.split(/\s+/).filter(Boolean)
            : [];
        const merged =
          ownClasses.length > 0
            ? [...inheritedClasses, ...ownClasses]
            : inheritedClasses;
        visit(node.children, merged);
      }
    }
  };
  visit(nodes, []);
  return tokens;
}

function tokenizeCodeChunk(
  lowlight: {
    readonly highlight: (
      language: string,
      value: string
    ) => { readonly children?: readonly unknown[] };
    readonly registered?: (language: string) => boolean;
  },
  language: string,
  text: string
): readonly FastCodeHighlightToken[] {
  let cache = FAST_CODE_HIGHLIGHT_CHUNK_CACHE.get(lowlight);
  if (!cache) {
    cache = new Map();
    FAST_CODE_HIGHLIGHT_CHUNK_CACHE.set(lowlight, cache);
  }
  const cacheKey = `${language}\0${text}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  let tokens: readonly FastCodeHighlightToken[] = [];
  try {
    if (
      typeof lowlight.registered !== 'function' ||
      lowlight.registered(language)
    ) {
      const res = lowlight.highlight(language, text);
      if (Array.isArray(res?.children) && res.children.length > 0) {
        tokens = parseFastHighlightTokens(res.children);
      }
    }
  } catch {
    tokens = [];
  }
  if (cache.size >= FAST_CODE_HIGHLIGHT_CHUNK_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(cacheKey, tokens);
  return tokens;
}

function collectFastCodeBlockLeaves(
  block: ElementNode,
  blockPath: Path
): {
  readonly leaves: ReadonlyArray<{
    readonly end: number;
    readonly path: Path;
    readonly pathKey: string;
    readonly start: number;
  }>;
  readonly text: string;
} {
  const leaves: Array<{
    readonly end: number;
    readonly path: Path;
    readonly pathKey: string;
    readonly start: number;
  }> = [];
  const parts: string[] = [];
  let offset = 0;
  const hasCodeLines = block.children.some(
    (ch) => isElementNode(ch) && isFastCodeLineType(ch.type)
  );
  const walk = (node: Descendant, path: Path) => {
    if (isTextNode(node)) {
      const len = node.text.length;
      leaves.push({
        end: offset + len,
        path,
        pathKey: path.join(','),
        start: offset,
      });
      parts.push(node.text);
      offset += len;
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...path, i]);
      }
    }
  };
  for (let i = 0; i < block.children.length; i += 1) {
    if (hasCodeLines && i > 0) {
      parts.push('\n');
      offset += 1;
    }
    walk(block.children[i], [...blockPath, i]);
  }
  return { leaves, text: parts.join('') };
}

function computeFastCodeBlockDecorations(
  editor: CoreEditor,
  block: ElementNode,
  blockPath: Path,
  lowlight: {
    readonly highlight: (
      language: string,
      value: string
    ) => { readonly children?: readonly unknown[] };
    readonly registered?: (language: string) => boolean;
  },
  language: string | null
): FastCodeBlockHighlightCache {
  let editorCache = FAST_CODE_HIGHLIGHT_BLOCK_CACHE.get(editor);
  if (!editorCache) {
    editorCache = new WeakMap();
    FAST_CODE_HIGHLIGHT_BLOCK_CACHE.set(editor, editorCache);
  }
  const pathKey = blockPath.join(',');
  const sel = selectionGet(editor);
  const selWindowKey = (() => {
    if (!sel || sel.kind !== 'text') return '';
    const aIn =
      sel.anchor.path.length > blockPath.length &&
      blockPath.every((v, i) => sel.anchor.path[i] === v);
    const fIn =
      sel.focus.path.length > blockPath.length &&
      blockPath.every((v, i) => sel.focus.path[i] === v);
    if (!aIn && !fIn) return '';
    const aBucket = aIn ? Math.floor(sel.anchor.offset / 2048) : -1;
    const fBucket = fIn ? Math.floor(sel.focus.offset / 2048) : -1;
    return `${aBucket}:${fBucket}`;
  })();

  const existing = editorCache.get(block);
  if (
    existing &&
    existing.language === language &&
    existing.lowlight === lowlight &&
    existing.pathKey === pathKey &&
    existing.windowKey === selWindowKey
  ) {
    return existing;
  }

  const all: FastCodeHighlightDecoration[] = [];
  const byLeafPath = new Map<string, FastCodeHighlightDecoration[]>();

  if (language && language !== 'plaintext') {
    const { leaves, text } = collectFastCodeBlockLeaves(block, blockPath);
    if (text.length > 0 && leaves.length > 0) {
      const attrsByClass = new Map<
        string,
        FastCodeHighlightDecoration['attributes']
      >();
      let leafIdx = 0;
      let tokenOrdinal = 0;

      const emitTokensAtOffset = (
        tokens: readonly FastCodeHighlightToken[],
        baseOffset: number
      ) => {
        for (const token of tokens) {
          const tokenStart = baseOffset + token.start;
          const tokenEnd = baseOffset + token.end;
          if (tokenEnd <= tokenStart) continue;
          let attributes = attrsByClass.get(token.className);
          if (!attributes) {
            attributes = Object.freeze({
              className: token.className,
              'data-code-block-syntax': '' as const,
            });
            attrsByClass.set(token.className, attributes);
          }
          while (leafIdx < leaves.length && leaves[leafIdx].end <= tokenStart) {
            leafIdx += 1;
          }
          for (
            let li = leafIdx;
            li < leaves.length && leaves[li].start < tokenEnd;
            li += 1
          ) {
            const leaf = leaves[li];
            const sliceStart = Math.max(tokenStart, leaf.start);
            const sliceEnd = Math.min(tokenEnd, leaf.end);
            if (sliceEnd <= sliceStart) continue;
            const deco: FastCodeHighlightDecoration = {
              attributes,
              className: token.className,
              key: `${leaf.pathKey}:${tokenOrdinal}`,
              range: {
                anchor: { offset: sliceStart - leaf.start, path: leaf.path },
                focus: { offset: sliceEnd - leaf.start, path: leaf.path },
              },
            };
            tokenOrdinal += 1;
            all.push(deco);
            let bucket = byLeafPath.get(leaf.pathKey);
            if (!bucket) {
              bucket = [];
              byLeafPath.set(leaf.pathKey, bucket);
            }
            bucket.push(deco);
          }
        }
      };

      if (text.length <= FAST_CODE_HIGHLIGHT_FULL_CHAR_LIMIT) {
        emitTokensAtOffset(tokenizeCodeChunk(lowlight, language, text), 0);
      } else {
        // Large code block fast path: split into fixed line chunks, memoize
        // unchanged chunks, and highlight only head, tail, and active caret
        // windows so typing into 10,000+ line blocks stays O(1) per keystroke.
        const lineStarts: number[] = [0];
        for (
          let idx = text.indexOf('\n');
          idx !== -1;
          idx = text.indexOf('\n', idx + 1)
        ) {
          lineStarts.push(idx + 1);
        }
        const totalLines = lineStarts.length;
        const totalChunks = Math.ceil(
          totalLines / FAST_CODE_HIGHLIGHT_CHUNK_LINES
        );
        const activeChunks = new Set<number>();
        const addChunkWindow = (centerLine: number, radiusLines: number) => {
          const fromLine = Math.max(0, centerLine - radiusLines);
          const toLine = Math.min(totalLines - 1, centerLine + radiusLines);
          const fromChunk = Math.floor(
            fromLine / FAST_CODE_HIGHLIGHT_CHUNK_LINES
          );
          const toChunk = Math.floor(toLine / FAST_CODE_HIGHLIGHT_CHUNK_LINES);
          for (let c = fromChunk; c <= toChunk; c += 1) activeChunks.add(c);
        };
        const offsetToLine = (charOff: number): number => {
          let lo = 0;
          let hi = totalLines - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lineStarts[mid] <= charOff) lo = mid;
            else hi = mid - 1;
          }
          return lo;
        };
        addChunkWindow(0, FAST_CODE_HIGHLIGHT_CHUNK_LINES);
        addChunkWindow(totalLines - 1, FAST_CODE_HIGHLIGHT_CHUNK_LINES);
        if (sel?.kind === 'text') {
          const resolveOffset = (pt: Point): number | null => {
            if (
              pt.path.length <= blockPath.length ||
              !blockPath.every((v, i) => pt.path[i] === v)
            ) {
              return null;
            }
            const ptKey = pt.path.join(',');
            for (const leaf of leaves) {
              if (leaf.pathKey === ptKey) {
                return Math.min(leaf.end, leaf.start + pt.offset);
              }
            }
            return null;
          };
          const aOff = resolveOffset(sel.anchor);
          const fOff = resolveOffset(sel.focus);
          if (aOff !== null) {
            addChunkWindow(offsetToLine(aOff), FAST_CODE_HIGHLIGHT_CHUNK_LINES);
          }
          if (fOff !== null) {
            addChunkWindow(offsetToLine(fOff), FAST_CODE_HIGHLIGHT_CHUNK_LINES);
          }
        }
        const orderedChunks = Array.from(activeChunks)
          .filter((c) => c >= 0 && c < totalChunks)
          .sort((a, b) => a - b);
        for (const chunkIdx of orderedChunks) {
          const startLine = chunkIdx * FAST_CODE_HIGHLIGHT_CHUNK_LINES;
          const endLine = Math.min(
            totalLines,
            startLine + FAST_CODE_HIGHLIGHT_CHUNK_LINES
          );
          const chunkStart = lineStarts[startLine];
          const chunkEnd =
            endLine < totalLines ? lineStarts[endLine] : text.length;
          if (chunkEnd <= chunkStart) continue;
          const chunkText = text.slice(chunkStart, chunkEnd);
          emitTokensAtOffset(
            tokenizeCodeChunk(lowlight, language, chunkText),
            chunkStart
          );
        }
      }
    }
  }

  const computed: FastCodeBlockHighlightCache = {
    all,
    byLeafPath,
    language,
    lowlight,
    pathKey,
    windowKey: selWindowKey,
  };
  editorCache.set(block, computed);
  return computed;
}

/** React plugin providing fast syntax-highlight decorations inside code blocks. */
export const CodeHighlightPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreCodeHighlightPlugin, () => [
    provide(slotFacet, {
      component: runtimeDecoratorOps,
      name: 'runtimeDecorators',
      pluginKey: CoreCodeHighlightPlugin.key,
    }),
    provide(decorationFacet, {
      decorate: {
        observe: ({
          editor,
          refresh,
        }: {
          readonly editor: CoreEditor;
          readonly refresh: (opts?: unknown) => void;
        }) => {
          const store = getPluginStore(editor, CoreCodeHighlightPlugin);
          return store.subscribe(() => {
            FAST_CODE_HIGHLIGHT_BLOCK_CACHE.delete(editor);
            const nodeKeys: NodeKey[] = [];
            const collectSubtreeKeys = (node: Descendant): void => {
              const key = editor.key(node);
              if (key !== null && key !== undefined) nodeKeys.push(key);
              if (isElementNode(node)) {
                for (const child of node.children) {
                  collectSubtreeKeys(child);
                }
              }
            };
            const visit = (nodes: readonly Descendant[]): void => {
              for (const node of nodes) {
                if (!isElementNode(node)) continue;
                if (isFastCodeBlockType(node.type)) {
                  collectSubtreeKeys(node);
                } else if (node.children.length > 0) {
                  visit(node.children);
                }
              }
            };
            visit(childrenGet(editor));
            const docRoots = valueGet(editor).roots;
            if (docRoots) {
              for (const rootNodes of Object.values(docRoots)) {
                if (Array.isArray(rootNodes)) visit(rootNodes);
              }
            }
            if (nodeKeys.length > 0) {
              refresh({ nodeKeys });
            }
          });
        },
        read: ({
          editor,
          entry: [node, path],
        }: {
          readonly editor: CoreEditor;
          readonly entry: readonly [Descendant, Path];
        }): readonly FastCodeHighlightDecoration[] => {
          const st = getPluginStore(
            editor,
            CoreCodeHighlightPlugin
          ).snapshot() as
            | {
                readonly defaultLanguage?: string | null;
                readonly lowlight?: unknown;
              }
            | undefined;
          const opts = pluginOptions(editor, CoreCodeHighlightPlugin) as
            | {
                readonly defaultLanguage?: string | null;
                readonly lowlight?: unknown;
              }
            | undefined;
          const lowlight = st?.lowlight ?? opts?.lowlight ?? null;
          if (
            !lowlight ||
            typeof lowlight !== 'object' ||
            !('highlight' in lowlight) ||
            typeof (lowlight as { readonly highlight?: unknown }).highlight !==
              'function'
          ) {
            return FAST_CODE_HIGHLIGHT_EMPTY;
          }
          const defaultLanguage =
            st?.defaultLanguage ?? opts?.defaultLanguage ?? null;
          const validLowlight = lowlight as {
            readonly highlight: (
              language: string,
              value: string
            ) => { readonly children?: readonly unknown[] };
            readonly registered?: (language: string) => boolean;
          };

          if (isElementNode(node) && isFastCodeBlockType(node.type)) {
            const language =
              (typeof node.language === 'string' && node.language
                ? node.language
                : typeof node.lang === 'string' && node.lang
                  ? node.lang
                  : null) ?? defaultLanguage;
            return computeFastCodeBlockDecorations(
              editor,
              node,
              path,
              validLowlight,
              language
            ).all;
          }

          if (!isTextNode(node) || path.length < 2) {
            return FAST_CODE_HIGHLIGHT_EMPTY;
          }

          for (let len = path.length - 1; len >= 1; len -= 1) {
            const ancPath = path.slice(0, len);
            const anc = nodeGet(editor, ancPath);
            if (!anc || !isElementNode(anc)) continue;
            if (isFastCodeBlockType(anc.type)) {
              const language =
                (typeof anc.language === 'string' && anc.language
                  ? anc.language
                  : typeof anc.lang === 'string' && anc.lang
                    ? anc.lang
                    : null) ?? defaultLanguage;
              const cached = computeFastCodeBlockDecorations(
                editor,
                anc,
                ancPath,
                validLowlight,
                language
              );
              return (
                cached.byLeafPath.get(path.join(',')) ??
                FAST_CODE_HIGHLIGHT_EMPTY
              );
            }
            if (!isFastCodeLineType(anc.type)) break;
          }

          return FAST_CODE_HIGHLIGHT_EMPTY;
        },
      },
      pluginKey: CoreCodeHighlightPlugin.key,
    }),
  ]);
