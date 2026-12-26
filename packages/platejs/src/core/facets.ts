import { runCorrections } from './corrections';
import {
  combineDomElementSpecs,
  combineDomLeafSpecs,
} from './dom-spec-combine';
import type { Editor } from './editor-types';
import {
  defineFacet,
  defineRunnerFacet,
  type Facet,
  type PluginNode,
  type Precedence,
  provide,
} from './facet';
import type { inputContext } from './input-rules';
import { getPluginAliases } from './plugin-core';
import { getOrInit, isFunction, isObj, isString } from './plugin-utils';
import type { CapabilitySlot, CodecEntry } from './ports';
import { repairInlineBoundaries } from './repair';
import {
  INLINE_REPAIR_HOOKS,
  type NodeSchema,
  normalizeElementChildren,
} from './schema';
import type { Transaction, TxDraft } from './tx-types';
import type {
  Commit,
  CommitDraft,
  Descendant,
  ElementNode,
  Path,
  Point,
  TextNode,
} from './types';

/** Reactive key-value store backing per-plugin client state. */
export interface StateStore<TState extends object> {
  readonly get: {
    (): Readonly<TState>;
    <K extends keyof TState>(key: K): TState[K];
    (key: string, ...args: any[]): any;
  };
  readonly set: {
    (updater: (current: Readonly<TState>) => Partial<TState> | void): void;
    <K extends keyof TState>(key: K, value: TState[K]): void;
    (patch: Partial<TState>): void;
  };
  readonly snapshot: () => Readonly<TState>;
  readonly subscribe: (
    listener: (state: Readonly<TState>, previous: Readonly<TState>) => void
  ) => () => void;
}

type DOMStyleHints = {
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly style?: Readonly<Record<string, string | number | undefined>>;
};

/** HTML tag, attribute, void, widget, and foreign-surface metadata for element specs. */
export interface DOMWrapperHint extends DOMStyleHints {
  readonly tag: string;
}

/** Static DOM rendering hints declaring tag, attributes, wrappers, and surface flags. */
export interface DOMElementSpecHint extends DOMStyleHints {
  readonly foreignSurface?:
    | 'external-text'
    | 'foreign-widget'
    | 'nested-editor';
  readonly tag: string;
  readonly void?: boolean;
  readonly widget?: boolean;
  readonly wrappers?: readonly DOMWrapperHint[];
}

/** Tag wrapper and attribute hints returned by custom leaf specs. */
export interface DOMLeafSpecHint extends DOMStyleHints {
  readonly tags?: ReadonlyArray<string | DOMWrapperHint>;
}

/** DOM rendering and click hooks declared by a plugin. */
export interface PluginDOMConfig {
  readonly element?: (element: ElementNode, path: Path) => DOMElementSpecHint;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: TextNode,
    path: Path,
    readOnly?: boolean
  ) => DOMLeafSpecHint;
  readonly onClick?: (
    event: unknown,
    element: ElementNode,
    editor: Editor
  ) => void;
}

/** Regex-triggered text input rule executed after text insertion. */
export interface PluginInputRule {
  readonly apply?: (
    context: ReturnType<typeof inputContext> & {
      decline: () => void;
      next: (value?: unknown) => void;
      plugin?: { readonly key: string; readonly name?: string };
      tx: Transaction;
    },
    match: unknown
  ) => unknown;
  readonly enabled?: (context: any) => boolean;
  readonly followUp?: (context: any, match: any) => unknown;
  readonly inline?: boolean;
  readonly match?: RegExp;
  readonly mimeTypes?: readonly string[];
  readonly on?: string;
  readonly plugin?: { readonly key: string; readonly name?: string };
  readonly priority?: number;
  readonly resolve?: (context: any) => unknown;
  readonly run?: (
    editor: Editor,
    match: RegExpMatchArray,
    point: Point,
    context?: any
  ) => boolean | void;
  readonly target?: string;
  readonly trigger?: string | RegExp | readonly string[];
}

/** Highlight or semantic-span decoration range produced by a plugin. */
export interface PluginDecorationRange {
  readonly anchor: Point;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly className?: string;
  readonly focus: Point;
  readonly highlightName?: string;
  readonly kind: 'highlight' | 'semantic-span';
}

