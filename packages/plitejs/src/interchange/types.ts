import type {
  ContentSlice,
  Descendant,
  Editor,
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorJsonObject,
  EditorJsonValue,
  Element,
  JsonEditorValue,
  Range,
  SchemaLens,
  SchemaSensitivitySource,
  SensitivityLabel,
  SensitivityLattice,
  Text,
  TextQuoteAnchor,
  TextQuoteRelocation,
} from '../index';

/** Supported markup namespaces on `InterchangeElementNode`. */
export type InterchangeNamespace = 'html' | 'mathml' | 'svg';

/** Byte/code-unit source span recorded by parsers or diagnostics. */
export type InterchangeSourceSpan = Readonly<{
  endOffset: number;
  startOffset: number;
}>;

/** Plain text leaf inside an `InterchangeTree`. */
export type InterchangeTextNode = Readonly<{
  kind: 'text';
  source?: InterchangeSourceSpan;
  text: string;
}>;

/** Markup comment node inside an `InterchangeTree`. */
export type InterchangeCommentNode = Readonly<{
  kind: 'comment';
  source?: InterchangeSourceSpan;
  value: string;
}>;

/**
 * Element node inside an `InterchangeTree`.
 *
 * `styles` is the sole canonical owner of inline CSS declarations; canonical
 * nodes never keep a `'style'` key inside `attributes`.
 */
export type InterchangeElementNode = Readonly<{
  attributes: Readonly<Record<string, string>>;
  children: readonly InterchangeNode[];
  kind: 'element';
  namespace?: InterchangeNamespace;
  source?: InterchangeSourceSpan;
  styles?: Readonly<Record<string, string>>;
  tag: string;
}>;

/** Union of all nodes inside an `InterchangeTree`. */
export type InterchangeNode =
  | InterchangeCommentNode
  | InterchangeElementNode
  | InterchangeTextNode;

/** Unconsumed foreign markup metadata preserved across round-trips. */
export type InterchangePreservedBag = Readonly<{
  attributes?: Readonly<Record<string, string>>;
  classes?: readonly string[];
  namespace?: InterchangeNamespace;
  styles?: Readonly<Record<string, string>>;
  tag?: string;
}>;

/** Sidecar carrying a `#22` `TextQuoteAnchor` with caller metadata. */
export type InterchangeAnchorSidecar = Readonly<{
  anchor: TextQuoteAnchor;
  id: string;
  kind?: string;
  meta?: EditorJsonObject;
}>;

/** Sidecar carrying `#24` authored review record sets (`authored-*` only). */
export type InterchangeReviewSidecar = Readonly<{
  records?: EditorDocumentRecords;
}>;

/** Neutral sidecars attached to an `InterchangeTree`. */
export type InterchangeSidecars = Readonly<{
  anchors?: readonly InterchangeAnchorSidecar[];
  foreign?: Readonly<Record<string, EditorJsonValue>>;
  preservedByNodeId?: Readonly<Record<string, InterchangePreservedBag>>;
  review?: InterchangeReviewSidecar;
}>;

/**
 * Strictly immutable, JSON-serializable, DOM-free interchange tree carrying
 * open-slice boundary depths, named roots, and neutral sidecars.
 */
export type InterchangeTree = Readonly<{
  nodes: readonly InterchangeNode[];
  openEnd: number;
  openStart: number;
  roots?: Readonly<Record<string, readonly InterchangeNode[]>>;
  sidecars?: InterchangeSidecars;
}>;

/** Policy governing whether lossy content conversions warn or fail closed. */
export type InterchangeLossPolicy = 'allow' | 'reject';

/** Whether a diagnostic reflects visible content loss or lossless safety/preservation. */
export type InterchangeDiagnosticImpact = 'lossless' | 'lossy';

/** Diagnostic severity level. */
export type InterchangeDiagnosticSeverity = 'error' | 'warning';

/** Category of construct a diagnostic describes. */
export type InterchangeDiagnosticKind =
  | 'anchor'
  | 'attribute'
  | 'authored'
  | 'content'
  | 'element'
  | 'limit'
  | 'parse'
  | 'property'
  | 'schema'
  | 'style'
  | 'url';

/** Action taken when producing a diagnostic. */
export type InterchangeDiagnosticAction =
  | 'clamped'
  | 'dropped'
  | 'preserved'
  | 'rejected'
  | 'removed'
  | 'unwrapped';

