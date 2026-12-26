import {
  type CodecEntry,
  definePlugin,
  type Editor,
  type ElementNode,
  markdownRule,
  nodesInsert,
  nodesReplace,
  type Path,
  plainTextRule,
  recordGet,
  recordSet,
  schemaContribution,
  valueGet,
} from '../../core';
import { defineRecordSet } from '../../core/editor-state';
import { property } from '../../core/schema-dsl';
import {
  applySafeLiveBlockSpecPatchesCore,
  type LiveBlockExplainerBinding,
  type LiveBlockSpecPatchApplier,
  type LiveBlockSpecShape,
  type LiveBlockStateMode,
  liveBlockSpecToMarkdownCore,
  liveBlockSpecToPlainTextCore,
  mergeLiveBlockState,
  normalizeLiveBlockSpec,
  sanitizeExplainerBindings,
  sanitizeLiveBlockSpecCore,
} from '../../explainer';
import type {
  EditorBlockToolAdapter,
  EditorBlockToolSchema,
} from './editorAgentTypes.internal';

/** Element type name for interactive CSP-safe `liveBlock` void nodes. */
export const LIVE_BLOCK_TYPE = 'liveBlock' as const;
/** Record set name storing document-scoped CRDT state for `liveBlock` nodes. */
export const LIVE_BLOCK_DOC_STATE_SET_NAME = 'liveBlockStateDoc' as const;
/** Record set name storing session-scoped local state for `liveBlock` nodes. */
export const LIVE_BLOCK_SESSION_STATE_SET_NAME =
  'liveBlockStateSession' as const;

/** Serializable spec payload stored on a `liveBlock` void element. */
export type LiveBlockSpec = LiveBlockSpecShape &
  Readonly<{
    schemaVersion?: number;
    subtitle?: string;
    title?: string;
  }>;

/** Element node shape for a `liveBlock` void block. */
export type LiveBlockElement = ElementNode &
  Readonly<{
    bindings?: readonly LiveBlockExplainerBinding[];
    spec: LiveBlockSpec;
    stateMode?: LiveBlockStateMode;
    stateVersion?: number;
    title?: string;
    type: typeof LIVE_BLOCK_TYPE;
  }>;

/** Mutable CRDT document record set holding shared `liveBlock` state. */
export const liveBlockDocStateSet =
  /*#__PURE__*/
  defineRecordSet(LIVE_BLOCK_DOC_STATE_SET_NAME, {
    mutable: true,
    scope: 'document',
    unknownFields: 'preserve',
  });

/** Mutable session record set holding local `liveBlock` state. */
export const liveBlockSessionStateSet =
  /*#__PURE__*/
  defineRecordSet(LIVE_BLOCK_SESSION_STATE_SET_NAME, {
    mutable: true,
    scope: 'session',
    unknownFields: 'preserve',
  });

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const DEFAULT_LIVE_BLOCK_COMPONENTS: ReadonlySet<string> =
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
const identityResolveElementProps = (
  props: Record<string, unknown>
): Record<string, unknown> => props;

const buildDefaultCoreOptions = (
  allowRemoteMediaUrl?: (url: string) => boolean
) => ({
  ...(allowRemoteMediaUrl ? { allowRemoteMediaUrl } : {}),
  allowedComponents: DEFAULT_LIVE_BLOCK_COMPONENTS,
  evaluateVisibility: () => true,
  resolveElementProps: identityResolveElementProps,
});

const defaultSanitizeLiveBlockSpec = (
  raw: unknown,
  options?: Readonly<{ allowRemoteMediaUrl?: (url: string) => boolean }>
): LiveBlockSpec | null => {
  const sanitized = sanitizeLiveBlockSpecCore(
    raw,
    buildDefaultCoreOptions(options?.allowRemoteMediaUrl)
  );
  return sanitized ? normalizeLiveBlockSpec(sanitized) : null;
};

