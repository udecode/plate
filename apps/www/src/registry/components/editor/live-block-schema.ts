import {
  applySpecPatch,
  defineCatalog,
  defineSchema,
  evaluateVisibility,
  getByPath,
  resolveElementProps,
  type Spec,
  type StateModel,
} from '@json-render/core';
import type { Editor, ElementNode, Path } from 'platejs';
import {
  createBaseLiveBlockPlugin,
  createLiveBlockAgentAdapter,
  type EditorBlockToolAdapter,
  insertLiveBlock as insertHeadlessLiveBlock,
  LIVE_BLOCK_DOC_STATE_SET_NAME,
  LIVE_BLOCK_SESSION_STATE_SET_NAME,
  LIVE_BLOCK_TYPE,
  liveBlockDocStateSet,
  liveBlockSessionStateSet,
  liveBlockToolSchema,
} from 'platejs/ai';
import {
  applySafeLiveBlockSpecPatchesCore,
  createLiveBlockSpecStreamCore,
  type LiveBlockExplainerBinding,
  type LiveBlockStateMode,
  liveBlockSpecToMarkdownCore,
  liveBlockSpecToPlainTextCore,
  normalizeLiveBlockSpec,
  sanitizeExplainerBindings,
  sanitizeLiveBlockSpecCore,
} from 'platejs/labs/explainer';
import { z } from 'zod';

export {
  LIVE_BLOCK_DOC_STATE_SET_NAME,
  LIVE_BLOCK_SESSION_STATE_SET_NAME,
  LIVE_BLOCK_TYPE,
  liveBlockDocStateSet,
  liveBlockSessionStateSet,
  liveBlockToolSchema,
};

export type LiveBlockSpec = Spec &
  Readonly<{
    schemaVersion?: number;
    subtitle?: string;
    title?: string;
  }>;

export type LiveBlockElement = ElementNode &
  Readonly<{
    bindings?: readonly LiveBlockExplainerBinding[];
    spec: LiveBlockSpec;
    stateMode?: LiveBlockStateMode;
    stateVersion?: number;
    title?: string;
    type: typeof LIVE_BLOCK_TYPE;
  }>;

/**
 * Core-only `@json-render/core` schema definition (zero `@json-render/react`
 * import so RSC `LiveBlockStatic` shares the exact catalog contract).
 */
export const liveBlockSchema = defineSchema((s) => ({
  catalog: s.object({
    actions: s.map({
      description: s.string(),
      params: s.zod(),
    }),
    components: s.map({
      description: s.string(),
      example: s.any(),
      props: s.zod(),
      slots: s.array(s.string()),
    }),
  }),
  spec: s.object({
    elements: s.record(
      s.object({
        children: s.array(s.string()),
        props: s.propsOf('catalog.components'),
        repeat: { ...s.any(), ...s.optional() },
        type: s.ref('catalog.components'),
        visible: { ...s.any(), ...s.optional() },
      })
    ),
    root: s.string(),
  }),
}));