/** Machine-readable diagnostic codes emitted by the interchange pipeline. */
export type InterchangeDiagnosticCode =
  | 'interchange-anchor-fuzzy'
  | 'interchange-anchor-orphaned'
  | 'interchange-authored-dropped'
  | 'interchange-authored-invalid'
  | 'interchange-limit-exceeded'
  | 'interchange-loss-rejected'
  | 'interchange-parse-error'
  | 'interchange-property-dropped'
  | 'interchange-sanitized-attribute'
  | 'interchange-sanitized-element'
  | 'interchange-sanitized-style'
  | 'interchange-sanitized-url'
  | 'interchange-schema-invalid'
  | 'interchange-schema-lens-error'
  | 'interchange-sensitivity-denied'
  | 'interchange-sensitivity-redacted'
  | 'interchange-unknown-attribute-preserved'
  | 'interchange-unsupported-node';

/** Structured diagnostic emitted during parsing, sanitization, upcast, or downcast. */
export type InterchangeDiagnostic = Readonly<{
  action: InterchangeDiagnosticAction;
  code: InterchangeDiagnosticCode;
  impact: InterchangeDiagnosticImpact;
  kind: InterchangeDiagnosticKind;
  message: string;
  nodePath?: readonly number[];
  severity: InterchangeDiagnosticSeverity;
  source?: InterchangeSourceSpan;
}>;

/** Warning-only diagnostic carried on successful outcomes. */
export type InterchangeWarningDiagnostic = InterchangeDiagnostic &
  Readonly<{ severity: 'warning' }>;

/** Error diagnostic leading a failed outcome's non-empty diagnostic tuple. */
export type InterchangeErrorDiagnostic = InterchangeDiagnostic &
  Readonly<{ severity: 'error' }>;

/** Hard resource bounds enforced during parsing, sanitization, and conversion. */
export type InterchangeLimits = Readonly<{
  /** Maximum UTF-8 byte length for HTML input/output. Defaults to `5_242_880` (5 MiB). */
  maxBytes?: number;
  /** Maximum element nesting depth. Defaults to `256`. */
  maxDepth?: number;
  /** Maximum total node count across primary nodes, roots, and sidecars. Defaults to `100_000`. */
  maxNodes?: number;
}>;

/** Resolved concrete limits after defaults and upfront validation. */
export type ResolvedInterchangeLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

/** URL security sink role governing allowed schemes and normalization. */
export type InterchangeUrlRole =
  | 'embed'
  | 'file'
  | 'image'
  | 'media'
  | 'navigation';

/** Outcome of evaluating a URL against an `InterchangeUrlRole`. */
export type InterchangeUrlDecision =
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: 'empty' | 'malformed' | 'scheme' }>;

/**
 * Declarative allowlist sanitization policy operating on `InterchangeTree`.
 *
 * Options can only tighten the built-in invariant safety floor (unsafe rawtext
 * tags, event handlers, `srcdoc`, script-capable URLs, resource-bearing CSS,
 * and prototype-pollution keys are always blocked).
 */
export type InterchangeSanitizePolicy = Readonly<{
  allowComments?: boolean;
  allowDataAttributes?: boolean;
  allowMathml?: boolean;
  allowSvg?: boolean;
  allowedAttributes?:
    | Readonly<Record<string, readonly string[]>>
    | ReadonlySet<string>;
  allowedNavigationSchemes?: readonly string[];
  allowedStyles?: ReadonlySet<string>;
  allowedTags?: ReadonlySet<string>;
  limits?: InterchangeLimits;
  resolveUrlRole?: (
    tag: string,
    attribute: string
  ) => InterchangeUrlRole | undefined;
}>;

/** Discriminated result returned by `sanitizeInterchangeTree` and `parseInterchangeHtml`. */
export type InterchangeSanitizeResult =
  | Readonly<{
      diagnostics: readonly InterchangeWarningDiagnostic[];
      ok: true;
      tree: InterchangeTree;
    }>
  | Readonly<{
      diagnostics: readonly [
        InterchangeErrorDiagnostic,
        ...InterchangeDiagnostic[],
      ];
      ok: false;
    }>;

/** Options for pure-TS HTML fragment parsing into `InterchangeTree`. */
export type ParseInterchangeHtmlOptions = Readonly<{
  limits?: InterchangeLimits;
  preserveComments?: boolean;
  sanitize?: InterchangeSanitizePolicy | false;
}>;

/** Options for pure-TS HTML serialization from `InterchangeTree`. */
export type SerializeInterchangeHtmlOptions = Readonly<{
  includeOpenDepthAttributes?: boolean;
  limits?: InterchangeLimits;
  sanitize?: InterchangeSanitizePolicy | false;
}>;