/** Context passed to a shortcut keymap handler. */
export interface ShortcutHandlerContext {
  readonly editor: Editor;
  readonly event?: unknown;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly state?: StateStore<any>;
  readonly store?: StateStore<any>;
  readonly viewStore?: StateStore<any>;
}

/** Shortcut handler executed when a plugin keybinding matches. */
export type PluginShortcutHandler = (
  ctx: ShortcutHandlerContext
) => boolean | void;

/** Declarative shortcut descriptor supporting fail-closed read-only opt-in. */
export interface PluginShortcutSpec {
  readonly handler?: PluginShortcutHandler;
  readonly keys?: string | readonly string[] | null;
  readonly priority?: number;
  readonly readOnly?: boolean;
}

/** Shortcut binding value accepted by keymap contributions. */
export type PluginShortcutBinding =
  | PluginShortcutHandler
  | PluginShortcutSpec
  | null;

/** Compiled shortcut entry stored in `keymapFacet`. */
export interface CompiledShortcutEntry {
  readonly handler: PluginShortcutHandler;
  readonly pluginKey: string;
  readonly priority?: number;
  readonly readOnly: boolean;
}

export { type KeymapEntry, normalizeShortcutCombo } from './keymap-compile';

/** Schema contribution item collected by `schemaFacet`. */
export type SchemaContribution =
  | {
      readonly kind: 'node';
      readonly node: NodeSchema;
      readonly pluginKey?: string;
    }
  | {
      readonly kind: 'mark';
      readonly key: string;
      readonly schema?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: 'property';
      readonly key: string;
      readonly placement?: 'element' | 'text';
      readonly pluginKey?: string;
      readonly property: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: 'raw';
      readonly pluginKey?: string;
      readonly schema: unknown;
    }
  | {
      readonly kind: 'recordSet';
      readonly names?: readonly string[];
      readonly pluginKey?: string;
      readonly prefixes?: readonly string[];
    };

/** Facet collecting node, mark, property, record-set, and DSL schema contributions. */
export const schemaFacet: Facet<SchemaContribution> =
  /*#__PURE__*/
  defineFacet<SchemaContribution>('platejs:schema');

/** Contributes an element node schema definition to `schemaFacet`. */
export function nodeSchema(node: NodeSchema, pluginKey?: string): PluginNode {
  return provide(schemaFacet, {
    ...(node.inline === true && {
      [INLINE_REPAIR_HOOKS]: {
        normalize: normalizeElementChildren,
        repair: repairInlineBoundaries,
      },
    }),
    kind: 'node',
    node,
    ...(pluginKey !== undefined ? { pluginKey } : {}),
  });
}

/** Contributes a text mark schema definition to `schemaFacet`. */
export function markSchema(
  key: string,
  schema?: Readonly<Record<string, unknown>>
): PluginNode {
  return provide(schemaFacet, {
    key,
    kind: 'mark',
    ...(schema !== undefined ? { schema } : {}),
  });
}

/** Contributes a node or text property schema definition to `schemaFacet`. */
export function propertySchema(
  key: string,
  property: Readonly<Record<string, unknown>>,
  placement: 'element' | 'text' = 'element',
  pluginKey?: string
): PluginNode {
  return provide(schemaFacet, {
    key,
    kind: 'property',
    placement,
    ...(pluginKey !== undefined ? { pluginKey } : {}),
    property,
  });
}

/** Contributes declared record set names and prefixes to `schemaFacet`. */
export function recordSetSchema(spec: {
  readonly names?: readonly string[];
  readonly pluginKey?: string;
  readonly prefixes?: readonly string[];
}): PluginNode {
  return provide(schemaFacet, { kind: 'recordSet', ...spec });
}

/** Facet collecting deduplicated, priority-ordered session `CapabilitySlot`s. */
export const capabilityFacet: Facet<
  CapabilitySlot<any, any>,
  ReadonlyArray<CapabilitySlot<any, any>>
> =
  /*#__PURE__*/
  defineFacet<
    CapabilitySlot<any, any>,
    ReadonlyArray<CapabilitySlot<any, any>>
  >('platejs:capability', (values) => {
    const byId = new Map<symbol, CapabilitySlot<any, any>>();
    for (const s of values) if (s && !byId.has(s.id)) byId.set(s.id, s);
    return Object.freeze(
      [...byId.values()].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
    );
  });

