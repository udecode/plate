import { CAPABILITY_RUNTIME } from './capability-runtime';
import { runCorrections } from './corrections';
import {
  applyWrapNodeChildren,
  collectCustomLeafSpecs,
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
import { INPUT_RULE_RUNNER } from './input-rule-runner';
import type { inputContext } from './input-rules';
import { compileKeymap, type KeymapEntry } from './keymap-compile';
import {
  type CompiledPlugins,
  getPluginAliases,
  STORE_RESET_HOOK,
} from './plugin-core';
import { getPluginStore, getPluginViewStore } from './plugin-stores';
import { getOrInit, isFunction, isObj, isString } from './plugin-utils';
import type { CapabilitySlot, CodecEntry } from './ports';
import { INJECT_RUNNER } from './render-injects';
import { RENDER_SPEC_RUNNER } from './render-spec';
import { RENDER_SPEC_KEY } from './render-spec-lite';
import { normalizeInlineDoc, repairInlineBoundaries } from './repair';
import {
  INLINE_REPAIR_HOOKS,
  type NodeSchema,
  normalizeElementChildren,
  SCHEMA_DSL_HOOK,
} from './schema';
import type { Transaction, TxDraft } from './tx-types';
import type * as T from './types';
import { FULL_SCHEMA_DSL_HOOK } from './validate';

type Rec = Readonly<Record<string, unknown>>;
type CommitCtx = { readonly commit: T.Commit; readonly editor: Editor };
type CapSlot = CapabilitySlot<any, any>;
type EoVal = boolean | Rec;
type ElSpec = NonNullable<PluginDOMConfig['element']>;
type KeymapMap = ReadonlyMap<string, readonly CompiledShortcutEntry[]>;
type SlotItem = { readonly component: unknown; readonly pluginKey: string };
type ClickFn = (editor: Editor, clientY: number) => boolean;
type KeyRef = { readonly key: string; readonly name?: string };
type RMap<K, V> = ReadonlyMap<K, V>;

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
    fn: (s: Readonly<TState>, prev: Readonly<TState>) => void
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
  readonly element?: (el: T.ElementNode, path: T.Path) => DOMElementSpecHint;
  readonly leaf?: (
    marks: Rec,
    text: T.TextNode,
    path: T.Path,
    ro?: boolean
  ) => DOMLeafSpecHint;
  readonly onClick?: (
    event: unknown,
    el: T.ElementNode,
    editor: Editor
  ) => void;
}
/** Regex-triggered text input rule executed after text insertion. */
export interface PluginInputRule {
  readonly apply?: (
    ctx: ReturnType<typeof inputContext> & {
      decline: () => void;
      next: (v?: unknown) => void;
      plugin?: KeyRef;
      tx: Transaction;
    },
    match: unknown
  ) => unknown;
  readonly enabled?: (ctx: any) => boolean;
  readonly followUp?: (ctx: any, match: any) => unknown;
  readonly inline?: boolean;
  readonly match?: RegExp;
  readonly mimeTypes?: readonly string[];
  readonly on?: string;
  readonly plugin?: KeyRef;
  readonly priority?: number;
  readonly resolve?: (ctx: any) => unknown;
  readonly run?: (
    e: Editor,
    m: RegExpMatchArray,
    pt: T.Point,
    ctx?: any
  ) => boolean | void;
  readonly target?: string;
  readonly trigger?: string | RegExp | readonly string[];
}
/** Highlight or semantic-span decoration range produced by a plugin. */
export interface PluginDecorationRange {
  readonly anchor: T.Point;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly className?: string;
  readonly focus: T.Point;
  readonly highlightName?: string;
  readonly kind: 'highlight' | 'semantic-span';
}
/** Context passed to a shortcut keymap handler. */
export interface ShortcutHandlerContext {
  readonly editor: Editor;
  readonly event?: unknown;
  readonly options?: Rec;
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
/** Schema contribution item collected by `schemaFacet`. */
export type SchemaContribution =
  | {
      readonly kind: 'node';
      readonly node: NodeSchema;
      readonly pluginKey?: string;
    }
  | { readonly kind: 'mark'; readonly key: string; readonly schema?: Rec }
  | {
      readonly kind: 'property';
      readonly key: string;
      readonly placement?: 'element' | 'text';
      readonly pluginKey?: string;
      readonly property: Rec;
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
export const schemaFacet =
  /*#__PURE__*/
  defineFacet<SchemaContribution>('platejs:schema');
/** Contributes a block element node schema definition to `schemaFacet` without inline boundary repair hooks. */
export function blockNodeSchema(
  node: NodeSchema,
  pluginKey?: string
): PluginNode {
  return provide(schemaFacet, {
    kind: 'node',
    node,
    ...(pluginKey !== undefined && { pluginKey }),
  });
}
/** Contributes an element node schema definition to `schemaFacet`. */
export function nodeSchema(node: NodeSchema, pluginKey?: string): PluginNode {
  const needsDsl = Boolean(
    node.properties ||
    node.content !== undefined ||
    node.contentMin !== undefined ||
    node.contentMax !== undefined ||
    node.contentPrefix ||
    node.excludedChildren ||
    node.defaultChild ||
    node.contentRoots ||
    node.slice?.plainText
  );
  return provide(schemaFacet, {
    ...(node.inline === true && {
      [INLINE_REPAIR_HOOKS]: {
        normalize: normalizeElementChildren,
        normalizeDoc: normalizeInlineDoc,
        repair: repairInlineBoundaries,
      },
    }),
    ...(needsDsl && { [SCHEMA_DSL_HOOK]: FULL_SCHEMA_DSL_HOOK }),
    [RENDER_SPEC_KEY]: RENDER_SPEC_RUNNER,
    kind: 'node',
    node,
    ...(pluginKey !== undefined && { pluginKey }),
  } as SchemaContribution);
}
const dslSchema = (v: Record<string, unknown>) =>
  provide(schemaFacet, {
    [SCHEMA_DSL_HOOK]: FULL_SCHEMA_DSL_HOOK,
    ...v,
  } as unknown as SchemaContribution);
/** Contributes a text mark schema definition to `schemaFacet`. */
export const markSchema = (key: string, schema?: Rec): PluginNode =>
  dslSchema({ key, kind: 'mark', ...(schema !== undefined && { schema }) });
/** Contributes a node or text property schema definition to `schemaFacet`. */
export const propertySchema = (
  key: string,
  property: Rec,
  placement: 'element' | 'text' = 'element',
  pluginKey?: string
): PluginNode =>
  dslSchema({
    key,
    kind: 'property',
    placement,
    ...(pluginKey !== undefined && { pluginKey }),
    property,
  });
/** Contributes declared record set names and prefixes to `schemaFacet`. */
export const recordSetSchema = (spec: {
  readonly names?: readonly string[];
  readonly pluginKey?: string;
  readonly prefixes?: readonly string[];
}): PluginNode => dslSchema({ kind: 'recordSet', ...spec });
/** Facet collecting deduplicated, priority-ordered session `CapabilitySlot`s. */
export const capabilityFacet =
  /*#__PURE__*/
  defineRunnerFacet<CapSlot, readonly CapSlot[]>(
    'platejs:capability',
    CAPABILITY_RUNTIME,
    (vals) => {
      const byId = new Map<symbol, CapSlot>();
      for (const s of vals) if (s && !byId.has(s.id)) byId.set(s.id, s);
      return Object.freeze(
        [...byId.values()].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
      );
    }
  );
/** Document correction rule executed at transaction commit time. */
export interface CorrectionEntry {
  readonly correct: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [T.Descendant, T.Path];
    readonly node: T.Descendant;
    readonly path: T.Path;
    readonly root?: string;
    readonly tx: Transaction;
  }) => void;
  readonly pluginKey?: string;
}
/** Facet collecting commit-time document correction hooks. */
export const correctionFacet =
  /*#__PURE__*/
  defineRunnerFacet<CorrectionEntry>('platejs:correction', runCorrections);