/** Creates a headless `BaseLiveBlockPlugin` with optional custom Markdown/plain-text exporters. */
export function createBaseLiveBlockPlugin(
  codecs?: Readonly<{
    toMarkdown?: (rawSpec: unknown) => string;
    toPlainText?: (rawSpec: unknown) => string;
  }>
) {
  const defaultToMarkdown =
    codecs?.toMarkdown ??
    ((spec: unknown) =>
      liveBlockSpecToMarkdownCore(spec, buildDefaultCoreOptions()));
  const defaultToPlainText =
    codecs?.toPlainText ??
    ((spec: unknown) =>
      liveBlockSpecToPlainTextCore(spec, buildDefaultCoreOptions()));

  return definePlugin({
    build({ options }) {
      const toMarkdown = options.toMarkdown ?? defaultToMarkdown;
      const toPlainText = options.toPlainText ?? defaultToPlainText;

      return [
        schemaContribution(
          {
            element: {
              properties: {
                bindings: property.json(),
                spec: property.json(),
                stateMode: property.string({ default: 'document' }),
                stateVersion: property.number({ default: 1 }),
                title: property.string({ default: '' }),
              },
              type: LIVE_BLOCK_TYPE,
              void: 'block',
            },
            records: {
              [liveBlockDocStateSet.name]: liveBlockDocStateSet.spec,
              [liveBlockSessionStateSet.name]: liveBlockSessionStateSet.spec,
            },
          },
          LIVE_BLOCK_TYPE
        ),
        markdownRule(LIVE_BLOCK_TYPE, {
          encode: ({ node }: { node: ElementNode }) => {
            const el = node as Partial<LiveBlockElement>;
            const md = toMarkdown(el.spec);
            return {
              type: 'html',
              value: md.length > 0 ? md : (el.title ?? 'Live block'),
            };
          },
        } as unknown as CodecEntry),
        plainTextRule(LIVE_BLOCK_TYPE, {
          encode: ({ node }: { node: ElementNode }) => {
            const el = node as Partial<LiveBlockElement>;
            const text = toPlainText(el.spec);
            return text.length > 0 ? text : (el.title ?? 'Live block');
          },
        } as unknown as CodecEntry),
      ];
    },
    key: LIVE_BLOCK_TYPE,
    options: {
      render: {
        readsDocument: true,
      },
      toMarkdown: undefined as ((rawSpec: unknown) => string) | undefined,
      toPlainText: undefined as ((rawSpec: unknown) => string) | undefined,
    },
  });
}

/**
 * Headless `BaseLiveBlockPlugin`: declares the `liveBlock` void element, its
 * paired mutable typed CRDT record sets (`liveBlockStateDoc` and
 * `liveBlockStateSession`), `render.readsDocument`, and Markdown/plain-text codecs.
 */
export const BaseLiveBlockPlugin =
  /*#__PURE__*/
  createBaseLiveBlockPlugin();

/**
 * Insert or replace a `liveBlock` element and eagerly seed its document CRDT
 * state record in the same transaction so concurrent first clicks merge cleanly.
 */
export const insertLiveBlock = (
  editor: Editor,
  rawSpec: unknown,
  options?: Readonly<{
    at?: Path;
    bindings?: readonly LiveBlockExplainerBinding[];
    id?: string;
    replace?: boolean;
    sanitizeSpec?: (raw: unknown) => LiveBlockSpec | null;
    stateMode?: LiveBlockStateMode;
  }>
): string | null => {
  const sanitized = (options?.sanitizeSpec ?? defaultSanitizeLiveBlockSpec)(
    rawSpec
  );
  if (!sanitized) return null;

  const sanitizedBindings = sanitizeExplainerBindings(options?.bindings ?? []);
  const blockId =
    options?.id ?? `live-${Math.random().toString(36).slice(2, 10)}`;
  const stateMode: LiveBlockStateMode =
    options?.stateMode === 'local' ? 'local' : 'document';
  const node: LiveBlockElement = {
    ...(sanitizedBindings.length > 0 ? { bindings: sanitizedBindings } : {}),
    children: [{ text: '' }],
    id: blockId,
    spec: sanitized,
    stateMode,
    stateVersion: 1,
    title: sanitized.title ?? 'Live block',
    type: LIVE_BLOCK_TYPE,
  };

  editor.update((tx) => {
    const targetPath = options?.at ?? [valueGet(editor).children.length];
    if (options?.replace && options.at) {
      nodesReplace(tx, [node], { at: options.at });
    } else if (options?.at) {
      nodesInsert(tx, [node], { at: targetPath });
    } else {
      nodesInsert(tx, [node], { at: targetPath, root: 'main' });
    }
    if (stateMode === 'document') {
      recordSet(tx, liveBlockDocStateSet, blockId, { $v: 1 });
    }
  });

  return blockId;
};