/** Document correction rule executed at transaction commit time. */
export interface CorrectionEntry {
  readonly correct: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [Descendant, Path];
    readonly node: Descendant;
    readonly path: Path;
    readonly root?: string;
    readonly tx: Transaction;
  }) => void;
  readonly pluginKey?: string;
}

/** Facet collecting commit-time document correction hooks. */
export const correctionFacet: Facet<CorrectionEntry> =
  /*#__PURE__*/
  defineRunnerFacet<CorrectionEntry>('platejs:correction', runCorrections);

/** Commit invariant predicate checked during admission before commit publish. */
export interface InvariantEntry {
  readonly check: (
    ctx: CommitDraft & {
      readonly document: import('./types').DocumentValue;
      readonly draft: CommitDraft;
      readonly editor: Editor;
    }
  ) => unknown;
  readonly pluginKey?: string;
}

/** Facet collecting commit admission invariants. */
export const invariantFacet: Facet<InvariantEntry> =
  /*#__PURE__*/
  defineFacet<InvariantEntry>('platejs:invariant');

/** Lifecycle hooks for mounting/unmounting plugin runtime behavior on an editor. */
export interface PluginLifecycle {
  readonly afterPublish?: (ctx: {
    readonly commit: Commit;
    readonly editor: Editor;
  }) => void;
  readonly beforePublish?: (ctx: {
    readonly commit: CommitDraft;
    readonly draft: CommitDraft;
    readonly editor: Editor;
    readonly tx: Transaction | null;
  }) => unknown;
  readonly key?: string;
  readonly mount?: (ctx: {
    readonly editor: Editor;
    readonly getStore?: <T extends object = Record<string, unknown>>(
      plugin: string | { readonly key: string }
    ) => StateStore<T>;
  }) => (() => void) | void;
  readonly onCommit?: (ctx: {
    readonly commit: Commit;
    readonly editor: Editor;
  }) => void;
  readonly onNodeChange?: (ctx: {
    readonly commit: Commit;
    readonly editor: Editor;
  }) => void;
  readonly onTextChange?: (ctx: {
    readonly commit: Commit;
    readonly editor: Editor;
  }) => void;
}

/** Facet collecting editor lifecycle hooks (`mount`, `beforePublish`, `afterPublish`, commit listeners). */
export const lifecycleFacet: Facet<PluginLifecycle> =
  /*#__PURE__*/
  defineFacet<PluginLifecycle>('platejs:lifecycle');

/** Facet collecting post-commit listener callbacks. */
export const commitListener: Facet<
  (ctx: { readonly commit: Commit; readonly editor: Editor }) => void
> =
  /*#__PURE__*/
  defineFacet('platejs:commitListener');

/** Facet registering a trailing-block pointer-below handler (provided by `TrailingBlockPlugin`). */
export const trailingBlockClickFacet: Facet<
  (editor: Editor, clientY: number) => boolean,
  ((editor: Editor, clientY: number) => boolean) | undefined
> =
  /*#__PURE__*/
  defineFacet('platejs:trailingBlockClick', (values) => values.at(-1));

/** Facet collecting input rules sorted by descending priority. */
export const inputRuleFacet: Facet<PluginInputRule> =
  /*#__PURE__*/
  defineFacet<PluginInputRule>('platejs:inputRule', (values) =>
    Object.freeze(
      values.slice().sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    )
  );

const EMPTY_KEYMAP: ReadonlyMap<string, readonly CompiledShortcutEntry[]> =
  /*#__PURE__*/
  Object.freeze(new Map());

/** Facet collecting normalized, priority-ordered keyboard shortcut bindings. */
export const keymapFacet: Facet<
  import('./keymap-compile').KeymapEntry,
  ReadonlyMap<string, readonly CompiledShortcutEntry[]>
> =
  /*#__PURE__*/
  defineFacet<
    import('./keymap-compile').KeymapEntry,
    ReadonlyMap<string, readonly CompiledShortcutEntry[]>
  >('platejs:keymap', () => EMPTY_KEYMAP);