/** Commit invariant predicate checked during admission before commit publish. */
export interface InvariantEntry {
  readonly check: (
    ctx: T.CommitDraft & {
      readonly document: T.DocumentValue;
      readonly draft: T.CommitDraft;
      readonly editor: Editor;
    }
  ) => unknown;
  readonly pluginKey?: string;
}
/** Facet collecting commit admission invariants. */
export const invariantFacet =
  /*#__PURE__*/
  defineFacet<InvariantEntry>('platejs:invariant');
/** Lifecycle hooks for mounting/unmounting plugin runtime behavior on an editor. */
export interface PluginLifecycle {
  readonly afterPublish?: (ctx: CommitCtx) => void;
  readonly beforePublish?: (ctx: {
    readonly commit: T.CommitDraft;
    readonly draft: T.CommitDraft;
    readonly editor: Editor;
    readonly tx: Transaction | null;
  }) => unknown;
  readonly key?: string;
  readonly mount?: (ctx: {
    readonly editor: Editor;
    readonly getStore?: <S extends object = Record<string, unknown>>(
      p: string | { readonly key: string }
    ) => StateStore<S>;
  }) => (() => void) | void;
  readonly onCommit?: (ctx: CommitCtx) => void;
  readonly onNodeChange?: (ctx: CommitCtx) => void;
  readonly onTextChange?: (ctx: CommitCtx) => void;
}
/** Facet collecting editor lifecycle hooks (`mount`, `beforePublish`, `afterPublish`, commit listeners). */
export const lifecycleFacet =
  /*#__PURE__*/
  defineRunnerFacet<PluginLifecycle>('platejs:lifecycle', getPluginStore);