/** Pure JSON Schema descriptor for stateless `getEditorTools({ blocks: { liveBlock } })`. */
export const liveBlockToolSchema: EditorBlockToolSchema = Object.freeze({
  description:
    'Interactive CSP-safe generative UI block (root, elements, optional state, title, stateMode, optional $record bindings).',
  inputSchema: Object.freeze({
    additionalProperties: false,
    properties: Object.freeze({
      bindings: Object.freeze({
        description:
          'Optional $record workbook bindings (cell, summary, chart, diagramStatus) mapping Records tables into liveBlock state paths.',
        items: Object.freeze({ type: 'object' }),
        type: 'array',
      }),
      patches: Object.freeze({
        description:
          'Optional RFC 6902 patches applied to the current liveBlock spec when patching.',
        items: Object.freeze({
          properties: Object.freeze({
            op: Object.freeze({
              enum: ['add', 'remove', 'replace'],
              type: 'string',
            }),
            path: Object.freeze({ type: 'string' }),
            value: Object.freeze({}),
          }),
          required: Object.freeze(['op', 'path']),
          type: 'object',
        }),
        type: 'array',
      }),
      spec: Object.freeze({
        properties: Object.freeze({
          elements: Object.freeze({ type: 'object' }),
          root: Object.freeze({ type: 'string' }),
          state: Object.freeze({ type: 'object' }),
          subtitle: Object.freeze({ type: 'string' }),
          title: Object.freeze({ type: 'string' }),
        }),
        required: Object.freeze(['root', 'elements']),
        type: 'object',
      }),
      stateMode: Object.freeze({ enum: ['document', 'local'], type: 'string' }),
    }),
    type: 'object',
  }),
});

/** Options for binding catalog-aware sanitization into a `liveBlock` agent adapter. */
export type CreateLiveBlockAgentAdapterOptions = Readonly<{
  applyPatches?: (
    spec: LiveBlockSpec,
    patches: readonly unknown[],
    options?: Readonly<{ allowRemoteMediaUrl?: (url: string) => boolean }>
  ) => LiveBlockSpec | null;
  patchApplier?: LiveBlockSpecPatchApplier;
  sanitizeSpec?: (
    raw: unknown,
    options?: Readonly<{ allowRemoteMediaUrl?: (url: string) => boolean }>
  ) => LiveBlockSpec | null;
}>;