/** Helper providing a shortcut map into `keymapFacet`. */
export function keymap(
  pluginKey: string,
  shortcuts: Readonly<Record<string, PluginShortcutBinding>>,
  options?: { readonly precedence?: Precedence }
): PluginNode {
  return provide(keymapFacet, { pluginKey, shortcuts }, options);
}

type RemoveEmptyRule = {
  readonly removeEmpty?:
    | boolean
    | ((ctx: {
        readonly editor: Editor;
        readonly node: ElementNode;
        readonly path: Path;
        readonly root?: string;
      }) => boolean | undefined);
};

/** Editing rule contribution for break, merge, normalize, and selection affinity behaviors. */
export interface EditingRuleEntry {
  readonly break?: {
    readonly empty?: string;
    readonly emptyLineEnd?: string;
    readonly splitReset?: boolean;
  };
  readonly merge?: RemoveEmptyRule;
  readonly normalize?: RemoveEmptyRule;
  readonly pluginKey: string;
  readonly selection?: { readonly affinity?: string };
  readonly singleBlock?: boolean;
  readonly singleLine?: boolean;
  readonly type?: string;
}

/** Facet collecting declarative block/mark editing rules (`break`, `merge`, `normalize`, `affinity`). */
export const editingRuleFacet: Facet<EditingRuleEntry> =
  /*#__PURE__*/
  defineFacet<EditingRuleEntry>('platejs:editingRule');

/** Facet recording per-plugin `editOnly` visibility policy in read-only views. */
export const editOnlyFacet: Facet<
  {
    readonly key: string;
    readonly policy: boolean | Readonly<Record<string, unknown>>;
  },
  ReadonlyMap<string, boolean | Readonly<Record<string, unknown>>>
> =
  /*#__PURE__*/
  defineFacet('platejs:editOnly', (values) => {
    const map = new Map<string, boolean | Readonly<Record<string, unknown>>>();
    for (const v of values) map.set(v.key, v.policy);
    return map;
  });

/** Contribution entry matching a named plugin extension point (such as `revealTarget` or `transferVeto`). */
export interface ContributionEntry {
  readonly id: string;
  readonly pluginKey?: string;
  readonly value: unknown;
}

/** Facet collecting typed extension-point contributions (`revealTarget`, `transferVeto`, `authoredVeto`, etc.). */
export const contributionFacet: Facet<ContributionEntry> =
  /*#__PURE__*/
  defineFacet<ContributionEntry>('platejs:contribution');

/** Codec registration item for external interchange formats (`html`, `markdown`, `docx`, `plainText`). */
export interface FormatCodecContribution {
  readonly codec: CodecEntry;
  readonly format: string;
  readonly isMark?: boolean;
  readonly key: string;
}

/** Facet collecting per-format serialization and deserialization codecs. */
export const formatFacet: Facet<
  FormatCodecContribution,
  ReadonlyMap<string, ReadonlyMap<string, CodecEntry>>
> =
  /*#__PURE__*/
  defineFacet('platejs:format', (values) => {
    const out = new Map<string, Map<string, CodecEntry>>();
    for (const { codec, format, isMark, key } of values) {
      const entry = { ...codec };
      Object.defineProperties(entry, {
        __isMark: { enumerable: false, value: Boolean(isMark) },
        __key: { enumerable: false, value: key },
      });
      const byKey = getOrInit(out, format, () => new Map());
      const prev = byKey.get(key);
      if (format === 'markdown' && prev !== undefined) {
        const list = Array.isArray(prev) ? [...prev, entry] : [prev, entry];
        Object.defineProperties(list, {
          __isMark: { enumerable: false, value: Boolean(isMark) },
          __key: { enumerable: false, value: key },
        });
        byKey.set(key, list as unknown);
      } else {
        byKey.set(key, entry);
      }
    }
    return out;
  });

const HTML_RULE_KEYS =
  /^(?:continuation|createsElement|decode|decodeOnly|encode|match|prepareDocument|priority|target|unwrap)$/;

const fmtRule =
  (format: string) =>
  (key: string, codec: CodecEntry, isMark = false): PluginNode =>
    provide(formatFacet, { codec, format, isMark, key });

