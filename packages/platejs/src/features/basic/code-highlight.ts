import {
  childrenGet,
  decorationFacet,
  definePlugin,
  type Descendant,
  domLeafSpecFacet,
  type Editor,
  type ElementNode,
  getPluginStore,
  isElementNode,
  isTextNode,
  nodeGet,
  type NodeKey,
  type Path,
  pathEquals,
  type Plugin,
  pluginOptions,
  pluginStoreFacet,
  provide,
  valueGet,
} from '../../core';
import { debugWarn } from '../../core/debug';
import { CodeBlockPlugin } from './code-block';

/** Adapter interface for lowlight syntax highlighting instances. */
export interface CodeHighlightLowlight {
  readonly listLanguages?: () => readonly string[];
  readonly highlight: (
    lang: string,
    code: string
  ) => { readonly children: readonly any[] };
  readonly registered: (lang: string) => boolean;
}
/** Plugin state holding the active lowlight highlighter and default language. */
export interface CodeHighlightPluginState {
  readonly defaultLanguage?: string | null;
  readonly lowlight: CodeHighlightLowlight | null;
}

interface HighlightHastNode {
  readonly children?: readonly HighlightHastNode[];
  readonly properties?: Readonly<{ className?: string | readonly string[] }>;
  readonly type?: string;
  readonly value?: string;
}

interface CodeHighlightToken {
  readonly classes: readonly string[];
  readonly text: string;
}

interface CodeHighlightDecoration {
  readonly attributes: Readonly<{
    readonly className: string;
    readonly 'data-code-block-syntax': '';
  }>;
  readonly className: string;
  readonly key: string;
  readonly range: Readonly<{
    readonly anchor: Readonly<{ readonly offset: number; readonly path: Path }>;
    readonly focus: Readonly<{ readonly offset: number; readonly path: Path }>;
  }>;
}

interface CachedCodeBlockHighlight {
  readonly all: readonly CodeHighlightDecoration[];
  readonly text: string;
  readonly tokens: readonly CodeHighlightToken[];
  readonly shape: string;
  readonly byLeafPath: ReadonlyMap<string, readonly CodeHighlightDecoration[]>;
  readonly language: string | null;
  readonly lowlight: CodeHighlightLowlight;
  readonly pathKey: string;
}

const CODE_HIGHLIGHT_BLOCK_CACHE = new WeakMap<
  Editor,
  Map<string, CachedCodeBlockHighlight>
>();
const highlightObservers = new WeakMap<Editor, number>();

const isCodeBlockElementType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

const isCodeLineElementType = (type: string): boolean =>
  type === 'codeLine' || type === 'code_line' || type === 'code-line';

function parseHighlightHastNodes(
  nodes: readonly HighlightHastNode[],
  inheritedClasses: readonly string[] = [],
  out: CodeHighlightToken[] = []
): CodeHighlightToken[] {
  for (const node of nodes) {
    if (node.type === 'element') {
      const rawClass = node.properties?.className;
      const nextClasses = [
        ...inheritedClasses,
        ...(Array.isArray(rawClass)
          ? rawClass.map(String)
          : typeof rawClass === 'string'
            ? [rawClass]
            : []),
      ];
      if (Array.isArray(node.children)) {
        parseHighlightHastNodes(node.children, nextClasses, out);
      }
    } else if (node.type === 'text' && typeof node.value === 'string') {
      out.push({ classes: inheritedClasses, text: node.value });
    }
  }
  return out;
}

interface CodeLeafSpan {
  readonly end: number;
  readonly path: Path;
  readonly pathKey: string;
  readonly start: number;
}

