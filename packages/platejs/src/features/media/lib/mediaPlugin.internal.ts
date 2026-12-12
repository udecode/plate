import {
  isUrl as defaultIsUrl,
  type BasePluginContext,
  type BasePluginDefinition,
  type BasePluginDefinitionInput,
  type BlockInsertOptions,
  type BlockUpsertOptions,
  definePluginPoint,
  type Descendant,
  editorCommands,
  type EditorUpdateContext,
  type Element,
  locateAt,
  PathApi,
  type PluginTransaction,
  type PLUGINS,
  property,
  type SchemaElement,
  type SchemaElementProperties,
  txLocate,
} from '../../../core';
import { getPluginContributions, type TxDeclaredMethod } from '../../../facade';
import { applyBlockInsertion } from '../../../internal/plugin/blockInsertion';
import { getCaretAnchor } from '../../../internal/plugin/insertionAnchor';
import { decideUrl, isBlobUri } from '../../../internal/utils/urlPolicy';
import { omitUndefined } from '../../../internal/utils/valueEqual';
import type {
  AlignedMediaInsertInput,
  FileInsertInput,
  ImageInsertInput,
  MediaInsertInput,
  MediaPluginState,
  ProviderMediaInsertInput,
} from './BaseMediaPlugin';

export const mediaElementProperties = {
  width: property.json({
    validate: (value): value is number | string =>
      (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'string',
    validationVersion: 1,
  }),
} satisfies SchemaElementProperties;

export type MediaUrlKind = 'embed' | 'file' | 'image' | 'media';

export const mediaUrlGuardPoint =
  definePluginPoint<
    (
      input: Readonly<{ kind: MediaUrlKind; type: string; url: string }>
    ) => boolean | undefined
  >('media.urlGuard');

export type MediaUrlProperties = {
  url: string;
  provider?: string;
  sourceUrl?: string;
};

type MediaInsertInputForPlugin<K extends string> =
  K extends typeof PLUGINS.image
    ? ImageInsertInput
    : K extends typeof PLUGINS.file
      ? FileInsertInput
      : K extends typeof PLUGINS.mediaEmbed | typeof PLUGINS.video
        ? ProviderMediaInsertInput
        : K extends typeof PLUGINS.audio
          ? AlignedMediaInsertInput
          : MediaInsertInput;

type MediaElementPluginDefinition = BasePluginDefinition &
  Readonly<{ schema: Readonly<{ element: SchemaElement }> }>;

type MediaPluginUpdate<C extends MediaElementPluginDefinition> = {
  insert: TxDeclaredMethod<
    (
      input: MediaInsertInputForPlugin<C['name']>,
      options?: BlockInsertOptions
    ) => boolean
  >;
  setUrl: TxDeclaredMethod<
    (input: { element: Element; url: string }) => boolean
  >;
  upsert: TxDeclaredMethod<
    (
      input: MediaInsertInputForPlugin<C['name']>,
      options?: BlockUpsertOptions
    ) => boolean
  >;
};

type MediaPluginApi = {
  /** Resolves app-owned URL input and inserts at the captured document target. */
  insertUrl: (
    getUrl: () =>
      | string
      | null
      | undefined
      | Promise<string | null | undefined>,
    options?: BlockInsertOptions & {
      caption?: MediaInsertInput['caption'];
    }
  ) => Promise<boolean>;
  normalizeUrl: (
    url: string
  ) => { provider?: string; sourceUrl?: string; url: string } | undefined;
};

type MediaPluginStage = {
  api: (
    context: BasePluginContext<MediaElementPluginDefinition> & {
      update: MediaPluginUpdate<MediaElementPluginDefinition>;
    }
  ) => MediaPluginApi;
  commands: NonNullable<
    BasePluginDefinitionInput<MediaElementPluginDefinition>['commands']
  >;
  update: (
    context: BasePluginContext<MediaElementPluginDefinition> & {
      context: EditorUpdateContext;
      tx: PluginTransaction<MediaElementPluginDefinition>;
    }
  ) => {
    insert: TxDeclaredMethod<
      (input: MediaInsertInput, options?: BlockInsertOptions) => boolean
    >;
    setUrl: TxDeclaredMethod<
      (input: { element: Element; url: string }) => boolean
    >;
    upsert: TxDeclaredMethod<
      (input: MediaInsertInput, options?: BlockUpsertOptions) => boolean
    >;
  };
};

const createMediaChildren = (
  caption: MediaInsertInput['caption']
): readonly Descendant[] =>
  typeof caption === 'string'
    ? [{ text: caption }]
    : caption && caption.length > 0
      ? caption
      : [{ text: '' }];

const deriveFileNameFromUrl = (url: string): string | undefined => {
  if (isBlobUri(url)) return undefined;

  try {
    const { pathname } = new URL(url, 'https://example.invalid');
    const raw = pathname.split('/').findLast(Boolean);

    if (!raw) return undefined;

    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  } catch {
    return undefined;
  }
};

export const formatMediaPlainText = (
  caption: string,
  destination: string,
  fallback?: string
) => {
  const label = caption.trim() || fallback || destination;

  if (!destination) return label;

  return label && label !== destination
    ? `${label} (${destination})`
    : destination;
};

export function defineMediaPlugin<const C extends MediaElementPluginDefinition>(
  kind: MediaUrlKind,
  normalizeUrlInput?: (
    state: Readonly<MediaPluginState>,
    url: string
  ) => MediaUrlProperties
): (context: BasePluginContext<C>) => {
  api: (context: BasePluginContext<C>) => MediaPluginApi;
  commands: NonNullable<BasePluginDefinitionInput<C>['commands']>;
  update: (
    context: BasePluginContext<C> & {
      context: EditorUpdateContext;
      tx: PluginTransaction<C>;
    }
  ) => MediaPluginUpdate<C>;
};
export function defineMediaPlugin(
  kind: MediaUrlKind,
  normalizeUrlInput?: (
    state: Readonly<MediaPluginState>,
    url: string
  ) => MediaUrlProperties
): unknown {
  const stage: (
    context: BasePluginContext<MediaElementPluginDefinition>
  ) => MediaPluginStage = ({
    editor: pluginEditor,
    schema: innerSchema,
    store,
  }) => {
    const { type } = innerSchema;
    const normalizeUrl = (url: string): MediaUrlProperties | undefined => {
      const state = store.get() as Readonly<MediaPluginState>;
      const normalized = normalizeUrlInput?.(state, url) ?? {
        url: state.transformUrl?.(url) ?? url,
      };

      const isAllowed = (() => {
        if (state.isUrl) return state.isUrl(normalized.url);

        const guards = getPluginContributions(pluginEditor, mediaUrlGuardPoint);

        if (guards.length > 0) {
          let matched = false;

          for (const check of guards) {
            const verdict = check({ kind, type, url: normalized.url });

            if (verdict === false) return false;
            if (verdict === true) matched = true;
          }
          if (matched) return true;
        }

        return defaultIsUrl(normalized.url) || isBlobUri(normalized.url);
      })();

      return isAllowed &&
        decideUrl(kind, normalized.url).ok &&
        (normalized.sourceUrl === undefined ||
          decideUrl('navigation', normalized.sourceUrl).ok)
        ? normalized
        : undefined;
    };

    return {
      api: ({ editor, update }) => ({
        insertUrl: async (getUrl, { caption, ...options } = {}) => {
          const atAnchor =
            options.at === undefined
              ? undefined
              : editor.anchor(options.at, {
                  association: 'forward',
                  deletion: 'nearest',
                });

          try {
            const key =
              options.at === undefined
                ? editor.read((state) => {
                    if (
                      options.before !== undefined ||
                      options.after !== undefined
                    ) {
                      const block = state.nodes.block({
                        at: options.before ?? options.after,
                      });

                      return block ? state.key(block[0]) : undefined;
                    }

                    const anchor = getCaretAnchor(editor, state);

                    if (anchor !== undefined) return anchor;

                    const block = state.selection()
                      ? state.nodes.block()
                      : undefined;

                    return block ? state.key(block[0]) : undefined;
                  })
                : undefined;
            const at = atAnchor?.resolve();
            const preflightOptions =
              options.at !== undefined
                ? at
                  ? { ...options, at }
                  : undefined
                : key
                  ? options.before === undefined
                    ? { ...options, after: key }
                    : { ...options, before: key }
                  : undefined;

            if (!preflightOptions) return false;

            const placeholder = {
              children: createMediaChildren(caption),
              type,
              url: 'https://platejs.org/',
            };
            const canInsert = editor.can((tx) =>
              applyBlockInsertion({
                editor,
                insert: (insertOptions) =>
                  tx.blocks.insert(placeholder, insertOptions) !== undefined,
                matches: () => false,
                mode: 'insert',
                options: preflightOptions,
                tx,
              })
            );

            if (!canInsert) return false;

            const url = await getUrl();

            if (!url) return false;
            if (options.at !== undefined) {
              const targetAt = atAnchor?.resolve();

              return targetAt
                ? Boolean(
                    update.insert(
                      { caption, url },
                      { ...options, at: targetAt }
                    )
                  )
                : false;
            }
            if (!key || !editor.read.nodes.get(key)) return false;

            return Boolean(update.insert({ caption, url }, preflightOptions));
          } finally {
            atAnchor?.release();
          }
        },
        normalizeUrl,
      }),
      commands: ({ around }) => [
        around(editorCommands.insertBreak, ({ next, state }) => {
          const selection = state.selection();

          if (!selection || state.selection.nodes().length > 0) return next();

          const edges = state.ranges.edges(selection);
          const start = edges?.[0];
          const block = start && state.nodes.block({ at: start });

          if (!block || block[0].type !== type) return next();

          let delegate = false;
          let valid = true;
          const result = state.transaction((tx) => {
            if (!tx.selection.isCollapsed()) tx.slice.delete();

            const caret = tx.selection();
            const media = caret && tx.nodes.block({ at: caret.anchor });

            if (!media || media[0].type !== type) {
              delegate = true;
              return;
            }

            const end = tx.points.end(media[1]);

            if (!end) {
              valid = false;
              return;
            }

            const suffix = tx.slice.get({
              at: { anchor: caret.anchor, focus: end },
            });

            if (suffix.content.length > 0) {
              tx.slice.delete({
                at: { anchor: caret.anchor, focus: end },
              });
            }
            if (!tx.break.exit({ match: () => false })) {
              valid = false;
              return;
            }

            const inserted = PathApi.next(media[1]);
            const point = tx.points.start(inserted);

            if (!point) {
              valid = false;
              return;
            }

            if (
              suffix.content.length > 0 &&
              !tx.slice.replace(suffix, { at: point })
            ) {
              valid = false;
              return;
            }

            const startPoint = tx.points.start(inserted);

            if (!startPoint) {
              valid = false;
              return;
            }

            tx.selection.set(startPoint);
          });

          if (!valid) return false;

          return delegate ? next.after(result) : result;
        }),
      ],
      update: ({ editor, tx }) => {
        const applyMediaInsertion = (
          mode: 'insert' | 'upsert',
          input: MediaInsertInput,
          options: BlockInsertOptions | BlockUpsertOptions = {}
        ) => {
          if (
            !tx.selection() &&
            options.at === undefined &&
            options.after === undefined &&
            options.before === undefined
          ) {
            return false;
          }

          const normalized = normalizeUrl(input.url);
          if (!normalized) return false;
          const fileName =
            kind === 'file' && !('name' in input && input.name !== undefined)
              ? deriveFileNameFromUrl(normalized.url)
              : undefined;
          const { caption, ...properties } = {
            ...(fileName === undefined ? {} : { name: fileName }),
            ...input,
            ...normalized,
          };
          const element = {
            ...omitUndefined(properties),
            children: createMediaChildren(caption),
            type,
          };
          return applyBlockInsertion({
            editor,
            insert: (insertOptions) =>
              tx.blocks.insert(element, insertOptions) !== undefined,
            matches: (block) =>
              block.type === type &&
              block.url === properties.url &&
              block.provider === properties.provider &&
              block.sourceUrl === properties.sourceUrl,
            mode,
            options,
            tx,
          });
        };

        return {
          insert: txLocate(
            locateAt(1, 'at', 'after', 'before'),
            (input, options) => applyMediaInsertion('insert', input, options)
          ),
          setUrl: txLocate(locateAt(0, 'element'), ({ element, url }) => {
            const properties = normalizeUrl(url);
            const at = tx.nodes.path(element);

            if (!properties || !at) return false;

            tx.nodes.set(
              {
                provider: properties.provider,
                sourceUrl: properties.sourceUrl,
                url: properties.url,
              },
              { at }
            );

            return true;
          }),
          upsert: txLocate(locateAt(1, 'after', 'before'), (input, options) =>
            applyMediaInsertion('upsert', input, options)
          ),
        };
      },
    };
  };

  return stage;
}