/** Helper registering an HTML codec rule into `formatFacet`. */
export const htmlRule = (
  key: string,
  codec: CodecEntry,
  isMark = false
): PluginNode => {
  const bad = (msg: string): never => {
    throw new Error(`Plate HTML mapping "${key}" ${msg}`);
  };
  for (const r of Array.isArray(codec) ? codec : [codec]) {
    if (!isObj(r)) bad('must return object');
    if (r.serialize || r.parse || r.deserialize || r.compilerCodec) continue;
    for (const f of Object.keys(r)) {
      if (!HTML_RULE_KEYS.test(f)) bad(`unknown field "${f}"`);
    }
    if ('match' in r && (!Array.isArray(r.match) || !r.match.length)) {
      bad('match');
    }
    if (r.decodeOnly === true) {
      if (!isFunction(r.decode)) bad('decode');
      if (r.encode !== undefined) bad('decodeOnly with encode');
    } else if (isFunction(r.decode) && !isFunction(r.encode)) bad('encode');
    if (
      (r.continuation ?? r.unwrap) !== undefined &&
      r.createsElement !== true
    ) {
      bad(
        `can use ${r.continuation !== undefined ? 'continuation' : 'unwrap'} only with createsElement: true.`
      );
    }
  }
  return provide(formatFacet, { codec, format: 'html', isMark, key });
};

/** Helper registering a Markdown codec rule into `formatFacet`. */
export const markdownRule =
  /*#__PURE__*/
  fmtRule('markdown');

/** Helper registering a DOCX codec rule into `formatFacet`. */
export const docxRule =
  /*#__PURE__*/
  fmtRule('docx');

/** Helper registering a plain-text encoder rule into `formatFacet`. */
export const plainTextRule =
  /*#__PURE__*/
  fmtRule('plainText');

export { dataTransferFormatFacet } from './transfer-format-validate';

/** Read-interceptor function signature for slice export/import/landing and node selectability facets. */
export type ReadHookFn<In = any, Out = any> = (ctx: {
  readonly editor: Editor;
  readonly input: In;
  readonly next: (input?: In) => Out;
}) => Out;

/** Facet for plugins customizing `sliceExport` output. */
export const sliceExportFacet: Facet<ReadHookFn> =
  /*#__PURE__*/
  defineFacet<ReadHookFn>('platejs:sliceExport');

/** Facet for plugins customizing `sliceImport` input. */
export const sliceImportFacet: Facet<ReadHookFn> =
  /*#__PURE__*/
  defineFacet<ReadHookFn>('platejs:sliceImport');

/** Facet for plugins customizing `sliceLanding` placement. */
export const sliceLandingFacet: Facet<ReadHookFn> =
  /*#__PURE__*/
  defineFacet<ReadHookFn>('platejs:sliceLanding');

/** Facet for plugins customizing `nodes.isSelectable` checks. */
export const nodeSelectableFacet: Facet<
  ReadHookFn<{ readonly element: ElementNode }, boolean>
> =
  /*#__PURE__*/
  defineFacet('platejs:nodeSelectable');

/** Runs a chain of `ReadHookFn` facet values around `baseFn`. */
export function runReadHooks<In, Out>(
  hooks: ReadonlyArray<ReadHookFn<In, Out>>,
  editor: Editor,
  input: In,
  baseFn: (resolved: In) => Out
): Out {
  if (!hooks.length) return baseFn(input);
  const dispatch = (idx: number, cur: In): Out => {
    if (idx >= hooks.length) return baseFn(cur);
    return hooks[idx]({
      editor,
      input: cur,
      next: (...a: [input?: In]) =>
        dispatch(idx + 1, a.length ? (a[0] as In) : cur),
    });
  };
  return dispatch(0, input);
}

/** Facet for feature-owned slice node rebasing on paste/replace (e.g. list depth & listId rebasing). */
export const sliceRebaseFacet: Facet<
  (
    draft: TxDraft,
    target: ElementNode,
    targetPath: Path,
    nodes: readonly Descendant[],
    isEmptyBlock: boolean,
    root?: string
  ) => readonly Descendant[]
> =
  /*#__PURE__*/
  defineFacet('platejs:sliceRebase');

