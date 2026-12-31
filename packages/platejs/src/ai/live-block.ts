import {
  definePlugin,
  type DocumentJSON,
  type Editor,
  type ElementNode,
  insertBlocks,
  type Json,
  type JsonSchema,
  markdownRule,
  type NodeJSON,
  type NodeKey,
  plainTextRule,
  point,
  recordSet,
  schemaContribution,
} from '../core';
import { nanoid } from '../core/nanoid';
import { isRecord } from '../internal/engine-kit';
import {
  type LiveBlockExplainerBinding,
  sanitizeExplainerBindings,
} from '../live-block/bindings';
import {
  type LiveBlockSpecShape,
  type LiveBlockStateMode,
  sanitizeLiveBlockSpecCore,
} from '../live-block/core';
import {
  applySafeLiveBlockSpecPatchesCore,
  type LiveBlockSpecPatchApplier,
  liveBlockSpecToMarkdownCore,
  liveBlockSpecToPlainTextCore,
  mergeLiveBlockState,
  normalizeLiveBlockSpec,
} from '../live-block/state';
import type { AIBlockInput } from './types';

/** Element type of a block that shows a small interface made of data. */
export const LIVE_BLOCK_TYPE = 'liveBlock';
/** The records that hold what people did in live blocks, for everybody in the document. */
export const LIVE_BLOCK_DOC_STATE_SET_NAME = 'liveBlockStateDoc';
/** The records that hold what one person did in live blocks. */
export const LIVE_BLOCK_SESSION_STATE_SET_NAME = 'liveBlockStateSession';
/** The record set of the state that a document shares. */
export const liveBlockDocStateSet =
  /*#__PURE__*/
  Object.freeze({ name: LIVE_BLOCK_DOC_STATE_SET_NAME });
/** The record set of the state that stays with one person. */
export const liveBlockSessionStateSet =
  /*#__PURE__*/
  Object.freeze({ name: LIVE_BLOCK_SESSION_STATE_SET_NAME });

const DEFAULT_TITLE = 'Live block';
const COMPONENTS: ReadonlySet<string> =
  /*#__PURE__*/
  new Set([
    'Badge',
    'Button',
    'Card',
    'CardContent',
    'CardFooter',
    'CardHeader',
    'Chart',
    'Diagram',
    'Formula',
    'Grid',
    'Heading',
    'Image',
    'Input',
    'Link',
    'Metric',
    'Progress',
    'Separator',
    'Slider',
    'Stack',
    'Switch',
    'Table',
    'Tabs',
    'Text',
  ]);

type MediaOptions = Readonly<{
  allowRemoteMediaUrl?: (url: string) => boolean;
}>;
type SanitizeSpec = (
  raw: unknown,
  options?: MediaOptions
) => LiveBlockSpecShape | null;

const coreOptions = (options?: MediaOptions) => ({
  ...options,
  allowedComponents: COMPONENTS,
  evaluateVisibility: () => true,
  resolveElementProps: (props: Record<string, unknown>) => props,
});
const sanitizeDefault: SanitizeSpec = (raw, options) => {
  const spec = sanitizeLiveBlockSpecCore(raw, coreOptions(options));
  return spec && normalizeLiveBlockSpec(spec);
};
const modeOf = (value: unknown): LiveBlockStateMode =>
  value === 'local' ? 'local' : 'document';
const versionOf = ({ stateVersion }: ElementNode): number =>
  typeof stateVersion === 'number' && Number.isFinite(stateVersion)
    ? stateVersion
    : 1;
const titleOf = (title: unknown): string | undefined =>
  typeof title === 'string' && title ? title : undefined;

/** The properties of a live block. Its spec went through a sanitizer, which leaves only JSON. */
function propsOf(
  spec: LiveBlockSpecShape,
  bindings: readonly LiveBlockExplainerBinding[],
  state: Readonly<{
    stateMode: LiveBlockStateMode;
    stateVersion: number;
    title?: string;
  }>
): NodeJSON {
  return {
    ...(bindings.length > 0 && { bindings: bindings as unknown as Json }),
    children: [],
    spec: spec as unknown as Json,
    stateMode: state.stateMode,
    stateVersion: state.stateVersion,
    title: titleOf(spec.title) ?? state.title ?? DEFAULT_TITLE,
    type: LIVE_BLOCK_TYPE,
  };
}