/** Facet collecting post-commit listener callbacks. */
export const commitListener =
  /*#__PURE__*/
  defineFacet<(ctx: CommitCtx) => void>('platejs:commitListener');
/** Facet registering a trailing-block pointer-below handler (provided by `TrailingBlockPlugin`). */
export const trailingBlockClickFacet =
  /*#__PURE__*/
  defineFacet<ClickFn, ClickFn | undefined>('platejs:trailingBlockClick', (v) =>
    v.at(-1)
  );
/** Facet collecting input rules sorted by descending priority. */
export const inputRuleFacet =
  /*#__PURE__*/
  defineRunnerFacet<PluginInputRule>(
    'platejs:inputRule',
    INPUT_RULE_RUNNER,
    (v) =>
      Object.freeze(
        v.slice().sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
      )
  );
const KEYMAP_COMPILER =
  /*#__PURE__*/
  Symbol('platejs.keymapCompiler');
export { type KeymapEntry, normalizeShortcutCombo } from './keymap-compile';
/** Facet collecting normalized, priority-ordered keyboard shortcut bindings. */
export const keymapFacet: Facet<KeymapEntry, KeymapMap> =
  /*#__PURE__*/
  defineFacet<KeymapEntry, KeymapMap>(
    'platejs:keymap',
    (vals) => {
      for (const v of vals) {
        const c = (
          v as unknown as Record<symbol, typeof compileKeymap | undefined>
        )[KEYMAP_COMPILER];
        if (c) return c(vals);
      }
      const out = new Map<string, CompiledShortcutEntry[]>();
      for (const { pluginKey, shortcuts } of vals) {
        if (!isObj(shortcuts)) continue;
        for (const [k, raw] of Object.entries(shortcuts)) {
          const isFn = isFunction(raw);
          const rawObj = isObj(raw) ? raw : null;
          const handler = isFn
            ? raw
            : rawObj && isFunction(rawObj.handler)
              ? rawObj.handler
              : null;
          if (!handler) continue;
          const ks = isFn
            ? [k]
            : Array.isArray(rawObj?.keys)
              ? rawObj.keys
              : rawObj?.keys
                ? [rawObj.keys]
                : [];
          for (const c of ks) {
            if (isString(c)) {
              getOrInit(out, c, () => []).push({
                handler,
                pluginKey,
                readOnly: Boolean(!isFn && rawObj?.readOnly),
              });
            }
          }
        }
      }
      return out;
    },
    (vals, compiled) => {
      if (vals.some((v) => KEYMAP_COMPILER in (v as object))) {
        (compiled as CompiledPlugins).getFacet(keymapFacet);
      }
    }
  );