/** Discriminated result returned by `serializeInterchangeHtml`. */
export type InterchangeSerializeHtmlResult =
  | Readonly<{
      diagnostics: readonly InterchangeWarningDiagnostic[];
      html: string;
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [
        InterchangeErrorDiagnostic,
        ...InterchangeDiagnostic[],
      ];
      ok: false;
    }>;

/** Narrow schema view compatible with `EditorStateSchemaApi` and Plate format schema views. */
export type InterchangeSchemaView = Readonly<{
  allowsElementType?: (type: string) => boolean;
  isInline?: (element: Element) => boolean;
  isVoid?: (element: Element) => boolean;
}>;

/** Converter execution priority (higher runs first; ties break by registration order). */
export type InterchangePriority =
  | 'high'
  | 'highest'
  | 'low'
  | 'lowest'
  | 'normal'
  | number;

/**
 * Traversal-scoped transactional claim handle for an `InterchangeElementNode`.
 *
 * Claims made during a rule invocation commit only if the rule returns a
 * non-`undefined` outcome; returning `undefined` rolls back every claim from
 * that call so lower-priority rules and preservation bags still see them.
 */
export type InterchangeConsumable = Readonly<{
  attribute: (name: string) => boolean;
  attributes: (...names: readonly string[]) => boolean;
  className: (name: string) => boolean;
  element: () => boolean;
  hasAttribute: (name: string) => boolean;
  hasClassName: (name: string) => boolean;
  hasElement: () => boolean;
  hasStyle: (property: string) => boolean;
  style: (property: string) => boolean;
}>;

/** Declarative selector for matching `InterchangeElementNode`s in O(1) by tag. */
export type InterchangeElementMatcher = Readonly<{
  attributes?: readonly string[];
  classes?: readonly string[];
  namespace?: InterchangeNamespace;
  styles?: readonly string[];
  tag?: string | readonly string[];
  when?: (node: InterchangeElementNode) => boolean;
}>;

/** Context supplied to upcast converter callbacks. */
export type InterchangeUpcastContext = Readonly<{
  consume: InterchangeConsumable;
  convertChildren: (
    children?: readonly InterchangeNode[]
  ) => readonly Descendant[];
  path: readonly number[];
  report: (diagnostic: Omit<InterchangeWarningDiagnostic, 'severity'>) => void;
  schema?: InterchangeSchemaView;
}>;

/** Context supplied to downcast converter callbacks. */
export type InterchangeDowncastContext = Readonly<{
  consumeProperty: (key: string) => boolean;
  convertChildren: (
    children: readonly Descendant[]
  ) => readonly InterchangeNode[];
  hasProperty: (key: string) => boolean;
  path: readonly number[];
  preservedBag?: InterchangePreservedBag;
  report: (diagnostic: Omit<InterchangeWarningDiagnostic, 'severity'>) => void;
  schema?: InterchangeSchemaView;
}>;

/** Discriminated upcast rule (element replacement, element property patch, or text mark). */
export type InterchangeUpcastRule =
  | Readonly<{
      convert: (
        node: InterchangeElementNode,
        context: InterchangeUpcastContext
      ) =>
        | Readonly<{ action: 'drop' }>
        | Readonly<{ action: 'replace'; nodes: readonly Descendant[] }>
        | undefined;
      match: InterchangeElementMatcher | string | readonly string[];
      role: 'element';
    }>
  | Readonly<{
      convert: (
        node: InterchangeElementNode,
        context: InterchangeUpcastContext
      ) =>
        | Readonly<{ action: 'drop' }>
        | Readonly<{
            action: 'patch';
            properties: Readonly<Record<string, EditorJsonValue>>;
          }>
        | undefined;
      match: InterchangeElementMatcher | string | readonly string[];
      role: 'attribute';
    }>
  | Readonly<{
      convert: (
        node: InterchangeElementNode,
        context: InterchangeUpcastContext
      ) =>
        | Readonly<{ action: 'drop' }>
        | Readonly<{
            action: 'mark';
            marks: Readonly<Record<string, EditorJsonValue>>;
          }>
        | undefined;
      match: InterchangeElementMatcher | string | readonly string[];
      role: 'mark';
    }>;

