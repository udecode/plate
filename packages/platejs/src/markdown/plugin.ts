import {
  dataTransferFormatFacet,
  definePlugin,
  type Editor,
  EditorMarkdownApiPort,
  type EditorMarkdownPortApi,
  getPluginStore,
  type InternalSession,
  lifecycleFacet,
  pluginStoreFacet,
  provide,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { markdownDataTransferFormats } from './clipboard';
import { parseMarkdown } from './parse';
import { compileEditorCodec, type MarkdownPluginState } from './rules/codec';
import { serializeMarkdown } from './serialize';
import { markdownStream } from './stream';
import type {
  MarkdownFormatOptions,
  MarkdownParseOptions,
  MarkdownSerializeOptions,
  MarkdownStreamOptions,
  MarkdownSyntaxOptions,
} from './types';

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
      provide(pluginStoreFacet, {
        initialState: () =>
          buildState(options) as unknown as Readonly<Record<string, unknown>>,
        key: 'markdown',
      }),
      provide(lifecycleFacet, {
        key: 'markdown',
        mount: ({ editor }: { editor: Editor }) => {
          const state = getPluginStore<MarkdownPluginState>(editor, 'markdown');
          if (!VALIDATED.has(editor.state.plugins)) {
            compileEditorCodec(editor, state.get());
            VALIDATED.add(editor.state.plugins);
          }
          const raw = getRawSession(editor) as InternalSession | undefined;
          if (!raw) return undefined;
          const api: EditorMarkdownPortApi = {
            parse: (s, o) =>
              parseMarkdown(
                s,
                editor,
                o as Omit<MarkdownParseOptions, 'mode' | 'plugins' | 'schema'>
              ),
            parseInline: (s, o) =>
              parseMarkdown(s, editor, { ...(o as object), mode: 'inline' }),
            parseSlice: (s, o) =>
              parseMarkdown(s, editor, { ...(o as object), mode: 'slice' }),
            serialize: (o) =>
              serializeMarkdown(editor, o as MarkdownSerializeOptions),
            stream: (o) => markdownStream(editor, o as MarkdownStreamOptions),
          };
          raw.registerPort(EditorMarkdownApiPort, api);
          return () => raw.unregisterPort(EditorMarkdownApiPort, api);
        },
      }),
    ],
    key: 'markdown',
    options: { format: undefined, plainMarks: undefined, syntax: undefined },
  });
