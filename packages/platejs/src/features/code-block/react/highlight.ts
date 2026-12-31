import {
  blocksIn,
  type DecorationEntry,
  decorationFacet,
  definePlugin,
  type Editor,
  type ElementNode,
  ends,
  getPluginStore,
  pluginOptions,
  pluginStoreFacet,
  provide,
  runsIn,
  span,
} from '../../../core';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer Item>
    ? Item
    : never;

type LowlightLike = Readonly<{
  highlight: (
    language: string,
    value: string
  ) => { readonly children?: readonly unknown[] };
  registered?: (language: string) => boolean;
}>;

interface HighlightToken {
  readonly className: string;
  readonly end: number;
  readonly start: number;
}

/** Options configuring asynchronous Shiki syntax highlighting for code blocks. */
export interface CodeHighlightOptions {
  readonly defaultLanguage?: string | null;
  readonly lowlight?: LowlightLike | null;
}

const CHUNK_CACHE_MAX = 512;
const CHUNK_CACHE = new WeakMap<
  LowlightLike,
  Map<string, readonly HighlightToken[]>
>();

const isCodeBlockType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

function parseHighlightTokens(
  nodes: readonly unknown[]
): readonly HighlightToken[] {
  const tokens: HighlightToken[] = [];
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

function tokenizeCode(
  lowlight: LowlightLike,
  language: string,
  text: string
): readonly HighlightToken[] {
  let cache = CHUNK_CACHE.get(lowlight);
  if (!cache) {
    cache = new Map();
    CHUNK_CACHE.set(lowlight, cache);
  }
  const cacheKey = `${language}\0${text}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  let tokens: readonly HighlightToken[] = [];
  try {
    if (
      typeof lowlight.registered !== 'function' ||
      lowlight.registered(language)
    ) {
      const res = lowlight.highlight(language, text);
      if (Array.isArray(res?.children) && res.children.length > 0) {
        tokens = parseHighlightTokens(res.children);
      }
    }
  } catch {
    tokens = [];
  }
  if (cache.size >= CHUNK_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(cacheKey, tokens);
  return tokens;
}

function resolveLowlight(editor: Editor): {
  readonly defaultLanguage: string | null;
  readonly lowlight: LowlightLike | null;
} {
  const st = getPluginStore(editor, CodeHighlightPlugin).get();
  const opts = pluginOptions<CodeHighlightOptions>(editor, CodeHighlightPlugin);
  const raw = st.lowlight ?? opts?.lowlight ?? null;
  const lowlight =
    raw && typeof raw === 'object' && typeof raw.highlight === 'function'
      ? raw
      : null;
  const defaultLanguage = st.defaultLanguage ?? opts?.defaultLanguage ?? null;
  return { defaultLanguage, lowlight };
}

function languageOf(
  node: ElementNode,
  defaultLanguage: string | null
): string | null {
  const rec = node as Readonly<Record<string, unknown>>;
  if (typeof rec.language === 'string' && rec.language) return rec.language;
  if (typeof rec.lang === 'string' && rec.lang) return rec.lang;
  return defaultLanguage;
}

/** React plugin providing fast syntax-highlight decorations inside code blocks. */
export const CodeHighlightPlugin = definePlugin({
  build: ({ options }) => [
    provide(pluginStoreFacet, {
      initialState: {
        defaultLanguage: options.defaultLanguage ?? null,
        lowlight: options.lowlight ?? null,
      },
      key: 'code_highlight',
    }),
    provide(decorationFacet, {
      decorate: ({ editor, state, visible }) => {
        const { defaultLanguage, lowlight } = resolveLowlight(editor);
        if (!lowlight) return [];
        const decorations: Decoration[] = [];
        const seen = new Set<string>();

        for (const range of visible) {
          for (const block of blocksIn(state, range)) {
            if (seen.has(block.key)) continue;
            seen.add(block.key);
            if (!isCodeBlockType(block.node.type)) continue;
            const language = languageOf(block.node, defaultLanguage);
            if (!language || language === 'plaintext') continue;

            const blockSpan = span(block.start, block.end, block.root);
            const pieces: Array<{
              readonly from: number;
              readonly start: number;
              readonly text: string;
            }> = [];
            let cursor = 0;
            for (const run of runsIn(state.doc, blockSpan)) {
              pieces.push({ from: run.from, start: cursor, text: run.text });
              cursor += run.text.length;
            }
            const fullText = pieces.map((p) => p.text).join('');
            if (!fullText) continue;

            const tokens = tokenizeCode(lowlight, language, fullText);
            const { from: visFrom, to: visTo } = ends(range);
            let pieceIdx = 0;
            for (const token of tokens) {
              while (
                pieceIdx < pieces.length &&
                (pieces[pieceIdx]?.start ?? 0) +
                  (pieces[pieceIdx]?.text.length ?? 0) <=
                  token.start
              ) {
                pieceIdx += 1;
              }
              for (let i = pieceIdx; i < pieces.length; i += 1) {
                const piece = pieces[i];
                if (!piece || piece.start >= token.end) break;
                const s = Math.max(token.start, piece.start);
                const e = Math.min(token.end, piece.start + piece.text.length);
                if (e <= s) continue;
                const docFrom = piece.from + (s - piece.start);
                const docTo = piece.from + (e - piece.start);
                if (docTo <= visFrom || docFrom >= visTo) continue;
                decorations.push({
                  kind: 'mark',
                  range: span(docFrom, docTo, block.root),
                  spec: {
                    attrs: {
                      class: token.className,
                      'data-code-block-syntax': '',
                    },
                    tag: 'span',
                  },
                });
              }
            }
          }
        }
        return decorations;
      },
      observe: ({ editor, refresh }) =>
        getPluginStore(editor, CodeHighlightPlugin).subscribe(refresh),
      pluginKey: 'code_highlight',
    }),
  ],
  key: 'code_highlight',
  options: {
    defaultLanguage: null as string | null,
    lowlight: null as LowlightLike | null,
  },
});