/** Builds a runtime `EditorBlockToolAdapter` wiring `liveBlock` into `editor_edit` and `editor_read`. */
export function createLiveBlockAgentAdapter(
  options: CreateLiveBlockAgentAdapterOptions = {}
): EditorBlockToolAdapter {
  const sanitizeSpec = options.sanitizeSpec ?? defaultSanitizeLiveBlockSpec;
  const applyPatches =
    options.applyPatches ??
    ((
      spec: LiveBlockSpec,
      patches: readonly unknown[],
      opts?: Readonly<{ allowRemoteMediaUrl?: (url: string) => boolean }>
    ) =>
      options.patchApplier
        ? applySafeLiveBlockSpecPatchesCore(
            spec,
            patches,
            options.patchApplier,
            buildDefaultCoreOptions(opts?.allowRemoteMediaUrl)
          )
        : null);

  return Object.freeze({
    ...liveBlockToolSchema,
    build: (input, ctx) => {
      if (!isPlainRecord(input)) return null;
      const candidate = isPlainRecord(input.spec) ? input.spec : input;
      const sanitized = sanitizeSpec(candidate, {
        allowRemoteMediaUrl: ctx.allowRemoteMediaUrl,
      });
      if (!sanitized) return null;
      const bindings = sanitizeExplainerBindings(input.bindings);
      return {
        ...(bindings.length > 0 ? { bindings } : {}),
        spec: sanitized,
        stateMode: input.stateMode === 'local' ? 'local' : 'document',
        stateVersion: 1,
        title: sanitized.title ?? 'Live block',
      };
    },
    patch: (current, input, ctx) => {
      if (!isPlainRecord(input)) return null;
      const currentEl = current as Partial<LiveBlockElement>;
      const currentSpec = sanitizeSpec(currentEl.spec);
      const currentVersion =
        typeof currentEl.stateVersion === 'number' &&
        Number.isFinite(currentEl.stateVersion)
          ? currentEl.stateVersion
          : 1;

      let nextSpec: LiveBlockSpec | null = null;
      let stateUpdated = false;

      if (Array.isArray(input.patches) && currentSpec) {
        nextSpec = applyPatches(currentSpec, input.patches, {
          allowRemoteMediaUrl: ctx.allowRemoteMediaUrl,
        });
        stateUpdated = input.patches.some(
          (patch) =>
            isPlainRecord(patch) &&
            typeof patch.path === 'string' &&
            patch.path.startsWith('/state')
        );
      } else if (isPlainRecord(input.spec)) {
        nextSpec = sanitizeSpec(input.spec, {
          allowRemoteMediaUrl: ctx.allowRemoteMediaUrl,
        });
        stateUpdated = input.spec.state !== undefined;
      } else if (
        currentSpec &&
        (input.stateMode !== undefined || input.bindings !== undefined)
      ) {
        nextSpec = currentSpec;
      }

      if (!nextSpec) return null;

      const nextMode: LiveBlockStateMode =
        input.stateMode === 'local' || input.stateMode === 'document'
          ? input.stateMode
          : currentEl.stateMode === 'local'
            ? 'local'
            : 'document';
      const nextBindings =
        input.bindings !== undefined
          ? sanitizeExplainerBindings(input.bindings)
          : sanitizeExplainerBindings(currentEl.bindings);

      return {
        ...(nextBindings.length > 0 ? { bindings: nextBindings } : {}),
        spec: nextSpec,
        stateMode: nextMode,
        stateVersion: stateUpdated ? currentVersion + 1 : currentVersion,
        title: nextSpec.title ?? currentEl.title ?? 'Live block',
      };
    },
    read: (element, ctx) => {
      const el = element as Partial<LiveBlockElement>;
      const spec = sanitizeSpec(el.spec);
      if (!spec) return null;
      const blockId = typeof el.id === 'string' ? el.id : '';
      const stateMode: LiveBlockStateMode =
        el.stateMode === 'local' ? 'local' : 'document';
      const stateVersion =
        typeof el.stateVersion === 'number' ? el.stateVersion : 1;
      const docRecord =
        stateMode === 'document' && blockId
          ? recordGet(ctx.read, liveBlockDocStateSet, blockId)
          : undefined;
      const effectiveState = mergeLiveBlockState(
        spec.state,
        docRecord,
        stateVersion
      );
      const bindings = sanitizeExplainerBindings(el.bindings);
      return {
        ...(bindings.length > 0 ? { bindings } : {}),
        spec,
        state: effectiveState,
        stateMode,
        stateVersion,
      };
    },
  });
}

/** Default headless `EditorBlockToolAdapter` for `liveBlock` using core sanitization. */
export const liveBlockAgentAdapter: EditorBlockToolAdapter =
  /*#__PURE__*/
  createLiveBlockAgentAdapter();