/** Discriminated downcast rule (element emission, element attribute patch, or text mark wrapper). */
export type InterchangeDowncastRule =
  | Readonly<{
      convert: (
        node: Element,
        context: InterchangeDowncastContext
      ) =>
        | Readonly<{ action: 'drop' }>
        | Readonly<{ action: 'replace'; nodes: readonly InterchangeNode[] }>
        | undefined;
      match:
        | Readonly<{
            type: string | readonly string[];
            when?: (node: Element) => boolean;
          }>
        | string
        | readonly string[];
      role: 'element';
    }>
  | Readonly<{
      convert: (
        node: Element,
        context: InterchangeDowncastContext
      ) =>
        | Readonly<{
            action: 'patch';
            attributes?: Readonly<Record<string, string>>;
            classes?: readonly string[];
            styles?: Readonly<Record<string, string>>;
          }>
        | undefined;
      match: Readonly<{
        key: string;
        type?: string | readonly string[];
        when?: (node: Element) => boolean;
      }>;
      role: 'attribute';
    }>
  | Readonly<{
      convert: (
        node: Text,
        context: InterchangeDowncastContext
      ) =>
        | Readonly<{
            action: 'wrap';
            attributes?: Readonly<Record<string, string>>;
            classes?: readonly string[];
            namespace?: InterchangeNamespace;
            styles?: Readonly<Record<string, string>>;
            tag: string;
          }>
        | undefined;
      match: Readonly<{
        key: string;
        when?: (node: Text) => boolean;
      }>;
      role: 'mark';
    }>;

/** Bidirectional or unidirectional converter registered on an `InterchangePipeline`. */
export type InterchangeConverter = Readonly<{
  downcast?: InterchangeDowncastRule | readonly InterchangeDowncastRule[];
  id: string;
  priority?: InterchangePriority;
  upcast?: InterchangeUpcastRule | readonly InterchangeUpcastRule[];
}>;

/** Policy for preserving unconsumed safe attributes/styles/classes across round-trips. */
export type InterchangeUnknownAttributePolicy = Readonly<{
  /**
   * - `'sidecar'` (default): stores unconsumed safe metadata in `sidecars.preservedByNodeId` keyed strictly by `node.id` (schema-neutral).
   * - `'bag'`: stores unconsumed safe metadata on `node[propertyKey]` (requires schema to admit `propertyKey`).
   * - `'none'`: drops unconsumed attributes with a warning diagnostic.
   */
  mode: 'bag' | 'none' | 'sidecar';
  preserveClasses?: boolean;
  preserveStyles?: boolean;
  preserveUnmappedElements?: boolean;
  propertyKey?: string;
}>;

/** How `#24` authored review marks are handled across interchange boundaries. */
export type InterchangeAuthoredMode =
  | 'accepted'
  | 'preserve'
  | 'proposed'
  | 'strip';

