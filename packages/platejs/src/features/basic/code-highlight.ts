import {
  type ConfiguredNode,
  decorationFacet,
  type DOMPart,
  definePlugin,
  type DefinitionNode,
  domLeafSpecFacet,
  draw,
  type Editor,
  type ElementNode,
  getPluginStore,
  pluginOptions,
  pluginStoreFacet,
  provide,
  textsIn,
  type ViewId,
} from '../../core';
import { recall } from '../../core/recall';
import { CodeBlockPlugin } from './code-block';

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

/** A colored part of a code, by its place in it. */
interface CodeHighlightToken {
  readonly className: string;
  readonly from: number;
  readonly to: number;
}

const isCodeBlockElementType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

function parseHighlightHastNodes(
  nodes: readonly HighlightHastNode[]
): CodeHighlightToken[] {
  const tokens: CodeHighlightToken[] = [];
  let at = 0;
  const visit = (
    { children, properties, type, value }: HighlightHastNode,
    inherited: readonly string[]
  ) => {
    if (type === 'element') {
      const classes = [...inherited, properties?.className ?? []].flat();
      for (const child of children ?? []) visit(child, classes);
    } else if (type === 'text' && typeof value === 'string') {
      const from = at;
      at += value.length;
      const className = inherited.join(' ').trim();
      if (from < at && className) tokens.push({ className, from, to: at });
    }
  };
  for (const node of nodes) visit(node, []);
  return tokens;
}

const CHUNK_CACHE_MAX = 512;
/** The tokens of the codes that each highlighter read last, the oldest first. */
const CHUNK_CACHE =
  /*#__PURE__*/
  new WeakMap<
    CodeHighlightLowlight,
    Map<string, readonly CodeHighlightToken[]>
  >();
function readTokens(
  lowlight: CodeHighlightLowlight,
  language: string,
  text: string
): readonly CodeHighlightToken[] {
  const cache = recall(CHUNK_CACHE, lowlight, () => new Map());
  const key = `${language}\0${text}`;
  let tokens = cache.get(key);
  if (!tokens) {
    try {
      const { children } = lowlight.highlight(language, text);
      tokens = parseHighlightHastNodes(children);
    } catch {
      // A grammar that fails or is not there yet leaves the code without colors. It can work the next time.
      return [];
    }
  }
  cache.delete(key);
  cache.set(key, tokens);
  for (const oldest of cache.keys()) {
    if (cache.size <= CHUNK_CACHE_MAX) break;
    cache.delete(oldest);
  }
  return tokens;
}
/** Colors a block of code with what the editor has now. A token can go over an inline element in the code. */
function highlighterOf(editor: Editor) {
  const key = 'code-highlight';
  const now = {
    ...pluginOptions<Partial<CodeHighlightPluginState>>(editor, key),
  };
  for (const [name, value] of Object.entries(
    getPluginStore(editor, key).get()
  )) {
    if (value != null) Object.assign(now, { [name]: value });
  }
  const { defaultLanguage, lowlight } = now;
  return function* colors(node: ElementNode): Generator<DOMPart> {
    if (typeof lowlight?.highlight !== 'function') return;
    if (!isCodeBlockElementType(node.type)) return;
    const language = [node.language, node.lang, defaultLanguage].find(
      (each): each is string => typeof each === 'string' && each !== ''
    );
    const texts = [...textsIn(editor.state, node)];
    const code = texts.map(([, { text }]) => text).join('');
    if (!language || language === 'plaintext' || !code) return;
    const tokens = readTokens(lowlight, language, code);
    let next = 0;
    let start = 0;
    for (const [at, { text }] of texts) {
      const end = start + text.length;
      while (tokens[next]?.to <= start) next += 1;
      for (let i = next; tokens[i]?.from < end; i += 1) {
        const { className, from, to } = tokens[i];
        const attrs = { 'data-code-block-syntax': '' };
        yield {
          kind: 'mark',
          from: at + Math.max(from, start) - start,
          to: at + Math.min(to, end) - start,
          spec: draw({ attrs, className, tag: 'span' }),
        };
      }
      start = end;
    }
  };
}
const highlighters =
  /*#__PURE__*/
  new WeakMap<ViewId, ReturnType<typeof highlighterOf>>();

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
        pluginKey: 'code-highlight',
        block: (node, { id }) => highlighters.get(id)?.(node) ?? [],
        observe({ editor, id, refresh }) {
          highlighters.set(id, highlighterOf(editor));
          return getPluginStore(editor, 'code-highlight').subscribe(() => {
            highlighters.set(id, highlighterOf(editor));
            refresh(null);
          });
        },
      }),
      provide(domLeafSpecFacet, {
        reads: [],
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