/** Facet for feature-owned grid selection slice replacement (e.g. table cell clearing). */
export const gridReplaceFacet: Facet<
  (
    tx: Transaction,
    draft: TxDraft,
    selection: any,
    nodes: readonly Descendant[],
    root: string | undefined,
    coalesceInline: (list: readonly Descendant[]) => Descendant[]
  ) => boolean
> =
  /*#__PURE__*/
  defineFacet('platejs:gridReplace');

/** Facet mapping element node types to pure DOM spec renderers (`renderer: null` clears inherited spec). */
export const domElementSpecFacet: Facet<
  {
    readonly renderer: NonNullable<PluginDOMConfig['element']> | null;
    readonly type: string;
  },
  ReadonlyMap<string, NonNullable<PluginDOMConfig['element']>>
> =
  /*#__PURE__*/
  defineFacet('platejs:domElementSpec', combineDomElementSpecs);

/** Facet collecting leaf mark DOM spec renderers. */
export const domLeafSpecFacet: Facet<NonNullable<PluginDOMConfig['leaf']>> =
  /*#__PURE__*/
  defineFacet('platejs:domLeafSpec', combineDomLeafSpecs);

/** Static HTML renderer entry collected by `renderStaticFacet`. */
export interface RenderStaticEntry {
  readonly options: Readonly<Record<string, unknown>>;
  readonly render: (
    node: ElementNode | TextNode,
    childrenHtml: string,
    options: any
  ) => string;
  readonly type: string;
}

/** Facet mapping element/mark types to static HTML renderers. */
export const renderStaticFacet: Facet<
  RenderStaticEntry,
  ReadonlyMap<string, RenderStaticEntry>
> =
  /*#__PURE__*/
  defineFacet(
    'platejs:renderStatic',
    (values) => new Map(values.map((v) => [v.type, v]))
  );

/** Decoration provider entry collected by `decorationFacet`. */
export interface DecorationFacetEntry {
  readonly decorate: unknown;
  readonly pluginKey: string;
}

/** Facet collecting runtime/static decoration providers. */
export const decorationFacet: Facet<DecorationFacetEntry> =
  /*#__PURE__*/
  defineFacet('platejs:decoration', (values) => {
    const out: DecorationFacetEntry[] = [];
    for (const v of values) {
      if (v.pluginKey) {
        const idx = out.findIndex((e) => e.pluginKey === v.pluginKey);
        if (idx !== -1) {
          const prev = out[idx];
          out[idx] =
            isObj(prev.decorate) && isObj(v.decorate)
              ? {
                  ...v,
                  decorate: { ...prev.decorate, ...v.decorate },
                }
              : v;
          continue;
        }
      } else if (out.some((e) => e.decorate === v.decorate)) {
        continue;
      }
      out.push(v);
    }
    return out;
  });

/** Node-prop injection entry collected by `injectFacet`. */
export interface InjectFacetEntry {
  readonly inject: Readonly<Record<string, unknown>>;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly pluginKey: string;
  readonly targetPlugins?: readonly string[];
}

/** Facet collecting element/leaf prop injection rules. */
export const injectFacet: Facet<InjectFacetEntry> =
  /*#__PURE__*/
  defineFacet('platejs:inject');

/** Named UI slot entry collected by `slotFacet`. */
export interface SlotFacetEntry {
  readonly component: unknown;
  readonly name: string;
  readonly pluginKey: string;
}

/** Facet collecting named UI slots grouped by slot name. */
export const slotFacet: Facet<
  SlotFacetEntry,
  ReadonlyMap<
    string,
    ReadonlyArray<{ readonly component: unknown; readonly pluginKey: string }>
  >
> =
  /*#__PURE__*/
  defineFacet('platejs:slot', (values) => {
    const map = new Map<
      string,
      Array<{ readonly component: unknown; readonly pluginKey: string }>
    >();
    for (const { component, name, pluginKey } of values) {
      if (component == null) continue;
      const list = getOrInit(map, name, () => []);
      const idx = list.findIndex((e) => e.pluginKey === pluginKey);
      list[idx === -1 ? list.length : idx] = { component, pluginKey };
    }
    return map;
  });

