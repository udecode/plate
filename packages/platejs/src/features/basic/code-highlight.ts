import {
  type ConfiguredNode,
  decorationFacet,
  type DecorationEntry,
  definePlugin,
  type DefinitionNode,
  domLeafSpecFacet,
  draw,
  type Editor,
  elementOf,
  getPluginStore,
  isElementNode,
  type NodeKey,
  pluginOptions,
  pluginStoreFacet,
  provide,
  span,
  textOf,
} from '../../core';
import { CodeBlockPlugin } from './code-block';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

interface HighlightHastNode {
  readonly children?: readonly HighlightHastNode[];
  readonly properties?: Readonly<{ className?: string | readonly string[] }>;
  readonly type?: string;
  readonly value?: string;
}

/** Adapter interface for lowlight syntax highlighting instances. */
export interface CodeHighlightLowlight {
  readonly listLanguages?: () => readonly string[];
  readonly highlight: (
    lang: string,
    code: string
  ) => { readonly children: readonly HighlightHastNode[] };
  readonly registered: (lang: string) => boolean;
}

/** Plugin state holding the active lowlight highlighter and default language. */
export interface CodeHighlightPluginState {
  readonly defaultLanguage?: string | null;
  readonly lowlight: CodeHighlightLowlight | null;
}

interface CodeHighlightToken {
  readonly classes: readonly string[];
  readonly text: string;
}

interface CachedCodeBlockHighlight {
  readonly language: string | null;
  readonly lowlight: CodeHighlightLowlight;
  readonly text: string;
  readonly tokens: readonly CodeHighlightToken[];
}

const CODE_HIGHLIGHT_BLOCK_CACHE = new WeakMap<
  Editor,
  Map<NodeKey, CachedCodeBlockHighlight>
>();

const isCodeBlockElementType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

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

function getTokensForCodeBlock(
  editor: Editor,
  key: NodeKey,
  text: string,
  lowlight: CodeHighlightLowlight,
  language: string | null
): readonly CodeHighlightToken[] {
  if (!language || language === 'plaintext' || text.length === 0) return [];
  let editorCache = CODE_HIGHLIGHT_BLOCK_CACHE.get(editor);
  if (!editorCache) {
    editorCache = new Map();
    CODE_HIGHLIGHT_BLOCK_CACHE.set(editor, editorCache);
  }
  const existing = editorCache.get(key);
  if (
    existing &&
    existing.language === language &&
    existing.lowlight === lowlight &&
    existing.text === text
  ) {
    return existing.tokens;
  }

  let tokens: readonly CodeHighlightToken[] = [];
  try {
    const result = lowlight.highlight(language, text);
    if (Array.isArray(result?.children)) {
      tokens = parseHighlightHastNodes(result.children);
    }
  } catch {
    tokens = [];
  }

  if (editorCache.size >= 512) {
    const oldest = editorCache.keys().next();
    if (!oldest.done) editorCache.delete(oldest.value);
  }
  editorCache.set(key, { language, lowlight, text, tokens });
  return tokens;
}

const createBaseCodeHighlightPlugin = (
  codeBlockPlugin: DefinitionNode | ConfiguredNode
) =>
  definePlugin<Partial<CodeHighlightPluginState>>({
    build: ({ options }) => [
      provide(pluginStoreFacet, {
        initialState: () => ({
          defaultLanguage: options.defaultLanguage ?? null,
          lowlight: options.lowlight ?? null,
        }),
        key: 'code-highlight',
      }),
      provide(decorationFacet, {
        decorate: ({ editor, state, visible }) => {
          const st = getPluginStore(
            editor,
            'code-highlight'
          ).get() as Partial<CodeHighlightPluginState>;
          const opts = pluginOptions<Partial<CodeHighlightPluginState>>(
            editor,
            'code-highlight'
          );
          const lowlight = st.lowlight ?? opts?.lowlight ?? null;
          if (!lowlight || typeof lowlight.highlight !== 'function') return [];
          const defaultLanguage =
            st.defaultLanguage ?? opts?.defaultLanguage ?? null;

          const out: Decoration[] = [];
          const seen = new Set<NodeKey>();
          for (const range of visible) {
            for (const [key, , node] of state.doc.nodes(range)) {
              if (seen.has(key) || !isElementNode(node)) continue;
              if (!isCodeBlockElementType(node.type)) continue;
              seen.add(key);
              const block = elementOf(state, key);
              if (!block) continue;
              const language =
                (typeof node.language === 'string' && node.language
                  ? node.language
                  : typeof node.lang === 'string' && node.lang
                    ? node.lang
                    : null) ?? defaultLanguage;
              const text = textOf(state, key);
              const tokens = getTokensForCodeBlock(
                editor,
                key,
                text,
                lowlight,
                language
              );
              let cursor = block.start;
              for (const token of tokens) {
                const end = cursor + token.text.length;
                if (end > cursor && token.classes.length > 0) {
                  const className = token.classes.join(' ').trim();
                  if (className) {
                    out.push({
                      kind: 'mark',
                      range: span(cursor, end, block.root),
                      spec: draw({
                        attrs: { 'data-code-block-syntax': '' },
                        className,
                        tag: 'span',
                      }),
                    });
                  }
                }
                cursor = end;
              }
            }
          }
          return out;
        },
        observe: ({ editor, refresh }) => {
          const store = getPluginStore(editor, 'code-highlight');
          return store.subscribe(() => {
            CODE_HIGHLIGHT_BLOCK_CACHE.delete(editor);
            refresh();
          });
        },
        pluginKey: 'code-highlight',
      }),
      provide(domLeafSpecFacet, {
        renderer: (value) =>
          typeof value === 'string' && value
            ? draw({
                attrs: { 'data-code-highlight': value },
                className: `hljs-${value}`,
                tag: 'span',
              })
            : null,
        type: 'code-highlight',
      }),
    ],
    key: 'code-highlight',
    options: {
      defaultLanguage: null,
      lowlight: null,
    },
    requires: [codeBlockPlugin],
  });

/** Core plugin providing syntax highlighting decorations for code blocks. */
export const CodeHighlightPlugin =
  /*#__PURE__*/
  createBaseCodeHighlightPlugin(CodeBlockPlugin);
