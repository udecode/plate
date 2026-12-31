import {
  dataTransferFormatFacet,
  definePlugin,
  type Editor,
  getPluginStore,
  lifecycleFacet,
  pluginStoreFacet,
  provide,
} from '../core';
import { markdownReadFacet } from '../core/ai-ports';
import { markdownDataTransferFormats } from './clipboard';
import { markdownPort } from './port';
import { compileEditorCodec, type MarkdownPluginState } from './rules/codec';
import type { MarkdownFormatOptions, MarkdownSyntaxOptions } from './types';

export interface MarkdownPluginOptions {
  readonly format?: MarkdownFormatOptions | null;
  readonly initialState?: Partial<MarkdownPluginState>;
  readonly plainMarks?: readonly string[] | null;
  readonly syntax?: MarkdownSyntaxOptions | null;
}

const snap = <T>(v: T): T =>
  Array.isArray(v)
    ? (Object.freeze([...v]) as T)
    : v && typeof v === 'object'
      ? Object.freeze({ ...v })
      : v;

const buildState = (opts?: MarkdownPluginOptions): MarkdownPluginState => {
  const get = <K extends keyof MarkdownPluginState>(k: K) =>
    opts?.initialState?.[k] ?? opts?.[k] ?? null;
  const syntax = get('syntax');
  return {
    format: snap(get('format')),
    plainMarks: snap(get('plainMarks')),
    syntax: syntax
      ? snap({ ...syntax, gfm: snap(syntax.gfm), math: snap(syntax.math) })
      : null,
  };
};

const VALIDATED =
  /*#__PURE__*/
  new WeakSet<object>();

/** Editor plugin providing Markdown parse, serialize, clipboard, and streaming support. */
export const MarkdownPlugin =
  /*#__PURE__*/
  definePlugin<MarkdownPluginOptions>({
    build: ({ options }) => [
      ...markdownDataTransferFormats.map((f) =>
        provide(dataTransferFormatFacet, f)
      ),
      provide(markdownReadFacet, markdownPort),
      provide(pluginStoreFacet, {
        initialState: () =>
          buildState(options) as unknown as Readonly<Record<string, unknown>>,
        key: 'markdown',
      }),
      provide(lifecycleFacet, {
        key: 'markdown',
        mount: ({ editor }: { editor: Editor }) => {
          const state = getPluginStore(editor, 'markdown');
          if (!VALIDATED.has(editor.plugins)) {
            compileEditorCodec(
              editor,
              state.get() as unknown as MarkdownPluginState
            );
            VALIDATED.add(editor.plugins);
          }
        },
      }),
    ],
    key: 'markdown',
    options: { format: undefined, plainMarks: undefined, syntax: undefined },
  });