/** Helper providing a shortcut map into `keymapFacet`. */
export const keymap = (
  pluginKey: string,
  shortcuts: Readonly<Record<string, PluginShortcutBinding>>,
  options?: { readonly precedence?: Precedence }
): PluginNode => {
  STORE_RESET_HOOK.get ??= [getPluginStore, getPluginViewStore];
  return provide(
    keymapFacet,
    { [KEYMAP_COMPILER]: compileKeymap, pluginKey, shortcuts } as KeymapEntry,
    options
  );
};
type RemoveEmpty = {
  readonly removeEmpty?:
    | boolean
    | ((ctx: {
        readonly editor: Editor;
        readonly node: T.ElementNode;
        readonly path: T.Path;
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
  readonly merge?: RemoveEmpty;
  readonly normalize?: RemoveEmpty;
  readonly pluginKey: string;
  readonly selection?: { readonly affinity?: string };
  readonly singleBlock?: boolean;
  readonly singleLine?: boolean;
  readonly type?: string;
}
/** Facet collecting declarative block/mark editing rules (`break`, `merge`, `normalize`, `affinity`). */
export const editingRuleFacet =
  /*#__PURE__*/
  defineFacet<EditingRuleEntry>('platejs:editingRule');
/** Facet recording per-plugin `editOnly` visibility policy in read-only views. */
export const editOnlyFacet =
  /*#__PURE__*/
  defineFacet<
    { readonly key: string; readonly policy: EoVal },
    RMap<string, EoVal>
  >('platejs:editOnly', (v) => new Map(v.map((x) => [x.key, x.policy])));
/** Contribution entry matching a named plugin extension point (such as `revealTarget` or `transferVeto`). */
export interface ContributionEntry {
  readonly id: string;
  readonly pluginKey?: string;
  readonly value: unknown;
}
/** Facet collecting typed extension-point contributions (`revealTarget`, `transferVeto`, `authoredVeto`, etc.). */
export const contributionFacet =
  /*#__PURE__*/
  defineFacet<ContributionEntry>('platejs:contribution');
/** Codec registration item for external interchange formats (`html`, `markdown`, `docx`, `plainText`). */
export interface FormatCodecContribution {
  readonly codec: CodecEntry;
  readonly format: string;
  readonly isMark?: boolean;
  readonly key: string;
}
const tagCodec = (o: object, isMark: boolean | undefined, key: string) =>
  Object.defineProperties(o, {
    __isMark: { enumerable: false, value: Boolean(isMark) },
    __key: { enumerable: false, value: key },
  });
/** Facet collecting per-format serialization and deserialization codecs. */
export const formatFacet =
  /*#__PURE__*/
  defineFacet<FormatCodecContribution, RMap<string, RMap<string, CodecEntry>>>(
    'platejs:format',
    (vals) => {
      const out = new Map<string, Map<string, CodecEntry>>();
      for (const { codec, format, isMark, key } of vals) {
        const e = tagCodec({ ...codec }, isMark, key);
        const byK = getOrInit(out, format, () => new Map());
        const p = byK.get(key);
        byK.set(
          key,
          format === 'markdown' && p !== undefined
            ? tagCodec(Array.isArray(p) ? [...p, e] : [p, e], isMark, key)
            : e
        );
      }
      return out;
    }
  );
const HTML_KEYS =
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
  const bad = (m: string): never => {
    throw new Error(`Plate HTML mapping "${key}" ${m}`);
  };
  for (const r of Array.isArray(codec) ? codec : [codec]) {
    if (!isObj(r)) bad('must return object');
    if (r.serialize || r.parse || r.deserialize || r.compilerCodec) continue;
    for (const f of Object.keys(r)) {
      if (!HTML_KEYS.test(f)) bad(`unknown field "${f}"`);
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
export const sliceExportFacet =
  /*#__PURE__*/
  defineFacet<ReadHookFn>('platejs:sliceExport');
/** Facet for plugins customizing `sliceImport` input. */
export const sliceImportFacet =
  /*#__PURE__*/
  defineFacet<ReadHookFn>('platejs:sliceImport');
/** Facet for plugins customizing `sliceLanding` placement. */
export const sliceLandingFacet =
  /*#__PURE__*/
  defineFacet<ReadHookFn>('platejs:sliceLanding');
/** Facet for plugins customizing `nodes.isSelectable` checks. */
export const nodeSelectableFacet =
  /*#__PURE__*/
  defineFacet<ReadHookFn<{ readonly element: T.ElementNode }, boolean>>(
    'platejs:nodeSelectable'
  );
/** Runs a chain of `ReadHookFn` facet values around `baseFn`. */
export function runReadHooks<In, Out>(
  hooks: ReadonlyArray<ReadHookFn<In, Out>>,
  editor: Editor,
  input: In,
  baseFn: (resolved: In) => Out
): Out {
  if (!hooks.length) return baseFn(input);
  const run = (i: number, cur: In): Out =>
    i >= hooks.length
      ? baseFn(cur)
      : hooks[i]({
          editor,
          input: cur,
          next: (...a: [In?]) => run(i + 1, a.length ? (a[0] as In) : cur),
        });
  return run(0, input);
}
type RebaseFn = (
  d: TxDraft,
  t: T.ElementNode,
  p: T.Path,
  n: readonly T.Descendant[],
  empty: boolean,
  r?: string
) => readonly T.Descendant[];
type GridRepFn = (
  tx: Transaction,
  d: TxDraft,
  sel: any,
  n: readonly T.Descendant[],
  r: string | undefined,
  coalesce: (l: readonly T.Descendant[]) => T.Descendant[]
) => boolean;
/** Facet for feature-owned slice node rebasing on paste/replace (e.g. list depth & listId rebasing). */
export const sliceRebaseFacet =
  /*#__PURE__*/
  defineFacet<RebaseFn>('platejs:sliceRebase');
/** Facet for feature-owned grid selection slice replacement (e.g. table cell clearing). */
export const gridReplaceFacet =
  /*#__PURE__*/
  defineFacet<GridRepFn>('platejs:gridReplace');
/** Facet mapping element node types to pure DOM spec renderers (`renderer: null` clears inherited spec). */
export const domElementSpecFacet =
  /*#__PURE__*/
  defineRunnerFacet<
    { readonly renderer: ElSpec | null; readonly type: string },
    RMap<string, ElSpec>
  >('platejs:domElementSpec', RENDER_SPEC_RUNNER, combineDomElementSpecs);
const DOM_LEAF_SPEC_RUNNER =
  /*#__PURE__*/
  Object.freeze({
    collectCustomLeafSpecs,
    renderSpec: RENDER_SPEC_RUNNER,
  });
/** Facet collecting leaf mark DOM spec renderers. */
export const domLeafSpecFacet =
  /*#__PURE__*/
  defineRunnerFacet<NonNullable<PluginDOMConfig['leaf']>>(
    'platejs:domLeafSpec',
    DOM_LEAF_SPEC_RUNNER,
    combineDomLeafSpecs
  );
/** Static HTML renderer entry collected by `renderStaticFacet`. */
export interface RenderStaticEntry {
  readonly options: Rec;
  readonly render: (
    n: T.ElementNode | T.TextNode,
    html: string,
    opts: any
  ) => string;
  readonly type: string;
}
/** Facet mapping element/mark types to static HTML renderers. */
export const renderStaticFacet =
  /*#__PURE__*/
  defineFacet<RenderStaticEntry, RMap<string, RenderStaticEntry>>(
    'platejs:renderStatic',
    (vals, compiled) => {
      const map = new Map<string, RenderStaticEntry>();
      for (const x of vals) map.set(x.type, x);
      if (compiled) {
        for (const key of compiled.pluginOrder) {
          const opts = compiled.pluginOptions.get(key);
          if (opts && isFunction(opts.renderStatic)) {
            const type = isString(opts.type) ? opts.type : key;
            map.set(type, {
              options: opts,
              render: opts.renderStatic as RenderStaticEntry['render'],
              type,
            });
          }
        }
      }
      return map;
    }
  );
/** Decoration provider entry collected by `decorationFacet`. */
export interface DecorationFacetEntry {
  readonly decorate: unknown;
  readonly pluginKey: string;
}
/** Facet collecting runtime/static decoration providers. */
export const decorationFacet =
  /*#__PURE__*/
  defineFacet<DecorationFacetEntry>('platejs:decoration', (vals) => {
    const out: DecorationFacetEntry[] = [];
    for (const v of vals) {
      if (v.pluginKey) {
        const i = out.findIndex((e) => e.pluginKey === v.pluginKey);
        if (i !== -1) {
          const p = out[i];
          out[i] =
            isObj(p.decorate) && isObj(v.decorate)
              ? { ...v, decorate: { ...p.decorate, ...v.decorate } }
              : v;
          continue;
        }
      } else if (out.some((e) => e.decorate === v.decorate)) continue;
      out.push(v);
    }
    return out;
  });
/** Node-prop injection entry collected by `injectFacet`. */
export interface InjectFacetEntry {
  readonly inject: Rec;
  readonly options?: Rec;
  readonly pluginKey: string;
  readonly targetPlugins?: readonly string[];
}
/** Facet collecting element/leaf prop injection rules. */
export const injectFacet =
  /*#__PURE__*/
  defineRunnerFacet<InjectFacetEntry>('platejs:inject', INJECT_RUNNER);
/** Named UI slot entry collected by `slotFacet`. */
export interface SlotFacetEntry {
  readonly component: unknown;
  readonly name: string;
  readonly pluginKey: string;
}
/** Facet collecting named UI slots grouped by slot name. */
export const slotFacet =
  /*#__PURE__*/
  defineRunnerFacet<SlotFacetEntry, RMap<string, readonly SlotItem[]>>(
    'platejs:slot',
    applyWrapNodeChildren,
    (vals) => {
      const map = new Map<string, SlotItem[]>();
      for (const { component, name, pluginKey } of vals) {
        if (component == null) continue;
        const list = getOrInit(map, name, () => []);
        const i = list.findIndex((e) => e.pluginKey === pluginKey);
        list[i === -1 ? list.length : i] = { component, pluginKey };
      }
      return map;
    }
  );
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
export const componentFacet =
  /*#__PURE__*/
  defineRunnerFacet<ComponentFacetEntry, RMap<string, unknown>>(
    'platejs:component',
    RENDER_SPEC_RUNNER,
    (vals, compiled) => {
      const map = new Map<string, unknown>();
      const all: ComponentFacetEntry[] = [...vals];
      if (compiled) {
        for (const key of compiled.pluginOrder) {
          const opts = compiled.pluginOptions.get(key);
          if (opts?.component != null) {
            all.push({
              component: opts.component,
              pluginKey: key,
              type: isString(opts.type) ? opts.type : key,
            });
          }
        }
      }
      if (!all.length) return map;
      const aliases = new Map<string, string>();
      for (const s of (compiled?.facetValues.get(schemaFacet) ??
        []) as ReadonlyArray<Record<string, any>>) {
        const nt = s.kind === 'node' ? s.node?.type : undefined;
        if (isString(s.pluginKey) && isString(nt) && s.pluginKey !== nt) {
          aliases.set(s.pluginKey, nt);
        }
      }
      for (const v of all) {
        const t =
          v.type === v.pluginKey
            ? (aliases.get(v.pluginKey) ?? v.type)
            : v.type;
        map
          .set(t, v.component)
          .set(v.pluginKey, v.component)
          .set(v.type, v.component);
      }
      for (const [k, t] of (compiled && getPluginAliases(compiled)) ?? []) {
        if (!map.has(t) && map.has(k)) map.set(t, map.get(k));
      }
      return map;
    }
  );
/** DOM event handler entry collected by `domEventFacet`. */
export interface DomEventFacetEntry {
  readonly on: Rec;
  readonly pluginKey: string;
}
/** Facet collecting DOM-level event handlers (`keyDown`, `cut`, `pointerSelectionEnd`, `onClick`). */
export const domEventFacet =
  /*#__PURE__*/
  defineFacet<DomEventFacetEntry>('platejs:domEvent');
/** Reactive client store declaration collected by `pluginStoreFacet`. */
export interface PluginStoreSpec {
  readonly initialState?: Rec | ((options?: any) => Rec);
  readonly initialViewState?: Rec | ((options?: any) => Rec);
  readonly key: string;
}
const mergeInit = (
  a: PluginStoreSpec['initialState'],
  b: PluginStoreSpec['initialState']
) =>
  a && b
    ? (o?: any) => ({
        ...(isFunction(a) ? a(o) : a),
        ...(isFunction(b) ? b(o) : b),
      })
    : (b ?? a);
/** Facet registering reactive per-editor and per-view client stores. */
export const pluginStoreFacet =
  /*#__PURE__*/
  defineFacet<PluginStoreSpec, RMap<string, PluginStoreSpec>>(
    'platejs:pluginStore',
    (vals, compiled) => {
      const map = new Map<string, PluginStoreSpec>();
      const add = (v: PluginStoreSpec) => {
        const p = map.get(v.key);
        map.set(
          v.key,
          p
            ? {
                initialState: mergeInit(p.initialState, v.initialState),
                initialViewState: mergeInit(
                  p.initialViewState,
                  v.initialViewState
                ),
                key: v.key,
              }
            : v
        );
      };
      if (compiled) {
        for (const key of compiled.pluginOrder) {
          const opts = compiled.pluginOptions.get(key);
          if (
            opts &&
            (opts.initialState !== undefined ||
              opts.initialViewState !== undefined)
          ) {
            add({
              ...(opts.initialState !== undefined && {
                initialState:
                  opts.initialState as PluginStoreSpec['initialState'],
              }),
              ...(opts.initialViewState !== undefined && {
                initialViewState:
                  opts.initialViewState as PluginStoreSpec['initialViewState'],
              }),
              key,
            });
          }
        }
      }
      for (const v of vals) add(v);
      return map;
    }
  );
const txOnlySet =
  /*#__PURE__*/
  new WeakSet<object>();
/** Restricts a helper command to explicit editor transactions. */
export function txOnly<F extends (...args: never[]) => unknown>(fn: F): F {
  txOnlySet.add(fn);
  return fn;
}
/** Checks whether a function requires an explicit transaction via `txOnly`. */
export const isTransactionOnly = (fn: unknown): boolean =>
  isFunction(fn) && txOnlySet.has(fn);