/** Optional external projector matching `projectAuthoredDocument`. */
export type InterchangeAuthoredProjector = (
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed'
) =>
  | Readonly<{
      document: EditorDocumentValue;
      mapLocation?: (root: string, range: Range) => Range | null;
      ok: true;
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

/** Monotonic sensitivity egress policy enforced prior to interchange downcast conversion and anchor capture. */
export type InterchangeSensitivityPolicy = Readonly<{
  /** Maximum sensitivity label permitted in the exported artifact (`clearance ⊒ label`). */
  clearance: SensitivityLabel;
  /** Property key inspected on blocks, text marks, and records (default `'sensitivity'`). */
  labelProperty?: string;
  /** Sensitivity lattice governing ordering and compartments (default `DEFAULT_SENSITIVITY_LATTICE`). */
  lattice?: SensitivityLattice;
  /** How non-dominated content is handled: `'reject'` (default, fail-closed), `'redact'`, or `'strip'`. */
  mode?: 'redact' | 'reject' | 'strip';
  /** Replacement text used in `'redact'` mode (default `'[REDACTED]'`). */
  redactionText?: string;
  /** Optional editor schema supplying static `#1` record field `acl.sensitivity` floors. */
  schema?: SchemaSensitivitySource | null;
}>;

/** Configuration for `createInterchangePipeline`. */
export type InterchangePipelineOptions = Readonly<{
  /** Default authored handling on downcast (`'accepted'`) and upcast (`'strip'`). */
  authored?: InterchangeAuthoredMode;
  converters: readonly InterchangeConverter[];
  fallbackBlockType?: string;
  limits?: InterchangeLimits;
  lossPolicy?: InterchangeLossPolicy;
  projectAuthored?: InterchangeAuthoredProjector;
  sanitize?: InterchangeSanitizePolicy | false;
  schema?: InterchangeSchemaView;
  schemaLens?: SchemaLens;
  sensitivity?: InterchangeSensitivityPolicy;
  unknownAttributes?: InterchangeUnknownAttributePolicy;
}>;

/** Relocation receipt for a `#22` sidecar anchor resolved against upcasted content. */
export type InterchangeAnchorRelocationReport = Readonly<{
  id: string;
  kind?: string;
  meta?: EditorJsonObject;
  relocation: TextQuoteRelocation;
}>;

/** Options for `pipeline.upcast` and `pipeline.upcastHtml`. */
export type InterchangeUpcastOptions = Readonly<{
  /**
   * Defaults to `'strip'` for safe generic paste. Pass `'preserve'` only on
   * trusted review interchange boundaries (`trustReviewSidecars: true` to
   * admit `sidecars.review.records` for whole-document loads).
   */
  authored?: InterchangeAuthoredMode;
  lossPolicy?: InterchangeLossPolicy;
  maxAnchorErrorRatio?: number;
  schemaLens?: SchemaLens;
  trustReviewSidecars?: boolean;
}>;

/** Discriminated result returned by `pipeline.upcast` and `pipeline.upcastHtml`. */
export type InterchangeUpcastResult =
  | Readonly<{
      anchorRelocations: readonly InterchangeAnchorRelocationReport[];
      diagnostics: readonly InterchangeWarningDiagnostic[];
      ok: true;
      records?: EditorDocumentRecords;
      sidecars?: InterchangeSidecars;
      slice: ContentSlice;
    }>
  | Readonly<{
      diagnostics: readonly [
        InterchangeErrorDiagnostic,
        ...InterchangeDiagnostic[],
      ];
      ok: false;
    }>;

/** Anchor capture request passed to `pipeline.downcast`. */
export type InterchangeDowncastAnchorRequest = Readonly<{
  id: string;
  kind?: string;
  meta?: EditorJsonObject;
  range: Range;
}>;

type InterchangeDowncastCommonOptions = Readonly<{
  anchors?: readonly InterchangeDowncastAnchorRequest[];
  authored?: InterchangeAuthoredMode;
  contextLength?: number;
  foreign?: Readonly<Record<string, EditorJsonValue>>;
  lossPolicy?: InterchangeLossPolicy;
  preservedByNodeId?: Readonly<Record<string, InterchangePreservedBag>>;
  projectAuthored?: InterchangeAuthoredProjector;
  schemaLens?: SchemaLens;
  sensitivity?: InterchangeSensitivityPolicy;
}>;

/** Discriminated input to `pipeline.downcast` and `pipeline.downcastHtml`. */
export type InterchangeDowncastInput =
  | (InterchangeDowncastCommonOptions &
      Readonly<{
        kind: 'slice';
        records?: EditorDocumentRecords;
        slice: ContentSlice;
      }>)
  | (InterchangeDowncastCommonOptions &
      Readonly<{
        document: JsonEditorValue;
        kind: 'document';
      }>)
  | (InterchangeDowncastCommonOptions &
      Readonly<{
        editor: Editor;
        kind: 'editor';
      }>);

/** Discriminated result returned by `pipeline.downcast`. */
export type InterchangeDowncastResult =
  | Readonly<{
      diagnostics: readonly InterchangeWarningDiagnostic[];
      maxSensitivity?: SensitivityLabel;
      ok: true;
      tree: InterchangeTree;
    }>
  | Readonly<{
      diagnostics: readonly [
        InterchangeErrorDiagnostic,
        ...InterchangeDiagnostic[],
      ];
      ok: false;
    }>;

/** Discriminated result returned by `pipeline.downcastHtml`. */
export type InterchangeDowncastHtmlResult =
  | Readonly<{
      diagnostics: readonly InterchangeWarningDiagnostic[];
      html: string;
      maxSensitivity?: SensitivityLabel;
      ok: true;
      tree: InterchangeTree;
    }>
  | Readonly<{
      diagnostics: readonly [
        InterchangeErrorDiagnostic,
        ...InterchangeDiagnostic[],
      ];
      ok: false;
    }>;

/** Compiled deterministic bidirectional interchange pipeline. */
export type InterchangePipeline = Readonly<{
  downcast: (input: InterchangeDowncastInput) => InterchangeDowncastResult;
  downcastHtml: (
    input: InterchangeDowncastInput,
    options?: SerializeInterchangeHtmlOptions
  ) => InterchangeDowncastHtmlResult;
  upcast: (
    tree: InterchangeTree,
    options?: InterchangeUpcastOptions
  ) => InterchangeUpcastResult;
  upcastHtml: (
    html: string,
    options?: InterchangeUpcastOptions & ParseInterchangeHtmlOptions
  ) => InterchangeUpcastResult;
}>;