/** Makes the plugin of live blocks. Pass the exporters of a catalog that has more components than the default one. */
export function createBaseLiveBlockPlugin({
  toMarkdown = (spec) => liveBlockSpecToMarkdownCore(spec, coreOptions()),
  toPlainText = (spec) => liveBlockSpecToPlainTextCore(spec, coreOptions()),
}: Readonly<{
  toMarkdown?: (rawSpec: unknown) => string;
  toPlainText?: (rawSpec: unknown) => string;
}> = {}) {
  return definePlugin({
    build: ({ options }) => [
      ...schemaContribution(
        {
          element: {
            defaults: { stateMode: 'document', stateVersion: 1, title: '' },
            properties: {
              bindings: { kind: 'json' },
              spec: { kind: 'json' },
              stateMode: { kind: 'string' },
              stateVersion: { kind: 'number' },
              title: { kind: 'string' },
            },
            type: LIVE_BLOCK_TYPE,
            void: true,
          },
          records: {
            names: [
              LIVE_BLOCK_DOC_STATE_SET_NAME,
              LIVE_BLOCK_SESSION_STATE_SET_NAME,
            ],
          },
        },
        LIVE_BLOCK_TYPE
      ),
      ...markdownRule(LIVE_BLOCK_TYPE, {
        encode({ node }: { node: ElementNode }) {
          const value = options.toMarkdown(node.spec);
          return value
            ? { type: 'html', value }
            : {
                children: [
                  { type: 'text', value: titleOf(node.title) ?? DEFAULT_TITLE },
                ],
                type: 'paragraph',
              };
        },
      }),
      plainTextRule(LIVE_BLOCK_TYPE, {
        encode: ({ node }) =>
          options.toPlainText(node.spec) ||
          (titleOf(node.title) ?? DEFAULT_TITLE),
      }),
    ],
    key: LIVE_BLOCK_TYPE,
    options: { render: { readsDocument: true }, toMarkdown, toPlainText },
  });
}

/**
 * Inserts a live block after the block at `at`, or at the end of the document. Returns its id, or null when the spec is
 * not safe. The record of its state is made together with it, so the first clicks of two people merge.
 */
export function insertLiveBlock(
  editor: Editor,
  rawSpec: unknown,
  {
    at,
    bindings,
    id = `live-${nanoid(12)}`,
    sanitizeSpec = sanitizeDefault,
    stateMode = 'document',
  }: Readonly<{
    at?: NodeKey;
    bindings?: readonly LiveBlockExplainerBinding[];
    id?: string;
    sanitizeSpec?: (raw: unknown) => LiveBlockSpecShape | null;
    stateMode?: LiveBlockStateMode;
  }> = {}
): string | null {
  const spec = sanitizeSpec(rawSpec);
  if (!spec) return null;
  const node = {
    ...propsOf(spec, sanitizeExplainerBindings(bindings), {
      stateMode,
      stateVersion: 1,
    }),
    id,
  };
  editor.update((tx) => {
    insertBlocks(tx, [node], at ?? point(tx.state.doc.size()));
    if (stateMode === 'document') {
      recordSet(tx, LIVE_BLOCK_DOC_STATE_SET_NAME, id, { $v: 1 });
    }
  });
  return id;
}

const DESCRIPTION =
  'Interactive CSP-safe generative UI block: `spec` for a new one or a whole new spec, `patches` to change parts of the one that is there.';