export const liveBlockCatalog = defineCatalog(liveBlockSchema, {
  actions: {
    cycleState: {
      description:
        'Cycle a state value at statePath through an explicit ordered values list.',
      params: z.object({
        statePath: z.string(),
        values: z.array(z.union([z.boolean(), z.number(), z.string()])).min(1),
      }),
    },
    pushState: {
      description: 'Append an item to a bounded array at statePath.',
      params: z.object({
        clearStatePath: z.string().optional(),
        statePath: z.string(),
        value: z.unknown(),
      }),
    },
    removeState: {
      description: 'Remove an item by index from an array at statePath.',
      params: z.object({
        index: z.number().int().min(0),
        statePath: z.string(),
      }),
    },
    setState: {
      description: 'Write a single value to statePath.',
      params: z.object({
        statePath: z.string(),
        value: z.unknown(),
      }),
    },
    stepState: {
      description:
        'Increment or decrement a numeric statePath within [min, max].',
      params: z.object({
        delta: z.number(),
        max: z.number().optional(),
        min: z.number().optional(),
        statePath: z.string(),
      }),
    },
  },
  components: {
    Badge: {
      description: 'Compact status or category pill.',
      props: z.object({
        label: z.string(),
        variant: z
          .enum(['default', 'destructive', 'outline', 'secondary'])
          .optional(),
      }),
      slots: [],
    },
    Button: {
      description: 'Interactive action button.',
      props: z.object({
        active: z.boolean().optional(),
        disabled: z.boolean().optional(),
        label: z.string(),
        size: z.enum(['default', 'icon', 'lg', 'sm']).optional(),
        variant: z
          .enum(['default', 'destructive', 'ghost', 'outline', 'secondary'])
          .optional(),
      }),
      slots: [],
    },
    Card: {
      description:
        'Bordered container card with optional title and description.',
      props: z.object({
        active: z.boolean().optional(),
        description: z.string().optional(),
        highlighted: z.boolean().optional(),
        title: z.string().optional(),
      }),
      slots: ['default'],
    },
    CardContent: {
      description: 'Inner body region of a Card.',
      props: z.object({}),
      slots: ['default'],
    },
    CardFooter: {
      description: 'Footer action row of a Card.',
      props: z.object({}),
      slots: ['default'],
    },
    CardHeader: {
      description: 'Header region of a Card.',
      props: z.object({
        description: z.string().optional(),
        title: z.string().optional(),
      }),
      slots: ['default'],
    },
    Chart: {
      description:
        'Live SVG chart (bar, line, pie, area) bound to numeric series data.',
      props: z.object({
        chartType: z.enum(['area', 'bar', 'line', 'pie']).optional(),
        data: z.array(
          z.object({
            display: z.string().optional(),
            label: z.string(),
            value: z.number(),
          })
        ),
        format: z.enum(['currency', 'number']).optional(),
        height: z.number().int().min(120).max(520).optional(),
        highlightLabel: z.string().optional(),
        title: z.string().optional(),
      }),
      slots: [],
    },
    Diagram: {
      description:
        'Sanitized step-through Mermaid flowchart or SVG diagram with optional Board sync and Records status tones.',
      props: z.object({
        activeStep: z.number().int().min(0).max(64).optional(),
        boardId: z.string().optional(),
        height: z.number().int().min(140).max(640).optional(),
        nodeStatuses: z.record(z.string(), z.unknown()).optional(),
        source: z.string(),
        title: z.string().optional(),
      }),
      slots: [],
    },
    Formula: {
      description:
        'Reactive KaTeX formula with safe scalar parameter interpolation (trust: false).',
      props: z.object({
        displayMode: z.boolean().optional(),
        label: z.string().optional(),
        latex: z.string(),
        params: z.record(z.string(), z.unknown()).optional(),
      }),
      slots: [],
    },
    Grid: {
      description: 'Responsive CSS grid layout container.',
      props: z.object({
        columns: z.number().int().min(1).max(4).optional(),
        gap: z.enum(['lg', 'md', 'sm']).optional(),
      }),
      slots: ['default'],
    },
    Heading: {
      description: 'Section heading text.',
      props: z.object({
        level: z.enum(['h2', 'h3', 'h4']).optional(),
        text: z.string(),
      }),
      slots: [],
    },
    Image: {
      description: 'Sanitized image with allowlisted src URL.',
      props: z.object({
        alt: z.string().optional(),
        src: z.string(),
      }),
      slots: [],
    },
    Input: {
      description: 'Text or numeric input bound via $bindState.',
      props: z.object({
        label: z.string().optional(),
        placeholder: z.string().optional(),
        type: z.enum(['email', 'number', 'text']).optional(),
        value: z.union([z.number(), z.string()]).optional(),
      }),
      slots: [],
    },
    Link: {
      description: 'Sanitized external or relative navigation link.',
      props: z.object({
        href: z.string(),
        label: z.string(),
      }),
      slots: [],
    },
    Metric: {
      description: 'Highlighted numeric KPI readout with optional caption.',
      props: z.object({
        caption: z.string().optional(),
        label: z.string().optional(),
        value: z.union([z.number(), z.string()]),
      }),
      slots: [],
    },
    Progress: {
      description: 'Horizontal progress meter (0 to 100).',
      props: z.object({
        label: z.string().optional(),
        value: z.number().min(0).max(100),
      }),
      slots: [],
    },
    Separator: {
      description: 'Horizontal visual divider.',
      props: z.object({}),
      slots: [],
    },
    Slider: {
      description:
        'Numeric range slider bound via $bindState (and optional $record writable cell binding).',
      props: z.object({
        label: z.string().optional(),
        max: z.number(),
        min: z.number(),
        step: z.number().positive().optional(),
        unit: z.string().optional(),
        value: z.number().optional(),
      }),
      slots: [],
    },
    Stack: {
      description: 'Horizontal or vertical flex layout stack.',
      props: z.object({
        align: z
          .enum(['baseline', 'center', 'end', 'start', 'stretch'])
          .optional(),
        direction: z.enum(['horizontal', 'vertical']).optional(),
        gap: z.enum(['lg', 'md', 'sm', 'xs']).optional(),
        justify: z.enum(['between', 'center', 'end', 'start']).optional(),
        wrap: z.boolean().optional(),
      }),
      slots: ['default'],
    },
    Switch: {
      description: 'Boolean toggle switch bound via $bindState or setState.',
      props: z.object({
        checked: z.boolean().optional(),
        label: z.string().optional(),
      }),
      slots: [],
    },
    Table: {
      description: 'Structured tabular data display.',
      props: z.object({
        columns: z.array(
          z.object({
            key: z.string(),
            label: z.string(),
          })
        ),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      slots: [],
    },
    Tabs: {
      description: 'Segmented tab selector writing the selected tab value.',
      props: z.object({
        options: z.array(
          z.object({
            label: z.string(),
            value: z.string(),
          })
        ),
        value: z.string().optional(),
      }),
      slots: [],
    },
    Text: {
      description: 'Body or muted caption text.',
      props: z.object({
        content: z.string(),
        tone: z.enum(['default', 'muted', 'strong']).optional(),
      }),
      slots: [],
    },
  },
});

export const LIVE_BLOCK_COMPONENT_NAMES: ReadonlySet<string> = new Set(
  Object.keys(liveBlockCatalog.data.components)
);

export type SanitizeLiveBlockOptions = Readonly<{
  allowRemoteMediaUrl?: (url: string) => boolean;
  allowedComponents?: ReadonlySet<string>;
  effectiveState?: StateModel;
  maxBytes?: number;
  maxDepth?: number;
  maxNodes?: number;
  maxRepeatItems?: number;
}>;

const buildCoreSanitizeOptions = (options?: SanitizeLiveBlockOptions) => ({
  ...options,
  allowedComponents: options?.allowedComponents ?? LIVE_BLOCK_COMPONENT_NAMES,
  getByPath,
  resolveElementProps,
});

/** Sanitize and validate a `LiveBlockSpec` against `liveBlockCatalog`. */
export const sanitizeLiveBlockSpec = (
  raw: unknown,
  options?: SanitizeLiveBlockOptions
): LiveBlockSpec | null => {
  const sanitized = sanitizeLiveBlockSpecCore(
    raw,
    buildCoreSanitizeOptions(options)
  );

  return sanitized
    ? (normalizeLiveBlockSpec(sanitized) as LiveBlockSpec)
    : null;
};

/** Apply RFC 6902 SpecStream patches to a detached copy and re-sanitize. */
export const applySafeLiveBlockSpecPatches = (
  spec: LiveBlockSpec,
  patches: readonly unknown[],
  options?: SanitizeLiveBlockOptions
): LiveBlockSpec | null =>
  applySafeLiveBlockSpecPatchesCore(
    spec,
    patches,
    applySpecPatch,
    buildCoreSanitizeOptions(options)
  ) as LiveBlockSpec | null;

/** Stateful progressive SpecStream accumulator emitting sanitized specs. */
export const createLiveBlockSpecStream = (
  initialSpec: LiveBlockSpec,
  options?: SanitizeLiveBlockOptions
) => {
  const stream = createLiveBlockSpecStreamCore(
    initialSpec,
    applySpecPatch,
    buildCoreSanitizeOptions(options)
  );

  return {
    pushPatch: (rawPatch: unknown): LiveBlockSpec | null =>
      stream.pushPatch(rawPatch) as LiveBlockSpec | null,
  };
};

/** Deterministic Markdown exporter honoring cycle/depth/expanded-node bounds. */
export const liveBlockSpecToMarkdown = (
  rawSpec: unknown,
  overrideState?: StateModel
): string =>
  liveBlockSpecToMarkdownCore(
    rawSpec,
    {
      ...buildCoreSanitizeOptions(),
      evaluateVisibility: (visible, ctx) =>
        evaluateVisibility(
          visible as Parameters<typeof evaluateVisibility>[0],
          ctx
        ),
    },
    overrideState
  );

/** Deterministic plain-text exporter for search, clipboard, and `/llms.txt`. */
export const liveBlockSpecToPlainText = (
  rawSpec: unknown,
  overrideState?: StateModel
): string =>
  liveBlockSpecToPlainTextCore(
    rawSpec,
    {
      ...buildCoreSanitizeOptions(),
      evaluateVisibility: (visible, ctx) =>
        evaluateVisibility(
          visible as Parameters<typeof evaluateVisibility>[0],
          ctx
        ),
    },
    overrideState
  );

/**
 * Build a validated `LiveBlockElement` payload combining a sanitized explainer
 * spec with sanitized `$record` bindings.
 */
export const createExplainerLiveBlockSpec = (
  options: Readonly<{
    bindings?: readonly LiveBlockExplainerBinding[];
    spec: LiveBlockSpec;
    stateMode?: LiveBlockStateMode;
    title?: string;
  }>
): Readonly<{
  bindings: readonly LiveBlockExplainerBinding[];
  spec: LiveBlockSpec;
  stateMode: LiveBlockStateMode;
  title: string;
}> | null => {
  const sanitizedSpec = sanitizeLiveBlockSpec(options.spec);
  if (!sanitizedSpec) return null;
  const bindings = sanitizeExplainerBindings(options.bindings ?? []);
  return {
    bindings,
    spec: sanitizedSpec,
    stateMode: options.stateMode === 'local' ? 'local' : 'document',
    title: options.title ?? sanitizedSpec.title ?? 'Live explainer',
  };
};

/**
 * Catalog-aware `BaseLiveBlockPlugin`: configures the hoisted headless
 * `BaseLiveBlockPlugin` from `platejs/ai` with catalog/visibility Markdown and
 * plain-text exporters.
 */
export const BaseLiveBlockPlugin = createBaseLiveBlockPlugin({
  toMarkdown: liveBlockSpecToMarkdown,
  toPlainText: liveBlockSpecToPlainText,
});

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
    stateMode?: LiveBlockStateMode;
  }>
): string | null =>
  insertHeadlessLiveBlock(editor, rawSpec, {
    ...options,
    sanitizeSpec: sanitizeLiveBlockSpec,
  });

/**
 * Runtime `EditorBlockToolAdapter` wiring `liveBlock` into unified `editor_edit`
 * and `editor_read` with catalog sanitization, `allowRemoteMediaUrl`, `$record`
 * bindings, and CRDT state read.
 */
export const liveBlockAgentAdapter: EditorBlockToolAdapter =
  createLiveBlockAgentAdapter({
    applyPatches: (spec, patches, opts) =>
      applySafeLiveBlockSpecPatches(spec as LiveBlockSpec, patches, opts),
    sanitizeSpec: sanitizeLiveBlockSpec,
  });