/** Shared facet identifier for native React node views. */
export const NODE_VIEW_FACET_NAME = 'platejs/react:nodeView';

/** Shared facet identifier for native React mark views. */
export const MARK_VIEW_FACET_NAME = 'platejs/react:markView';

/** Shared facet identifier for React render metadata. */
export const REACT_RENDER_FACET_NAME = 'platejs:reactRender';

/** Component registration entry collected by `componentFacet`. */
export interface ComponentFacetEntry {
  readonly component: unknown;
  readonly pluginKey: string;
  readonly type: string;
}

/** Facet mapping node/plugin keys to React components. */
export const componentFacet: Facet<
  ComponentFacetEntry,
  ReadonlyMap<string, unknown>
> =
  /*#__PURE__*/
  defineFacet('platejs:component', (values, compiled) => {
    const map = new Map<string, unknown>();
    if (!values.length) return map;
    const aliases = new Map<string, string>();
    for (const s of (compiled?.facetValues.get(schemaFacet) ??
      []) as ReadonlyArray<Record<string, any>>) {
      const nt = s.kind === 'node' ? s.node?.type : undefined;
      if (isString(s.pluginKey) && isString(nt) && s.pluginKey !== nt) {
        aliases.set(s.pluginKey, nt);
      }
    }
    for (const v of values) {
      const t =
        v.type === v.pluginKey ? (aliases.get(v.pluginKey) ?? v.type) : v.type;
      map.set(t, v.component);
      map.set(v.pluginKey, v.component);
      map.set(v.type, v.component);
    }
    const schemaAliases = compiled ? getPluginAliases(compiled) : undefined;
    if (schemaAliases) {
      for (const [k, t] of schemaAliases) {
        if (!map.has(t) && map.has(k)) map.set(t, map.get(k));
      }
    }
    return map;
  });

/** DOM event handler entry collected by `domEventFacet`. */
export interface DomEventFacetEntry {
  readonly on: Readonly<Record<string, unknown>>;
  readonly pluginKey: string;
}

/** Facet collecting DOM-level event handlers (`keyDown`, `cut`, `pointerSelectionEnd`, `onClick`). */
export const domEventFacet: Facet<DomEventFacetEntry> =
  /*#__PURE__*/
  defineFacet('platejs:domEvent');

/** Reactive client store declaration collected by `pluginStoreFacet`. */
export interface PluginStoreSpec {
  readonly initialState?:
    | Readonly<Record<string, unknown>>
    | ((options?: any) => Readonly<Record<string, unknown>>);
  readonly initialViewState?:
    | Readonly<Record<string, unknown>>
    | ((options?: any) => Readonly<Record<string, unknown>>);
  readonly key: string;
}

const mergeStoreInit = (
  a: PluginStoreSpec['initialState'],
  b: PluginStoreSpec['initialState']
): PluginStoreSpec['initialState'] =>
  a && b
    ? (opts?: any) => ({
        ...(isFunction(a) ? a(opts) : a),
        ...(isFunction(b) ? b(opts) : b),
      })
    : (b ?? a);

/** Facet registering reactive per-editor and per-view client stores. */
export const pluginStoreFacet: Facet<
  PluginStoreSpec,
  ReadonlyMap<string, PluginStoreSpec>
> =
  /*#__PURE__*/
  defineFacet('platejs:pluginStore', (values) => {
    const map = new Map<string, PluginStoreSpec>();
    for (const v of values) {
      const prev = map.get(v.key);
      map.set(
        v.key,
        prev
          ? {
              initialState: mergeStoreInit(prev.initialState, v.initialState),
              initialViewState: mergeStoreInit(
                prev.initialViewState,
                v.initialViewState
              ),
              key: v.key,
            }
          : v
      );
    }
    return map;
  });

const transactionOnly =
  /*#__PURE__*/
  new WeakSet<object>();

/** Restricts a helper command to explicit editor transactions. */
export function txOnly<T extends (...args: never[]) => unknown>(fn: T): T {
  transactionOnly.add(fn);
  return fn;
}

/** Checks whether a function requires an explicit transaction via `txOnly`. */
export const isTransactionOnly = (fn: unknown): boolean =>
  isFunction(fn) && transactionOnly.has(fn);