function collectCodeBlockLeaves(
  block: ElementNode,
  blockPath: Path
): { readonly leaves: readonly CodeLeafSpan[]; readonly text: string } {
  const leaves: CodeLeafSpan[] = [];
  const parts: string[] = [];
  let offset = 0;

  const hasCodeLines = block.children.some(
    (child) => isElementNode(child) && isCodeLineElementType(child.type)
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

function computeCodeBlockDecorations(
  editor: Editor,
  block: ElementNode,
  blockPath: Path,
  lowlight: CodeHighlightLowlight,
  language: string | null
): CachedCodeBlockHighlight {
  let editorCache = CODE_HIGHLIGHT_BLOCK_CACHE.get(editor);
  if (!editorCache) {
    editorCache = new Map();
    CODE_HIGHLIGHT_BLOCK_CACHE.set(editor, editorCache);
  }
  const pathKey = blockPath.join(',');
  const { leaves, text } = collectCodeBlockLeaves(block, blockPath);
  const shape = leaves.map((leaf) => leaf.end).join(',');
  const key = String(editor.key(block) ?? pathKey);
  const prev = editorCache.get(key) ?? editorCache.get(`path:${pathKey}`);
  const existing =
    prev?.language === language && prev.lowlight === lowlight
      ? prev
      : undefined;
  const reusable = existing?.text === text ? existing : undefined;
  if (reusable?.pathKey === pathKey && reusable.shape === shape) {
    return reusable;
  }
  let tokens: readonly CodeHighlightToken[] = reusable?.tokens ?? [];

  const all: CodeHighlightDecoration[] = [];
  const byLeafPath = new Map<string, CodeHighlightDecoration[]>();

  if (
    language &&
    language !== 'plaintext' &&
    text.length > 0 &&
    leaves.length > 0
  ) {
    if (!reusable) {
      try {
        const result = lowlight.highlight(language, text);
        if (Array.isArray(result?.children)) {
          tokens = parseHighlightHastNodes(result.children);
        }
      } catch (error) {
        if (!lowlight.registered(language)) {
          debugWarn(
            editor,
            `Language "${language}" is not registered. Falling back to plaintext`
          );
        } else {
          debugWarn(
            editor,
            `Could not highlight with Highlight.js for language "${language}". Falling back to plaintext`,
            'CODE_HIGHLIGHT',
            error
          );
        }
      }
    }
    if (tokens.length > 0) {
      const attrsByClass = new Map<
        string,
        CodeHighlightDecoration['attributes']
      >();
      let cursor = 0;
      let leafIdx = 0;
      let tokenOrdinal = 0;
      for (const token of tokens) {
        const tokenStart = cursor;
        const tokenEnd = tokenStart + token.text.length;
        cursor = tokenEnd;
        if (tokenEnd <= tokenStart || token.classes.length === 0) continue;

        const className = token.classes.join(' ').trim();
        if (!className) continue;
        let attributes = attrsByClass.get(className);
        if (!attributes) {
          attributes = Object.freeze({
            className,
            'data-code-block-syntax': '' as const,
          });
          attrsByClass.set(className, attributes);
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
          const prior = existing?.all[tokenOrdinal];
          const start = sliceStart - leaf.start;
          const end = sliceEnd - leaf.start;
          const path = Object.freeze(leaf.path);
          const deco: CodeHighlightDecoration =
            prior &&
            prior.className === className &&
            prior.range.anchor.offset === start &&
            prior.range.focus.offset === end &&
            pathEquals(prior.range.anchor.path, path)
              ? prior
              : Object.freeze({
                  attributes,
                  className,
                  key: `${leaf.pathKey}:${tokenOrdinal}`,
                  range: Object.freeze({
                    anchor: Object.freeze({ offset: start, path }),
                    focus: Object.freeze({ offset: end, path }),
                  }),
                });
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
    }
  }

  const computed: CachedCodeBlockHighlight = {
    all: Object.freeze(all),
    tokens,
    text,
    shape,
    byLeafPath,
    language,
    lowlight,
    pathKey,
  };
  if (editorCache.size >= 512) {
    const oldest = editorCache.keys().next();
    if (!oldest.done) editorCache.delete(oldest.value);
  }
  editorCache.set(key, computed);
  editorCache.set(`path:${pathKey}`, computed);
  return computed;
}

const EMPTY_CODE_HIGHLIGHT_DECORATIONS: readonly CodeHighlightDecoration[] =
  Object.freeze([]);

const createBaseCodeHighlightPlugin = (codeBlockPlugin: Plugin) => {
  const plugin = definePlugin<
    Partial<CodeHighlightPluginState> & {
      readonly initialState?: Partial<CodeHighlightPluginState>;
    }
  >({
    build: ({ options }) => [
      provide(pluginStoreFacet, {
        initialState: () => ({
          defaultLanguage:
            options.defaultLanguage ??
            options.initialState?.defaultLanguage ??
            null,
          lowlight: options.lowlight ?? options.initialState?.lowlight ?? null,
        }),
        key: 'code-highlight',
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            editor,
            refresh,
          }: {
            readonly editor: Editor;
            readonly refresh: (opts?: unknown) => void;
          }) => {
            const store = getPluginStore<CodeHighlightPluginState>(
              editor,
              'code-highlight'
            );
            highlightObservers.set(
              editor,
              (highlightObservers.get(editor) ?? 0) + 1
            );
            const unsubscribe = store.subscribe(() => {
              CODE_HIGHLIGHT_BLOCK_CACHE.delete(editor);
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
                  if (isCodeBlockElementType(node.type)) {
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
            return () => {
              unsubscribe();
              const left = (highlightObservers.get(editor) ?? 1) - 1;
              if (left === 0) CODE_HIGHLIGHT_BLOCK_CACHE.delete(editor);
              highlightObservers.set(editor, left);
            };
          },
          read: ({
            editor,
            entry: [node, path],
          }: {
            readonly editor: Editor;
            readonly entry: readonly [Descendant, Path];
          }): readonly CodeHighlightDecoration[] => {
            const st = getPluginStore<Partial<CodeHighlightPluginState>>(
              editor,
              'code-highlight'
            ).snapshot();
            const opts = pluginOptions<
              Partial<CodeHighlightPluginState> & {
                readonly initialState?: Partial<CodeHighlightPluginState>;
              }
            >(editor, 'code-highlight');
            const lowlight =
              st?.lowlight ??
              opts?.lowlight ??
              opts?.initialState?.lowlight ??
              null;
            if (!lowlight || typeof lowlight.highlight !== 'function') {
              return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
            }
            const defaultLanguage =
              st?.defaultLanguage ?? opts?.defaultLanguage ?? null;

            if (isElementNode(node) && isCodeBlockElementType(node.type)) {
              const language =
                (typeof node.language === 'string' && node.language
                  ? node.language
                  : typeof node.lang === 'string' && node.lang
                    ? node.lang
                    : null) ?? defaultLanguage;
              return computeCodeBlockDecorations(
                editor,
                node,
                path,
                lowlight,
                language
              ).all;
            }

            if (!isTextNode(node) || path.length < 2) {
              return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
            }

            for (let len = path.length - 1; len >= 1; len -= 1) {
              const ancPath = path.slice(0, len);
              const anc = nodeGet(editor, ancPath);
              if (!anc || !isElementNode(anc)) continue;
              if (isCodeBlockElementType(anc.type)) {
                const language =
                  (typeof anc.language === 'string' && anc.language
                    ? anc.language
                    : typeof anc.lang === 'string' && anc.lang
                      ? anc.lang
                      : null) ?? defaultLanguage;
                const cached = computeCodeBlockDecorations(
                  editor,
                  anc,
                  ancPath,
                  lowlight,
                  language
                );
                return (
                  cached.byLeafPath.get(path.join(',')) ??
                  EMPTY_CODE_HIGHLIGHT_DECORATIONS
                );
              }
              if (!isCodeLineElementType(anc.type)) break;
            }

            return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
          },
        },
        pluginKey: 'code-highlight',
      }),
      provide(domLeafSpecFacet, (marks) =>
        typeof marks['code-highlight'] === 'string' && marks['code-highlight']
          ? {
              attrs: { 'data-code-highlight': marks['code-highlight'] },
              className: `hljs-${marks['code-highlight']}`,
              tags: ['span'],
            }
          : {}
      ),
    ],
    key: 'code-highlight',
    options: {
      defaultLanguage: null,
      lowlight: null,
    },
    requires: [codeBlockPlugin],
  });
  return plugin;
};

/** Core plugin providing syntax highlighting decorations for code blocks. */
export const BaseCodeHighlightPlugin =
  /*#__PURE__*/
  createBaseCodeHighlightPlugin(CodeBlockPlugin);