/** What a model may send for a live block, as JSON Schema. */
export const liveBlockToolSchema: JsonSchema = {
  additionalProperties: false,
  description: DESCRIPTION,
  properties: {
    bindings: {
      description:
        '$record workbook bindings (cell, summary, chart, diagramStatus) that map Records tables into state paths.',
      items: { type: 'object' },
      type: 'array',
    },
    patches: {
      description: 'RFC 6902 patches for the current spec.',
      items: {
        properties: {
          op: { enum: ['add', 'remove', 'replace'], type: 'string' },
          path: { type: 'string' },
          value: {},
        },
        required: ['op', 'path'],
        type: 'object',
      },
      type: 'array',
    },
    spec: {
      properties: {
        elements: { type: 'object' },
        root: { type: 'string' },
        state: { type: 'object' },
        subtitle: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['root', 'elements'],
      type: 'object',
    },
    stateMode: { enum: ['document', 'local'], type: 'string' },
  },
  type: 'object',
};

const changesState = (patch: Json): boolean =>
  isRecord(patch) &&
  typeof patch.path === 'string' &&
  /^\/state(?:\/|$)/.test(patch.path);

/**
 * Lets an AI agent read and write live blocks as data, for the `blocks` of `createEditorAI`. A catalog passes its own
 * `sanitizeSpec`. `patches` are refused without `applyPatches` or `patchApplier`.
 */
export function createLiveBlockAgentAdapter({
  patchApplier,
  applyPatches = (spec, patches, options) =>
    patchApplier
      ? applySafeLiveBlockSpecPatchesCore(
          spec,
          patches,
          patchApplier,
          coreOptions(options)
        )
      : null,
  sanitizeSpec = sanitizeDefault,
}: Readonly<{
  applyPatches?: (
    spec: LiveBlockSpecShape,
    patches: readonly unknown[],
    options?: MediaOptions
  ) => LiveBlockSpecShape | null;
  patchApplier?: LiveBlockSpecPatchApplier;
  sanitizeSpec?: SanitizeSpec;
}> = {}): AIBlockInput {
  /** The new spec, and whether it starts the state over. */
  function specFrom(
    input: Readonly<Record<string, Json | undefined>>,
    current: ElementNode | null,
    options: MediaOptions
  ): Readonly<{ isReset: boolean; spec: LiveBlockSpecShape | null }> {
    if (isRecord(input.spec)) {
      return {
        isReset: input.spec.state !== undefined,
        spec: sanitizeSpec(input.spec, options),
      };
    }
    const spec = current && sanitizeSpec(current.spec);
    if (!spec || !Array.isArray(input.patches)) return { isReset: false, spec };
    return {
      isReset: input.patches.some(changesState),
      spec: applyPatches(spec, input.patches, options),
    };
  }

  return {
    build(input, { allowMediaUrl, current }) {
      if (!isRecord(input)) return null;
      const { bindings, patches, spec: given, stateMode } = input;
      if (!(given ?? patches ?? bindings ?? stateMode)) return null;
      const { isReset, spec } = specFrom(input, current, {
        allowRemoteMediaUrl: allowMediaUrl,
      });
      if (!spec) return null;
      const version = current ? versionOf(current) : 1;
      return propsOf(
        spec,
        sanitizeExplainerBindings(bindings ?? current?.bindings),
        {
          stateMode: modeOf(stateMode ?? current?.stateMode),
          stateVersion: current && isReset ? version + 1 : version,
          title: titleOf(current?.title),
        }
      );
    },
    description: DESCRIPTION,
    input: liveBlockToolSchema,
    read(block, { records }: DocumentJSON) {
      const spec = sanitizeSpec(block.spec);
      if (!spec) return null;
      const stateMode = modeOf(block.stateMode);
      const stateVersion = versionOf(block);
      const shared = records?.[LIVE_BLOCK_DOC_STATE_SET_NAME];
      const bindings = sanitizeExplainerBindings(block.bindings);
      return {
        ...(bindings.length > 0 && { bindings }),
        spec,
        state: mergeLiveBlockState(
          spec.state,
          stateMode === 'document' && typeof block.id === 'string'
            ? shared?.[block.id]
            : undefined,
          stateVersion
        ),
        stateMode,
        stateVersion,
      } as unknown as Json;
    },
  };
}
