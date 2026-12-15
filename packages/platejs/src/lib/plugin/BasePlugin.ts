import type {
  DataTransferDecodeContext,
  DataTransferEncodeContext,
  HotkeySpec,
} from '../../dom/plite-dom.internal';
import type {
  ContentSlice,
  DOMElementSpec,
  DOMLeafSpec,
  DefinitionOf as RuntimeDefinitionOf,
  Element,
  EditorCommitContext,
  RuntimePlugin,
  EditorSchemaPluginProvider,
  RuntimePluginDefinitionInput,
  RuntimePluginReference,
  EditorReadMethodRecord,
  EditorReadMethodTree,
  EditorNodeChangeContext,
  EditorTextChangeContext,
  EditorTransactionChangeContext,
  EditorUpdateContext,
  NodeEntry,
  NodeMatch,
  NodeTypeSelector,
  Path,
  Decoration,
  DecorationAttributes,
  DecorationRefresh,
  MarkDecoration,
  SchemaElementProperty,
  TxMethodDeclarations,
  Value,
  EditorSchemaSourceProvider,
  RuntimePluginTypeProviderOf,
  RuntimePluginWitnessFor,
} from '../../facade';
import type { Editor, InternalBaseEditorWithPlugins } from '../editor';
import type {
  InternalSchemaPluginsForPlugin,
  PluginCorrectionGroups,
  PluginReadCapability,
  PluginReadState,
  PluginDirectUpdate,
  PluginTransaction,
} from '../editor/pluginRuntimeTypes';
import type { InputRulesConfig } from '../plugins/input-rules/types';
import type {
  RenderElementProps,
  StaticRenderLeafProps,
  RenderTextProps,
} from '../types';
import type { Nullable } from '../types/Nullable';
import type { UnknownObject } from '../types/UnknownObject';
import type {
  BasePluginDependencyDescriptors,
  BasePluginInstalledCapabilityWitness,
  LowerBasePlugin,
} from './basePluginCompiler.internal';
import type { DocxNodeMappingInput } from './DocxNodeMapping';
import type { HandlerReturnType } from './HandlerReturnType';
import type {
  HtmlContributionProperties,
  HtmlElementPropertyCreateRule,
  HtmlForeignRule,
  HtmlSelfNonCreatingRule,
  HtmlSelfRule,
  PluginHtmlMappingInput,
} from './htmlNodeMapping.internal';
import type { MarkdownNodeMappingInput } from './MarkdownNodeMapping';
import type { PlainTextNodeMappingInput } from './PlainTextNodeMapping';
import type { pluginFormatMapDeclaration } from './pluginAuthoringContext';
import type {
  AnyBasePluginDefinition,
  BaseInjectProps,
  PluginBase,
  PluginBaseContext,
  PluginPortalContext,
  BaseTransformOptions,
  GetInjectNodePropsOptions,
  GetInjectNodePropsReturnType,
  InferApi,
  InferConflicts,
  InferDependencies,
  InferPluginStoreState,
  InferPluginViewState,
  InferRead,
  InferSelectors,
  InferUpdate,
  NodeComponent,
  BasePluginDefinition,
  BreakRules,
  DeleteRules,
  MergeRules,
  NormalizePluginState,
  NormalizePluginSelectors,
  NormalizeRules,
  PluginReference,
  PluginDefinitionWitness,
  PluginAuthorSchemaView,
  PluginSchema,
  PluginSelectorMethods,
  PluginSelectors,
  PluginViewStore,
  SelectionRules,
  WithAnyName,
} from './PluginDefinition';
import type { InternalPluginDefinitionOf } from './pluginDefinitionLookup.internal';
import type {
  MergePluginDefinitions,
  PluginCompatibilityArguments,
  PluginContributionCompatibility,
} from './pluginDefinitionMerge.internal';
import type { PluginFormatContext } from './PluginFormatContext';
import type { RequiredPluginState } from './pluginInitialState.internal';
import type { ElementWith, TextWith } from './pluginNodeTypes';
import type {
  InferPluginNodeTypeProvider,
  InferPluginSchema,
  InferPluginSchemaContribution,
} from './pluginSchemaModel.internal';

type AnyInjectNodeProps = BaseInjectProps & {
  query?: unknown;
  transformNodeValue?: unknown;
  transformProps?: unknown;
};

type ResolvePluginSchemaForRead<C extends AnyBasePluginDefinition> =
  C extends Readonly<{ schema: infer TSchema }>
    ? TSchema extends (...args: never[]) => infer TDeclaration
      ? TDeclaration
      : TSchema
    : undefined;

type PluginReadMethodTree<C extends AnyBasePluginDefinition> =
  ResolvePluginSchemaForRead<C> extends Readonly<{ mark: unknown }>
    ? EditorReadMethodRecord
    : EditorReadMethodTree;

type InferPluginRead<C extends AnyBasePluginDefinition> =
  ResolvePluginSchemaForRead<C> extends Readonly<{ mark: unknown }>
    ? Extract<InferRead<C>, EditorReadMethodRecord>
    : InferRead<C>;
type ErasedPluginInject = {
  isBlock?: boolean | null;
  isElement?: boolean | null;
  isLeaf?: boolean | null;
  nodeProps?: AnyInjectNodeProps | null;
};
/** @internal */
export type ErasedPluginCallable<TResult = unknown> = (
  ...args: never[]
) => TResult;
type ErasedDecorate = Readonly<{
  attributes?:
    | DecorationAttributes
    | ErasedPluginCallable<DecorationAttributes>
    | null;
  observe?: ErasedPluginCallable<() => void>;
  read: ErasedPluginCallable<ReadonlyArray<Decoration<unknown>>>;
  static?: boolean;
}>;
type ErasedPluginOn = Record<
  string,
  ErasedPluginCallable<HandlerReturnType> | null | undefined
>;
type ErasedPluginRender = {
  attributes?: unknown;
  contentAttributes?: DecorationAttributes | null;
  domSpec?: ((context: any) => DOMElementSpec | DOMLeafSpec | null) | null;
  mark?: Readonly<{
    leafAttributes?: unknown;
    leafComponent?: NodeComponent | null;
    placement?: 'leaf' | 'text' | null;
    textAttributes?: unknown;
  }> | null;
  readsDocument?: boolean | null;
  useViewElementAttributes?: unknown;
};
type ErasedPluginSlots = {
  afterContainer?: NodeComponent | null;
  afterEditable?: NodeComponent | null;
  afterNodeChildren?: ErasedPluginCallable | null;
  beforeContainer?: NodeComponent | null;
  beforeEditable?: NodeComponent | null;
  caret?: NodeComponent | null;
  wrapContent?: NodeComponent<{ children: any }> | null;
  wrapNode?:
    | ErasedPluginCallable
    | Readonly<{
        component: NodeComponent;
        match?: ErasedPluginCallable<boolean>;
      }>
    | null;
  wrapNodeChildren?: ErasedPluginCallable | null;
  wrapRoot?: NodeComponent | null;
};
type ErasedPluginRules = {
  break?: BreakRules<any>;
  delete?: DeleteRules<any>;
  merge?: MergeRules<any>;
  normalize?: NormalizeRules<any>;
  selection?: SelectionRules;
};
/** @internal */
export type ErasedPluginConfigurationLayer =
  | Readonly<{
      kind: 'context';
      value: ErasedPluginCallable<object>;
    }>
  | Readonly<{
      kind: 'object';
      value: object;
    }>;

/** Type-erased boundary for heterogeneous plugin collections. */
type AnyPluginDependencyDescriptor = Readonly<{
  enabled?: boolean;
  name: string;
}>;

export type AnyBasePlugin = {
  activate?: ErasedPluginCallable;
  api?: object | ErasedPluginCallable<object>;
  dataTransferFormats?: object | ErasedPluginCallable<object> | null;
  formats?: object | ErasedPluginCallable<object>;
  commands?: ErasedPluginCallable;
  component?: NodeComponent | null;
  configure: ErasedPluginCallable;
  conflicts: readonly AnyPluginDependencyDescriptor[];
  contributions?: readonly unknown[];
  corrections?: readonly unknown[];
  decorate?: ErasedDecorate | null;
  dependencies: readonly AnyPluginDependencyDescriptor[];
  editOnly?: boolean | object;
  effectTypes?: readonly unknown[];
  enabled?: boolean;
  extend: ErasedPluginCallable;
  inject: ErasedPluginInject;
  inputRules: InputRulesConfig;
  initialState: object;
  initialViewState?: () => object;
  name: string;
  on: ErasedPluginOn;
  override: Record<string, ErasedBasePluginOverride>;
  read?: ErasedPluginCallable<EditorReadMethodTree>;
  readMiddleware?: ErasedPluginCallable;
  render: ErasedPluginRender;
  rules: ErasedPluginRules;
  readonly schema: unknown;
  selectors: object;
  shortcuts: Record<string, EditorShortcut | null | undefined>;
  slots: ErasedPluginSlots;
  stateFields?: NonNullable<
    RuntimePluginDefinitionInput<Editor>['stateFields']
  >;
  targetPlugins: ReadonlyArray<PluginReference | string>;
  update?: ErasedPluginCallable<object>;
  validate?: ErasedPluginCallable;
} & PluginReference;
export type AnyPluginBase = Omit<AnyBasePlugin, 'configure' | 'extend'> &
  PluginReference;

/** Type-erased consumer portal for name-only and heterogeneous lookups. */
export type AnyBasePluginPortal = Omit<
  AnyPluginBase,
  'api' | 'read' | 'schema' | 'update'
> & {
  readonly api: object;
  readonly installed: boolean;
  readonly read: EditorReadMethodTree;
  readonly schema?: Readonly<{ key: string }> | Readonly<{ type: string }>;
  readonly store: object;
  readonly update: object;
};

/** Type-erased authoring context used while compiling plugin callbacks. */
export type AnyBasePluginContext = Omit<AnyBasePluginPortal, 'schema'> & {
  readonly defineFormats: object;
  readonly editor: object;
  readonly plugin: AnyPluginBase;
  readonly schema: PluginAuthorSchemaView;
};

export type Decorate<C extends AnyBasePluginDefinition = BasePluginDefinition> =
  Readonly<{
    /** Pure presentation applied to mark decorations after read. Observation remains owned by observe. */
    attributes?:
      | DecorationAttributes
      | ((
          ctx: BasePluginContext<C> & {
            decoration: MarkDecoration;
            entry: NodeEntry;
          }
        ) => DecorationAttributes)
      | null;
    observe?: (
      ctx: BasePluginContext<C> & {
        refresh: (input: DecorationRefresh) => void;
      }
    ) => () => void;
    read: (
      ctx: BasePluginContext<C> & { entry: NodeEntry }
    ) => readonly Decoration[];
    /**
     * Whether static and export renders run this decoration source.
     * Defaults to `true`. Set `false` for transient editing highlights.
     */
    static?: boolean;
  }>;

type DecorateInput<C extends AnyBasePluginDefinition> = Omit<
  Decorate<C>,
  'read'
> &
  (C extends { decorate: true }
    ? Partial<Pick<Decorate<C>, 'read'>>
    : Pick<Decorate<C>, 'read'>);

// -----------------------------------------------------------------------------

type ResolvedPlugin<C extends AnyBasePluginDefinition = BasePluginDefinition> =
  BasePluginDescriptor<C>;

export type InjectNodeProps<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = BaseInjectProps & {
  query?: (
    options: BasePluginContext<C> & {
      nodeKey?: string;
      nodeProps: GetInjectNodePropsOptions;
      styleKey?: string;
    }
  ) => boolean;
  transformNodeValue?: (options: TransformOptions<C>) => unknown;
  /** Pure render transform. React hooks are not supported. */
  transformProps?: (
    options: TransformOptions<C> & { props: GetInjectNodePropsReturnType }
  ) => UnknownObject | undefined;
};

type BaseRenderNodeProps<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Omit<
  0 extends 1 & C ? AnyBasePluginContext : BasePluginContext<C>,
  'slots'
> & {
  attributes?: UnknownObject;
  className?: string;
  nodeProps?: UnknownObject;
  style?: object;
};

type LeafStaticProps<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> =
  | ((
      props: BaseRenderNodeProps<C> & StaticRenderLeafProps
    ) => UnknownObject | undefined)
  | UnknownObject;

type PluginDOMSpec<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
  TEditor = Editor,
> =
  ResolvePluginSchemaForRead<C> extends Readonly<{ mark: unknown }>
    ? {
        bivarianceHack(
          context: Readonly<{ leaf: TextWith<C> }>
        ): DOMLeafSpec | null;
      }['bivarianceHack']
    : ResolvePluginSchemaForRead<C> extends Readonly<{ element: unknown }>
      ? {
          bivarianceHack(
            context: Readonly<{
              editor: TEditor;
              element: ElementWith<C>;
              isInline: boolean;
              isVoid: boolean;
            }>
          ): DOMElementSpec | null;
        }['bivarianceHack']
      : {
          bivarianceHack(
            context: Readonly<{
              editor: TEditor;
              element: ElementWith<C>;
              isInline: boolean;
              isVoid: boolean;
              leaf: TextWith<C>;
            }>
          ): DOMElementSpec | DOMLeafSpec | null;
        }['bivarianceHack'];

type NodeStaticProps<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> =
  | ((
      props: BaseRenderNodeProps<C> & RenderElementProps & StaticRenderLeafProps
    ) => UnknownObject | undefined)
  | UnknownObject;

export type {
  HtmlAttributes,
  HtmlContentToken,
  HtmlElementPatch,
  HtmlMatcher,
  HtmlMatchValue,
  HtmlNodeSpec,
  HtmlPrepareDiagnosticInput,
  HtmlWrapperSpec,
} from './HtmlNodeMapping';
export type {
  HtmlMappingDiagnosticInput,
  PluginFormatContext,
  PluginFormatModelView,
  PluginFormatRegistry,
  PluginFormatSchemaView,
} from './PluginFormatContext';

type ResolvedFormatSchema<TSchema> = TSchema extends (
  ...args: never[]
) => infer TDeclaration
  ? TDeclaration
  : TSchema;

type ForeignElementPropertyMap<
  TProperties extends Readonly<Record<string, unknown>>,
> = Readonly<{
  [
    TKey in keyof TProperties as Exclude<
      TProperties[TKey],
      undefined
    > extends Readonly<{ placement: 'element' }>
      ? TKey
      : never
  ]: TProperties[TKey];
}>;

type ForeignElementPropertiesOf<TSchema> =
  TSchema extends Readonly<{
    properties: infer TProperties extends Readonly<Record<string, unknown>>;
  }>
    ? keyof ForeignElementPropertyMap<TProperties> extends never
      ? Readonly<Record<never, never>>
      : Readonly<{ properties: ForeignElementPropertyMap<TProperties> }>
    : Readonly<Record<never, never>>;

type ForeignFormatDefinition<
  C extends AnyBasePluginDefinition,
  TTarget extends AnyBasePlugin & PluginReference,
  TTargetDefinition extends AnyBasePluginDefinition =
    InternalPluginDefinitionOf<TTarget>,
> = Omit<C, 'name' | 'schema'> &
  Readonly<{
    formatOwnerName: C['name'];
    name: TTargetDefinition['name'];
  }> &
  ('schema' extends keyof TTargetDefinition
    ? 'schema' extends keyof C
      ? ResolvedFormatSchema<TTargetDefinition['schema']> extends Readonly<{
          mark: unknown;
        }>
        ? Pick<TTargetDefinition, 'schema'>
        : Readonly<{
            schema: ForeignElementPropertiesOf<
              ResolvedFormatSchema<C['schema']>
            > &
              ResolvedFormatSchema<TTargetDefinition['schema']>;
          }>
      : Pick<TTargetDefinition, 'schema'>
    : Readonly<Record<never, never>>);

/** Static context for declaring schema-owned format mappings. */
export type PluginFormatAuthoringContext<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Readonly<{
  defineFormats: DefinePluginFormats<C>;
  schema: PluginAuthorSchemaView<C>;
}>;

export type PluginDataTransferDecodeContext<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = DataTransferDecodeContext & PluginFormatContext<C>;

export type PluginDataTransferEncodeContext<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = DataTransferEncodeContext & PluginFormatContext<C>;

export type PluginDataTransferFormatDeclaration<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Readonly<{
  accept?: (context: PluginDataTransferDecodeContext<C>) => boolean;
  decode?: (context: PluginDataTransferDecodeContext<C>) => ContentSlice | null;
  encode?: (context: PluginDataTransferEncodeContext<C>) => string | null;
  key?: never;
  mimeType: string;
  owner?: never;
  priority?: number;
  scope?: 'document';
  target?: never;
}>;

interface PluginProductNodeMappingRegistry<C extends AnyBasePluginDefinition> {
  docx: DocxNodeMappingInput<C>;
  plainText: PlainTextNodeMappingInput<C>;
  markdown: MarkdownNodeMappingInput<C>;
}

type PluginProductNodeMappingMap<C extends AnyBasePluginDefinition> = Readonly<
  Partial<PluginProductNodeMappingRegistry<C>>
>;

type PluginProductNodeMappingOnlyMap<C extends AnyBasePluginDefinition> = {
  [TFormat in keyof PluginProductNodeMappingRegistry<C>]: Readonly<
    Pick<PluginProductNodeMappingRegistry<C>, TFormat> &
      Partial<Omit<PluginProductNodeMappingRegistry<C>, TFormat>> & {
        html?: never;
      }
  >;
}[keyof PluginProductNodeMappingRegistry<C>];

type PluginSelfHtmlMapping<C extends AnyBasePluginDefinition> =
  HtmlSelfRule<C> & {
    target?: never;
  };

type PluginSelfHtmlMappingMap<C extends AnyBasePluginDefinition> = Readonly<{
  html:
    | PluginHtmlMappingInput<C, PluginSelfHtmlMapping<C>>
    | readonly [
        PluginHtmlMappingInput<C, PluginSelfHtmlMapping<C>>,
        ...Array<PluginHtmlMappingInput<C, PluginSelfHtmlMapping<C>>>,
      ];
}>;

type PluginSelfHtmlElementPropertyMappingMap<
  C extends AnyBasePluginDefinition,
  TRule,
> =
  C extends Readonly<{
    targetPlugins: ReadonlyArray<PluginReference | string>;
  }>
    ? [HtmlContributionProperties<C>] extends [never]
      ? never
      : [
            Exclude<HtmlContributionProperties<C>, SchemaElementProperty>,
          ] extends [never]
        ? Readonly<{
            docx?: DocxNodeMappingInput<C>;
            html:
              | PluginHtmlMappingInput<C, TRule>
              | readonly [
                  PluginHtmlMappingInput<C, TRule>,
                  ...Array<PluginHtmlMappingInput<C, TRule>>,
                ];
            markdown?: never;
            plainText?: PlainTextNodeMappingInput<C>;
          }>
        : never
    : never;

type PluginSelfHtmlMappingMapForRule<
  C extends AnyBasePluginDefinition,
  TRule,
> = Readonly<{
  docx?: DocxNodeMappingInput<C>;
  html:
    | PluginHtmlMappingInput<C, TRule>
    | readonly [
        PluginHtmlMappingInput<C, TRule>,
        ...Array<PluginHtmlMappingInput<C, TRule>>,
      ];
  markdown?: never;
  plainText?: PlainTextNodeMappingInput<C>;
}>;

type PluginTargetedHtmlCreateMappingMap<C extends AnyBasePluginDefinition> =
  C extends Readonly<{ targetPlugins: ReadonlyArray<PluginReference | string> }>
    ? PluginSelfHtmlMappingMapForRule<C, HtmlElementPropertyCreateRule<C>>
    : never;

type PluginTargetedHtmlMixedMappingMap<C extends AnyBasePluginDefinition> =
  C extends Readonly<{ targetPlugins: ReadonlyArray<PluginReference | string> }>
    ? Readonly<{
        docx?: DocxNodeMappingInput<C>;
        html: readonly [
          PluginHtmlMappingInput<C, HtmlElementPropertyCreateRule<C>>,
          PluginHtmlMappingInput<C, HtmlSelfNonCreatingRule<C>>,
          ...Array<PluginHtmlMappingInput<C, HtmlSelfNonCreatingRule<C>>>,
        ];
        markdown?: never;
        plainText?: PlainTextNodeMappingInput<C>;
      }>
    : never;

type PluginSelfHtmlProductNodeMappingMap<C extends AnyBasePluginDefinition> =
  PluginSelfHtmlMappingMap<C> &
    Readonly<{
      docx?: DocxNodeMappingInput<C>;
      plainText?: PlainTextNodeMappingInput<C>;
      markdown: MarkdownNodeMappingInput<C>;
    }>;

type PluginForeignHtmlMappingInput<
  C extends AnyBasePluginDefinition,
  TTarget extends AnyBasePlugin & PluginReference,
> = Readonly<{
  html:
    | PluginHtmlMappingInput<
        ForeignFormatDefinition<C, NoInfer<TTarget>>,
        HtmlForeignRule<ForeignFormatDefinition<C, NoInfer<TTarget>>>
      >
    | readonly [
        PluginHtmlMappingInput<
          ForeignFormatDefinition<C, NoInfer<TTarget>>,
          HtmlForeignRule<ForeignFormatDefinition<C, NoInfer<TTarget>>>
        >,
        ...Array<
          PluginHtmlMappingInput<
            ForeignFormatDefinition<C, NoInfer<TTarget>>,
            HtmlForeignRule<ForeignFormatDefinition<C, NoInfer<TTarget>>>
          >
        >,
      ];
}>;

/** Schema-checked format map produced by `defineFormats`. */
export type PluginFormatMapDeclaration = Readonly<Record<string, unknown>> & {
  readonly [pluginFormatMapDeclaration]: true;
};

/** One format map or a non-empty tuple of format maps produced by `defineFormats`. */
export type PluginFormatMapInput =
  | PluginFormatMapDeclaration
  | readonly [PluginFormatMapDeclaration, ...PluginFormatMapDeclaration[]];

/** Context-bound format definition with exact owner and foreign-target typing. */
export type DefinePluginFormats<C extends AnyBasePluginDefinition> = {
  // Separate overloads preserve exact self-mapping inference.
  bivarianceHack(
    formats: PluginSelfHtmlProductNodeMappingMap<C>
  ): PluginFormatMapDeclaration;
  bivarianceHack(
    formats: PluginTargetedHtmlCreateMappingMap<C>
  ): PluginFormatMapDeclaration;
  bivarianceHack(
    formats: PluginTargetedHtmlMixedMappingMap<C>
  ): PluginFormatMapDeclaration;
  bivarianceHack(
    formats: PluginSelfHtmlMappingMapForRule<C, HtmlSelfNonCreatingRule<C>>
  ): PluginFormatMapDeclaration;
  bivarianceHack(
    formats: PluginSelfHtmlElementPropertyMappingMap<
      C,
      HtmlElementPropertyCreateRule<C>
    >
  ): PluginFormatMapDeclaration;
  bivarianceHack(
    formats: PluginProductNodeMappingOnlyMap<C>
  ): PluginFormatMapDeclaration;
  bivarianceHack<const TTarget extends AnyBasePlugin & PluginReference>(
    target: TTarget,
    formats: TTarget['name'] extends C['name']
      ? never
      :
          | (PluginForeignHtmlMappingInput<C, TTarget> &
              PluginProductNodeMappingMap<
                ForeignFormatDefinition<C, NoInfer<TTarget>>
              >)
          | PluginProductNodeMappingOnlyMap<
              ForeignFormatDefinition<C, NoInfer<TTarget>>
            >
  ): PluginFormatMapDeclaration;
}['bivarianceHack'];

export type PartialBasePlugin<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Omit<
  Partial<PluginBase<C>>,
  'decorate' | 'initialState' | 'render' | 'slots'
> & {
  decorate?: DecorateInput<C> | null;
  initialState?: Partial<InferPluginStoreState<C>>;
  render?: Partial<NonNullable<BasePluginAuthorFields<C>['render']>>;
  slots?: Partial<NonNullable<BasePluginAuthorFields<C>['slots']>>;
};

/**
 * Type-erased weak override carried by plugin descriptors.
 *
 * Keep this boundary independent from `BasePlugin`: descriptors contain weak
 * overrides, so deriving their stored value from `BasePlugin` would make the
 * public generic below recursively expand itself.
 */
type ErasedBasePluginOverride = Partial<{
  component: NodeComponent;
  decorate: unknown;
  editOnly: unknown;
  enabled: boolean;
  inject: object;
  inputRules: unknown;
  initialState: object;
  on: object;
  render: object;
  rules: object;
  selectors: object;
  shortcuts: object;
  slots: object;
  targetPlugins: ReadonlyArray<PluginReference | string>;
}>;

/**
 * Configuration-only patch for an already-installed foreign plugin.
 *
 * The target name cannot provide target-specific inference. Pass the target
 * config type explicitly when exact initial-state checking is required.
 */
export type BasePluginOverride<
  C extends AnyBasePluginDefinition = AnyBasePluginDefinition,
> = Omit<
  PartialBasePlugin<C>,
  'configure' | 'dependencies' | 'extend' | 'name' | 'override' | 'schema'
>;

type RenderStaticNodeWrapperSource = AnyBasePluginDefinition | AnyBasePlugin;

type RenderStaticNodeWrapperDefinition<
  TSource extends RenderStaticNodeWrapperSource,
> = 0 extends 1 & TSource
  ? any
  : TSource extends AnyBasePluginDefinition
    ? TSource
    : Extract<InternalPluginDefinitionOf<TSource>, AnyBasePluginDefinition>;

/** Wrapper factory for wrapping rendered elements during static HTML output. */
export type RenderStaticNodeWrapper<
  TSource extends RenderStaticNodeWrapperSource = any,
> = {
  bivarianceHack(
    props: RenderStaticNodeWrapperProps<TSource>
  ): RenderStaticNodeWrapperFunction<TSource>;
}['bivarianceHack'];

/** Wrapper component returned by a static node wrapper, or nullish to skip wrapping. */
export type RenderStaticNodeWrapperFunction<
  TSource extends RenderStaticNodeWrapperSource = any,
> =
  | {
      bivarianceHack(hocProps: RenderStaticNodeWrapperProps<TSource>): any;
    }['bivarianceHack']
  | null
  | undefined;

/** Props passed to a static node wrapper and its returned component. */
export type RenderStaticNodeWrapperProps<
  TSource extends RenderStaticNodeWrapperSource = any,
> =
  RenderStaticNodeWrapperDefinition<TSource> extends infer C extends
    AnyBasePluginDefinition
    ? BaseRenderNodeProps<C> &
        RenderElementProps<
          0 extends 1 & TSource ? Element : ElementWith<WithAnyName<C>>
        > & {
          path: Path;
        }
    : never;

/** Cache the full invariant editor shape across author callback comparisons. */
interface BasePluginContextEditor<
  in out C extends AnyBasePluginDefinition = BasePluginDefinition,
> extends InternalBaseEditorWithPlugins<Value, C> {}

/** API factory context, bound to the editor or view the API is built for. */
export type BasePluginApiContext<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = BasePluginContext<C> &
  Readonly<{
    /** This plugin's state in the view the API is built for. */
    viewStore: PluginViewStore<C>;
  }>;

export type BasePluginImplementationContext<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = PluginBaseContext<C> & {
  editor: BasePluginContextEditor<C>;
  plugin: ResolvedPlugin<C>;
};

type BasePluginLifecycleContext<
  C extends AnyBasePluginDefinition,
  TContext extends { editor: object },
> = Omit<TContext, 'editor' | 'tx'> &
  BasePluginContext<C> & {
    editor: BasePluginContextEditor<C>;
    plugin: ResolvedPlugin<C>;
  } & ('tx' extends keyof TContext
    ? Readonly<{
        tx: PluginTransaction<C>;
      }>
    : {});

export type BasePluginOn<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Readonly<{
  commit?: (
    context: BasePluginLifecycleContext<
      C,
      EditorCommitContext<BasePluginContextEditor<C>>
    >
  ) => void;
  nodeChange?: (
    context: BasePluginLifecycleContext<
      C,
      EditorNodeChangeContext<BasePluginContextEditor<C>>
    >
  ) => void;
  textChange?: (
    context: BasePluginLifecycleContext<
      C,
      EditorTextChangeContext<BasePluginContextEditor<C>>
    >
  ) => void;
  transactionChange?: (
    context: BasePluginLifecycleContext<
      C,
      EditorTransactionChangeContext<BasePluginContextEditor<C>>
    >
  ) => void;
}>;

type BaseRuntimePluginFields<C extends AnyBasePluginDefinition> = Omit<
  RuntimePluginDefinitionInput<BasePluginContextEditor<C>>,
  | 'api'
  | 'conflicts'
  | 'corrections'
  | 'dependencies'
  | 'enabled'
  | 'name'
  | 'on'
  | 'read'
  | 'schema'
  | 'update'
>;

type BaseNativeCorrection<C extends AnyBasePluginDefinition> = NonNullable<
  RuntimePluginDefinitionInput<BasePluginContextEditor<C>>['corrections']
>[number];

type BaseNativeCorrectionContext<C extends AnyBasePluginDefinition> =
  Parameters<BaseNativeCorrection<C>['correct']>[0];

type BasePluginCorrectionType =
  | NodeTypeSelector
  | PluginReference
  | ReadonlyArray<NodeTypeSelector | PluginReference>;

type BasePluginCorrection<C extends AnyBasePluginDefinition> = Omit<
  BaseNativeCorrection<C>,
  'correct' | 'query'
> & {
  correct: (
    context: Omit<BaseNativeCorrectionContext<C>, 'tx'> & {
      tx: Omit<BaseNativeCorrectionContext<C>['tx'], 'nodes' | 'selection'> &
        Pick<PluginTransaction<C>, 'nodes' | 'selection'> &
        PluginCorrectionGroups<C>;
    }
  ) => void;
  query?:
    | 'root'
    | Readonly<{
        match?: NodeMatch;
        type?: BasePluginCorrectionType;
      }>;
};

type BasePluginAuthorFields<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Omit<PluginBase<C>, 'dependencies' | 'render' | 'slots'> &
  BaseRuntimePluginFields<C> & {
    api?: (context: BasePluginApiContext<C>) => InferApi<C>;
    conflicts: BasePluginDependencyDescriptors<InferConflicts<C>>;
    corrections?: ReadonlyArray<BasePluginCorrection<C>>;
    dependencies: BasePluginDependencyDescriptors<InferDependencies<C>>;
    /** Creates this plugin's state for each view of the document. */
    initialViewState: () => InferPluginViewState<C>;
    formats?:
      | PluginFormatMapInput
      | ((context: PluginFormatAuthoringContext<C>) => PluginFormatMapInput);
    on: BasePluginOn<C>;
    read?: (
      context: BasePluginContext<C> & {
        state: PluginReadState<C>;
      }
    ) => InferPluginRead<C>;
    update?: (
      context: BasePluginContext<C> & {
        context: EditorUpdateContext;
        tx: PluginTransaction<C>;
      }
    ) => InferUpdate<C>;
  } & Nullable<{
    dataTransferFormats?: ReadonlyArray<PluginDataTransferFormatDeclaration<C>>;
    decorate?: Decorate<C>;
  }> &
  BasePluginMethods<C> & {
    inject: Nullable<{
      nodeProps?: InjectNodeProps<C>;
    }>;
    /**
     * Weakly adapts already-installed foreign plugins by name.
     *
     * Missing targets are ignored. Direct target configuration remains the
     * authoritative, inferred path.
     */
    override: Record<string, ErasedBasePluginOverride>;
    render: Nullable<{
      /** Adds attributes to the primary element, leaf, or text renderer. */
      attributes?: NodeStaticProps<WithAnyName<C>>;
      /**
       * Adds static presentation to the existing live and static content root.
       * Enabled plugins compose in compiled order: classes append, styles
       * merge, and later attributes win. Explicit content props apply last.
       * Core identity and editable-state attributes are reserved. Use `null`
       * to clear inherited configuration; use slots for actual structure.
       */
      contentAttributes?: DecorationAttributes;
      /**
       * Pure declarative DOM specification used by BlockFlow, React fallback,
       * and `EditorStatic` when no function `component` is set.
       */
      domSpec?: PluginDOMSpec<WithAnyName<C>>;
      /** Configures rendering for a schema mark. */
      mark?:
        | Readonly<{
            /** Adds attributes to the leaf host while the mark is active. */
            leafAttributes?: LeafStaticProps<WithAnyName<C>>;
            leafComponent?: never;
            /** The primary component renders around each leaf by default. */
            placement?: 'leaf';
            /** Adds attributes to the text host while the mark is active. */
            textAttributes?: TextStaticProps<WithAnyName<C>>;
          }>
        | Readonly<{
            /** Adds attributes to the leaf host while the mark is active. */
            leafAttributes?: LeafStaticProps<WithAnyName<C>>;
            /** Optional secondary component rendered around active leaves. */
            leafComponent?: NodeComponent;
            /** The primary component renders once around the text node. */
            placement: 'text';
            /** Adds attributes to the text host while the mark is active. */
            textAttributes?: TextStaticProps<WithAnyName<C>>;
          }>;
      /**
       * Whether rendering this plugin's element reads content after the
       * element, such as a table of contents listing every heading. Static
       * rendering reuses a block while it and every block before it are
       * unchanged; these elements render again whenever the document changes.
       */
      readsDocument?: boolean;
    }>;
    slots: Omit<PluginBase<C>['slots'], 'wrapContent' | 'wrapRoot'> &
      Nullable<{
        /** Renders a component after the main editor container. */
        afterContainer?: () => any;
        /** Renders a component after the Editable. */
        afterEditable?: () => any;
        /** Renders content after a node's children. */
        afterNodeChildren?: (props: RenderStaticNodeWrapperProps<C>) => any;
        /** Renders a component before the main editor container. */
        beforeContainer?: () => any;
        /** Renders a component before the Editable. */
        beforeEditable?: () => any;
        /**
         * Renders a component after the Editable, whose editor is the view
         * holding the caret while that view is this view or mounted inside it,
         * such as a board note, and this view otherwise.
         */
        caret?: () => any;
        /** Wraps the Editable content and its lifecycle effects. */
        wrapContent?: NodeComponent<{ children: any }>;
        /** Wraps a rendered node. */
        wrapNode?: RenderStaticNodeWrapper<C>;
        /** Wraps a rendered node's children. */
        wrapNodeChildren?: RenderStaticNodeWrapper<C>;
        /** Wraps the complete editor root for this view. */
        wrapRoot?: NodeComponent<{ children: any }>;
      }>;
    /**
     * Keyboard shortcuts configuration mapping shortcut names to their key
     * combinations and handlers. Each shortcut can link to a public update
     * command, an API method, or use a custom handler function.
     */
    shortcuts: Record<string, EditorShortcut | null | undefined>;
    inputRules: InputRulesConfig;
  };

type ProjectBasePluginFields<C extends AnyBasePluginDefinition> = Readonly<{
  [
    TKey in Extract<
      Exclude<keyof C, BasePluginRuntimeField | 'decorate'>,
      keyof BasePluginAuthorFields<C>
    >
  ]-?: Exclude<BasePluginAuthorFields<C>[TKey], undefined>;
}>;

type ProjectBasePluginContextualFields<C extends AnyBasePluginDefinition> =
  Readonly<{
    [TKey in Extract<keyof C, 'decorate'>]-?: Exclude<
      BasePluginAuthorFields<C>[TKey],
      undefined
    >;
  }>;

type BasePluginRuntimeField =
  | 'conflicts'
  | 'dependencies'
  | 'inject'
  | 'initialState'
  | 'inputRules'
  | 'on'
  | 'override'
  | 'render'
  | 'rules'
  | 'schema'
  | 'selectors'
  | 'shortcuts'
  | 'slots'
  | 'targetPlugins';

type BasePluginRuntimeShell<C extends AnyBasePluginDefinition> = Pick<
  BasePluginAuthorFields<C>,
  Exclude<BasePluginRuntimeField, 'inject' | 'on' | 'render' | 'slots'>
>;

/** Context-bound fields kept outside the renderer-neutral core. */
type BasePluginContextualDescriptor<C extends AnyBasePluginDefinition> = Pick<
  BasePluginAuthorFields<C>,
  'inject' | 'on' | 'render' | 'slots'
> &
  ProjectBasePluginContextualFields<C>;

/** Nominal identity carried across renderer adapters. */
type BasePluginDescriptorCarrier<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = RuntimePluginWitnessFor<() => LowerBasePlugin<C>> &
  BasePluginInstalledCapabilityWitness<C> &
  InferPluginNodeTypeProvider<C> &
  EditorSchemaPluginProvider<() => InternalSchemaPluginsForPlugin<C>> &
  EditorSchemaSourceProvider<() => InferPluginSchemaContribution<C>> &
  PluginReference<C['name']> &
  PluginDefinitionWitness<C>;

/** Structural runtime fields shared by Base and React descriptors. */
type BasePluginRuntimeDescriptor<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Omit<
  RuntimePlugin<LowerBasePlugin<C>>,
  | 'api'
  | 'conflicts'
  | 'decorate'
  | 'dependencies'
  | 'inject'
  | 'name'
  | 'on'
  | 'read'
  | 'render'
  | 'schema'
  | 'update'
> &
  Pick<BasePluginRuntime, 'component'> &
  BasePluginRuntimeShell<C> &
  ProjectBasePluginFields<C>;

/** Method-free renderer-neutral descriptor projection. */
type BasePluginDescriptor<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = BasePluginDescriptorCarrier<C> &
  BasePluginRuntimeDescriptor<C> &
  BasePluginContextualDescriptor<C>;

type BasePluginRuntime = Omit<
  AnyBasePlugin,
  | 'api'
  | 'configure'
  | 'conflicts'
  | 'dependencies'
  | 'enabled'
  | 'extend'
  | 'initialState'
  | 'key'
  | 'name'
  | 'read'
  | 'schema'
  | 'selectors'
  | 'targetPlugins'
  | 'type'
  | 'update'
>;

/** Exact Plate plugin descriptor with schema, behavior, and rendering. */
export interface BasePlugin<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
>
  extends
    BasePluginRuntime,
    BasePluginMethods<C>,
    RuntimePluginWitnessFor<() => LowerBasePlugin<C>>,
    BasePluginInstalledCapabilityWitness<C>,
    InferPluginNodeTypeProvider<C>,
    EditorSchemaPluginProvider<() => InternalSchemaPluginsForPlugin<C>>,
    EditorSchemaSourceProvider<() => InferPluginSchemaContribution<C>>,
    PluginReference<C['name']>,
    PluginDefinitionWitness<C> {
  api?: (context: BasePluginApiContext<C>) => InferApi<C>;
  readonly conflicts: BasePluginDependencyDescriptors<InferConflicts<C>>;
  dependencies: BasePluginDependencyDescriptors<InferDependencies<C>>;
  readonly initialState: InferPluginStoreState<C>;
  readonly name: C['name'];
  read?: (
    context: BasePluginContext<C> & {
      state: PluginReadState<C>;
    }
  ) => InferPluginRead<C>;
  readonly schema: InferPluginSchema<C>;
  readonly selectors: InferSelectors<C>;
  readonly targetPlugins: C extends {
    targetPlugins: infer TTargetPlugins extends ReadonlyArray<
      PluginReference | string
    >;
  }
    ? TTargetPlugins
    : readonly [];
  update?: (
    context: BasePluginContext<C> & {
      context: EditorUpdateContext;
      tx: PluginTransaction<C>;
    }
  ) => InferUpdate<C>;
}

type BasePluginInputFields<C extends AnyBasePluginDefinition> = Omit<
  Partial<BasePluginAuthorFields<C>>,
  | keyof BasePluginMethods<C>
  | 'api'
  | 'dependencies'
  | 'initialState'
  | 'key'
  | 'name'
  | 'read'
  | 'schema'
  | 'type'
  | 'update'
> & {
  api?: (context: BasePluginApiContext<C>) => InferApi<C>;
  dependencies?: InferDependencies<C>;
  initialState?:
    | Partial<InferPluginStoreState<C>>
    | ((context: BasePluginContext<C>) => InferPluginStoreState<C>);
  read?: (
    context: BasePluginContext<C> & {
      state: PluginReadState<C>;
    }
  ) => InferPluginRead<C>;
  schema?: PluginSchema<C> | null;
  update?: (
    context: BasePluginContext<C> & {
      context: EditorUpdateContext;
      tx: PluginTransaction<C>;
    }
  ) => InferUpdate<C>;
};

export type BasePluginDefinitionInput<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = BasePluginInputFields<C> & Readonly<{ component?: NodeComponent }>;

type BasePluginStageObject<C extends AnyBasePluginDefinition> = Omit<
  BasePluginInputFields<C>,
  | 'api'
  | 'decorate'
  | 'dependencies'
  | 'initialState'
  | 'initialViewState'
  | 'key'
  | 'name'
  | 'read'
  | 'schema'
  | 'selectors'
  | 'type'
  | 'update'
> & {
  api?: (context: BasePluginApiContext<C>) => object;
  decorate?: DecorateInput<C>;
  component?: never;
  initialState?: object | ((context: BasePluginContext<C>) => object);
  read?: (
    context: BasePluginContext<C> & {
      state: PluginReadState<C>;
    }
  ) => PluginReadMethodTree<C>;
  selectors?: PluginSelectors<InferPluginStoreState<C>>;
  update?: (
    context: BasePluginContext<C> & {
      context: EditorUpdateContext;
      tx: PluginTransaction<C>;
    }
  ) => object;
};

/** @internal */
export type BasePluginShortcutRecord = Record<
  string,
  EditorShortcut | null | undefined
>;

/** @internal */
export type InternalBasePluginAuthorState<C extends AnyBasePluginDefinition> =
  InferPluginStoreState<C> extends infer TState extends object ? TState : {};

/** @internal */
export type InternalBasePluginAuthorRead<C extends AnyBasePluginDefinition> =
  PluginReadMethodTree<C>;

/** @internal */
export type InternalBasePluginAuthorStageKeys<
  C extends AnyBasePluginDefinition,
> = keyof BasePluginStageObject<C>;

/** @internal */
export type InternalBasePluginAuthorStageInput<
  C extends AnyBasePluginDefinition,
  TKeys extends InternalBasePluginAuthorStageKeys<C>,
  S extends object,
  TApi extends object,
  TRead extends InternalBasePluginAuthorRead<C>,
  TSelectors extends PluginSelectors<InternalBasePluginAuthorState<C>>,
  TUpdate extends object,
  TConflictNames extends readonly string[],
  TEnabled extends boolean,
  TTargetPlugins extends ReadonlyArray<PluginReference | string>,
  TShortcuts extends BasePluginShortcutRecord,
> = BasePluginStageInput<
  C,
  TKeys,
  S,
  TApi,
  TRead,
  TSelectors,
  TUpdate,
  TConflictNames,
  TEnabled,
  TTargetPlugins,
  TShortcuts
>;

/** @internal */
export type InternalBasePluginAuthorStageCompatibility<
  C extends AnyBasePluginDefinition,
  S extends object,
  TApi extends object,
  TRead extends object,
  TSelectors extends object,
  TUpdate extends object,
> = PluginCompatibilityArguments<
  BasePluginStageCompatibility<C, S, TApi, TRead, TSelectors, TUpdate>
>;

/** @internal */
export type InternalBasePluginAuthorExtension<
  TSource,
  C extends AnyBasePluginDefinition,
  TKeys extends PropertyKey,
  S extends object,
  TApi extends object,
  TRead extends object,
  TSelectors extends object,
  TUpdate extends object,
  TConflictNames extends readonly string[],
  TEnabled extends boolean,
  TTargetPlugins extends ReadonlyArray<PluginReference | string>,
> = BasePlugin<
  BasePluginStageDefinition<
    C,
    TKeys,
    S,
    TApi,
    TRead,
    TSelectors,
    TUpdate,
    TConflictNames,
    TEnabled,
    TTargetPlugins
  >
> &
  RuntimePluginTypeProviderOf<TSource>;

type BasePluginStageConflictInput<TNames extends readonly string[]> = {
  readonly [TIndex in keyof TNames]: (
    | RuntimePluginReference
    | PluginReference
  ) &
    Readonly<{ name: TNames[TIndex] }>;
};

type BasePluginStageInput<
  C extends AnyBasePluginDefinition,
  TKeys extends keyof BasePluginStageObject<C>,
  S extends object,
  TApi extends object,
  TRead extends PluginReadMethodTree<C>,
  TSelectors extends PluginSelectors<InternalBasePluginAuthorState<C>>,
  TUpdate extends object,
  TConflictNames extends readonly string[],
  TEnabled extends boolean,
  TTargetPlugins extends ReadonlyArray<PluginReference | string>,
  TShortcuts extends BasePluginShortcutRecord,
> = Readonly<Record<TKeys, unknown>> &
  Pick<BasePluginStageObject<C>, Exclude<TKeys, BasePluginStageSpecialKey>> &
  Readonly<{
    api?: (context: BasePluginApiContext<C>) => TApi;
    conflicts?: BasePluginStageConflictInput<TConflictNames>;
    decorate?: DecorateInput<C>;
    enabled?: TEnabled;
    initialState?:
      | (S & RequiredPluginState<NoInfer<S>>)
      | ((
          context: BasePluginContext<C>
        ) => S & RequiredPluginState<NoInfer<S>>);
    read?: (
      context: BasePluginContext<C> & {
        state: PluginReadState<C>;
      }
    ) => TRead;
    selectors?: TSelectors & PluginSelectors<InternalBasePluginAuthorState<C>>;
    shortcuts?: PluginShortcutInput<C, TShortcuts>;
    targetPlugins?: TTargetPlugins;
    update?: (
      context: BasePluginContext<C> & {
        context: EditorUpdateContext;
        tx: PluginTransaction<C>;
      }
    ) => TUpdate & TxMethodDeclarations<NoInfer<TUpdate>>;
  }>;

type BasePluginStageCompatibility<
  C extends AnyBasePluginDefinition,
  S extends object,
  TApi extends object,
  TRead extends object,
  TSelectors extends object,
  TUpdate extends object,
> = PluginContributionCompatibility<InferApi<C>, TApi> &
  PluginContributionCompatibility<InferPluginStoreState<C>, S> &
  PluginContributionCompatibility<InferRead<C>, TRead> &
  PluginContributionCompatibility<InferSelectors<C>, TSelectors> &
  PluginContributionCompatibility<InferUpdate<C>, TUpdate>;

type BasePluginRuntimeCompatibility<
  C extends AnyBasePluginDefinition,
  TPlugin extends RuntimePluginReference,
> = PluginContributionCompatibility<
  InferApi<C>,
  InferApi<PluginStageResult<TPlugin>>
> &
  PluginContributionCompatibility<
    InferRead<C>,
    InferRead<PluginStageResult<TPlugin>>
  > &
  PluginContributionCompatibility<
    InferUpdate<C>,
    InferUpdate<PluginStageResult<TPlugin>>
  >;

export type BasePluginExtendInput<C extends AnyBasePluginDefinition> =
  | BasePluginStageObject<C>
  | RuntimePluginReference
  | ((
      context: BasePluginContext<C>
    ) => BasePluginStageObject<C> | RuntimePluginReference);

type PluginStageResult<TInput> = TInput extends (
  ...args: any[]
) => infer TResult
  ? PluginStageResult<TResult>
  : TInput extends RuntimePluginReference
    ? Omit<RuntimeDefinitionOf<TInput>, 'conflicts' | 'dependencies' | 'name'>
    : TInput;

/**
 * Exact result of extending one Base descriptor with a runtime plugin.
 *
 * @internal
 */
export type InternalBasePluginRuntimeExtension<
  TSource,
  C extends AnyBasePluginDefinition,
  TPlugin extends RuntimePluginReference,
> = BasePlugin<
  MergePluginDefinitions<
    C,
    PluginStageResult<TPlugin>,
    PluginStageResult<TPlugin>
  >
> &
  RuntimePluginTypeProviderOf<TSource> &
  RuntimePluginTypeProviderOf<TPlugin>;

type NonCallbackPlugin<TPlugin> = TPlugin extends (...args: never[]) => unknown
  ? never
  : TPlugin;

type BasePluginStageSpecialKey =
  | 'api'
  | 'conflicts'
  | 'decorate'
  | 'enabled'
  | 'initialState'
  | 'read'
  | 'selectors'
  | 'shortcuts'
  | 'targetPlugins'
  | 'update';

type BasePluginStageConflictReferences<TNames extends readonly string[]> = {
  readonly [TIndex in keyof TNames]: PluginReference<
    Extract<TNames[TIndex], string>
  >;
};

type BasePluginStageContribution<
  TKeys extends PropertyKey,
  S extends object,
  TApi extends object,
  TRead extends object,
  TSelectors extends object,
  TUpdate extends object,
  TConflictNames extends readonly string[],
  TEnabled extends boolean,
  TTargetPlugins extends ReadonlyArray<PluginReference | string>,
> = Readonly<{
  [TKey in Exclude<TKeys, BasePluginStageSpecialKey>]: true;
}> &
  ('initialState' extends TKeys
    ? Readonly<{ initialState: NormalizePluginState<S> }>
    : Readonly<Record<never, never>>) &
  ('api' extends TKeys
    ? Readonly<{ api: TApi }>
    : Readonly<Record<never, never>>) &
  ('read' extends TKeys
    ? Readonly<{ read: TRead }>
    : Readonly<Record<never, never>>) &
  ('selectors' extends TKeys
    ? Readonly<{ selectors: TSelectors }>
    : Readonly<Record<never, never>>) &
  ('update' extends TKeys
    ? Readonly<{ update: TUpdate }>
    : Readonly<Record<never, never>>) &
  ('decorate' extends TKeys
    ? Readonly<{ decorate: true }>
    : Readonly<Record<never, never>>) &
  ('conflicts' extends TKeys
    ? Readonly<{
        conflicts: BasePluginStageConflictReferences<TConflictNames>;
      }>
    : Readonly<Record<never, never>>) &
  ('enabled' extends TKeys
    ? Readonly<{ enabled: TEnabled }>
    : Readonly<Record<never, never>>) &
  ('targetPlugins' extends TKeys
    ? Readonly<{ targetPlugins: TTargetPlugins }>
    : Readonly<Record<never, never>>) &
  ('shortcuts' extends TKeys
    ? Readonly<{ shortcuts: true }>
    : Readonly<Record<never, never>>);

type MergeBasePluginStageContribution<
  C extends AnyBasePluginDefinition,
  TContribution,
> = MergePluginDefinitions<C, TContribution, TContribution>;

type BasePluginStageDefinition<
  C extends AnyBasePluginDefinition,
  TKeys extends PropertyKey,
  S extends object = {},
  TApi extends object = {},
  TRead extends object = {},
  TSelectors extends object = {},
  TUpdate extends object = {},
  TConflictNames extends readonly string[] = readonly [],
  TEnabled extends boolean = boolean,
  TTargetPlugins extends ReadonlyArray<PluginReference | string> = readonly [],
> = [Extract<TKeys, BasePluginStageSpecialKey>] extends [never]
  ? [Exclude<TKeys, keyof C>] extends [never]
    ? C
    : MergeBasePluginStageContribution<
        C,
        Readonly<{
          [TKey in Exclude<TKeys, BasePluginStageSpecialKey>]: true;
        }>
      >
  : MergeBasePluginStageContribution<
      C,
      BasePluginStageContribution<
        TKeys,
        S,
        TApi,
        TRead,
        'selectors' extends TKeys
          ? NormalizePluginSelectors<
              NormalizePluginState<
                Extract<InferPluginStoreState<C>, object> &
                  Omit<S, keyof Extract<InferPluginStoreState<C>, object>>
              >,
              PluginSelectorMethods<TSelectors>
            >
          : {},
        TUpdate,
        TConflictNames,
        TEnabled,
        TTargetPlugins
      >
    >;

export type BasePluginConfiguration<C extends AnyBasePluginDefinition> = Omit<
  BasePluginInputFields<C>,
  | 'activate'
  | 'api'
  | 'dataTransferFormats'
  | 'formats'
  | 'commands'
  | 'conflicts'
  | 'contributions'
  | 'corrections'
  | 'decorate'
  | 'dependencies'
  | 'enabled'
  | 'effectTypes'
  | 'initialState'
  | 'initialViewState'
  | 'key'
  | 'name'
  | 'read'
  | 'readMiddleware'
  | 'schema'
  | 'stateFields'
  | 'targetPlugins'
  | 'type'
  | 'update'
  | 'validate'
> & {
  /** Replace this descriptor's node component for static or live consumers. */
  component?: NodeComponent;
  decorate?: DecorateInput<C> | null;
  enabled?: boolean;
  initialState?: Partial<InferPluginStoreState<C>>;
  targetPlugins?: ReadonlyArray<PluginReference | string>;
};

/** @internal */
export type InternalBasePluginPortal<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
  S = C,
  TApi = PluginPortalContext<C>['api'],
> = Omit<ResolvedPlugin<C>, keyof PluginPortalContext<C> | 'schema'> &
  PluginReference<C['name']> &
  Omit<PluginPortalContext<C>, 'api' | 'read' | 'update'> & {
    /** API scoped directly to this plugin. */
    api: TApi;
    /** State-bound reads scoped directly to this plugin. */
    read: PluginReadCapability<C>;
    /** One-shot updates scoped directly to this plugin. */
    update: PluginDirectUpdate<C, S>;
  };

type ResolvedBasePluginPortalApi<
  C extends AnyBasePluginDefinition,
  TApi,
> = 0 extends 1 & TApi
  ? TApi
  : [TApi] extends [undefined]
    ? PluginPortalContext<C>['api']
    : TApi;

export type BasePluginPortal<
  P extends AnyBasePluginDefinition | PluginReference = BasePluginDefinition,
  S = unknown,
  TApi = undefined,
> =
  P extends PluginDefinitionWitness<infer D>
    ? D extends AnyBasePluginDefinition
      ? InternalBasePluginPortal<D, S, ResolvedBasePluginPortalApi<D, TApi>>
      : AnyBasePluginPortal
    : P extends RuntimePluginReference
      ? AnyBasePluginPortal
      : P extends AnyBasePluginDefinition
        ? InternalBasePluginPortal<P, S, ResolvedBasePluginPortalApi<P, TApi>>
        : AnyBasePluginPortal;

// Author capabilities replace consumer methods; do not build that portal first.
type BasePluginContextFields<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Omit<
  ResolvedPlugin<C>,
  keyof PluginPortalContext<C> | keyof PluginBaseContext<C> | 'schema'
> &
  PluginBaseContext<C> & {
    defineFormats: DefinePluginFormats<C>;
    editor: BasePluginContextEditor<C>;
    plugin: ResolvedPlugin<C>;
  };

export type BasePluginContext<
  in out C extends AnyBasePluginDefinition = BasePluginDefinition,
> = {
  [K in keyof BasePluginContextFields<C>]: BasePluginContextFields<C>[K];
};

interface BasePluginMethods<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> {
  configure(
    config: Omit<BasePluginConfiguration<C>, 'enabled'> &
      Readonly<{ enabled: false }>
  ): ConfiguredBasePlugin<
    MergeBasePluginStageContribution<C, Readonly<{ enabled: false }>>
  >;
  configure(
    config: Omit<BasePluginConfiguration<C>, 'enabled'> &
      Readonly<{ enabled: true }>
  ): ConfiguredBasePlugin<
    MergeBasePluginStageContribution<C, Readonly<{ enabled: true }>>
  >;
  configure(
    config:
      | BasePluginConfiguration<C>
      | ((context: BasePluginContext<C>) => BasePluginConfiguration<C>)
  ): ConfiguredBasePlugin<C>;
  // Callback overload must precede the runtime-plugin overload for contextual inference.
  extend<
    const TKeys extends keyof BasePluginStageObject<C>,
    S extends object = {},
    const TApi extends object = {},
    const TRead extends PluginReadMethodTree<C> = {},
    const TSelectors extends PluginSelectors<InternalBasePluginAuthorState<C>> =
      {},
    const TUpdate extends object = {},
    const TConflictNames extends readonly string[] = readonly [],
    const TEnabled extends boolean = boolean,
    const TTargetPlugins extends ReadonlyArray<PluginReference | string> =
      readonly [],
    const TShortcuts extends BasePluginShortcutRecord = {},
  >(
    stage: (
      context: BasePluginContext<C>
    ) => BasePluginStageInput<
      C,
      TKeys,
      S,
      TApi,
      TRead,
      TSelectors,
      TUpdate,
      TConflictNames,
      TEnabled,
      TTargetPlugins,
      TShortcuts
    >,
    ...compatibility: PluginCompatibilityArguments<
      BasePluginStageCompatibility<C, S, TApi, TRead, TSelectors, TUpdate>
    >
  ): BasePlugin<
    BasePluginStageDefinition<
      C,
      TKeys,
      S,
      TApi,
      TRead,
      TSelectors,
      TUpdate,
      TConflictNames,
      TEnabled,
      TTargetPlugins
    >
  > &
    RuntimePluginTypeProviderOf<this>;
  extend<const TPlugin extends RuntimePluginReference>(
    plugin: (
      context: BasePluginContext<C>
    ) => TPlugin & Readonly<{ decorate?: never }>,
    ...compatibility: PluginCompatibilityArguments<
      BasePluginRuntimeCompatibility<C, TPlugin>
    >
  ): InternalBasePluginRuntimeExtension<this, C, TPlugin>;
  extend<const TPlugin extends RuntimePluginReference>(
    plugin: NonCallbackPlugin<TPlugin>,
    ...compatibility: PluginCompatibilityArguments<
      BasePluginRuntimeCompatibility<C, TPlugin>
    >
  ): InternalBasePluginRuntimeExtension<this, C, TPlugin>;
  extend<
    const TKeys extends keyof BasePluginStageObject<C>,
    S extends object = {},
    const TApi extends object = {},
    const TRead extends PluginReadMethodTree<C> = {},
    const TSelectors extends PluginSelectors<InternalBasePluginAuthorState<C>> =
      {},
    const TUpdate extends object = {},
    const TConflictNames extends readonly string[] = readonly [],
    const TEnabled extends boolean = boolean,
    const TTargetPlugins extends ReadonlyArray<PluginReference | string> =
      readonly [],
    const TShortcuts extends BasePluginShortcutRecord = {},
  >(
    // Invalid callbacks must not fall through to the object overload.
    stage: Readonly<{ call?: never }> &
      BasePluginStageInput<
        C,
        TKeys,
        S,
        TApi,
        TRead,
        TSelectors,
        TUpdate,
        TConflictNames,
        TEnabled,
        TTargetPlugins,
        TShortcuts
      >,
    ...compatibility: PluginCompatibilityArguments<
      BasePluginStageCompatibility<C, S, TApi, TRead, TSelectors, TUpdate>
    >
  ): BasePlugin<
    BasePluginStageDefinition<
      C,
      TKeys,
      S,
      TApi,
      TRead,
      TSelectors,
      TUpdate,
      TConflictNames,
      TEnabled,
      TTargetPlugins
    >
  > &
    RuntimePluginTypeProviderOf<this>;
}

export declare class ConfiguredPluginDescriptor {
  protected readonly configuredPluginDescriptor: true;
}

export type ConfiguredBasePlugin<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = Omit<BasePlugin<C>, 'configure' | 'extend'> &
  ConfiguredPluginDescriptor & {
    configure: never;
    extend: never;
  } & PluginReference<C['name']>;

export type BasePlugins = AnyBasePlugin[];

type TextStaticProps<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> =
  | ((
      props: BaseRenderNodeProps<C> & RenderTextProps
    ) => UnknownObject | undefined)
  | UnknownObject;

export type TransformOptions<
  C extends AnyBasePluginDefinition = BasePluginDefinition,
> = BaseTransformOptions & BasePluginContext<C>;

type EditorShortcutOptions = {
  keys?: HotkeySpec;
  priority?: number;
  /** Allow this shortcut to run in read-only, block-read-only, and authored preview views. Defaults to `false`. */
  readOnly?: boolean;
};

export type EditorShortcut =
  | (EditorShortcutOptions & {
      handler: (ctx: {
        editor: Editor;
        event: KeyboardEvent;
      }) => boolean | void;
      target?: never;
    })
  | (EditorShortcutOptions & {
      handler?: never;
      /** Disambiguates a command name present in both public namespaces. */
      target?: 'api';
    })
  | (Omit<EditorShortcutOptions, 'readOnly'> & {
      handler?: never;
      readOnly?: false;
      /** Disambiguates a command name present in both public namespaces. */
      target: 'update';
    });

type ShortcutFunctionKey<T> = {
  [K in keyof T]-?: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T] &
  string;

type PluginShortcutUpdateKey<C extends AnyBasePluginDefinition> =
  ShortcutFunctionKey<PluginDirectUpdate<C>>;

type PluginShortcutApiKey<C extends AnyBasePluginDefinition> =
  ShortcutFunctionKey<InferApi<C>>;

type PluginShortcutApiScopeCollisionKey<C extends AnyBasePluginDefinition> =
  Extract<PluginShortcutApiKey<C>, PluginShortcutUpdateKey<C>>;

type ShortcutWithHandler<TShortcut> = Extract<
  TShortcut,
  { handler: (...args: never[]) => unknown }
>;

type ShortcutWithoutHandler<TShortcut> = Exclude<
  TShortcut,
  ShortcutWithHandler<TShortcut>
>;

type PluginShortcutForKey<
  C extends AnyBasePluginDefinition,
  K extends string,
  TShortcut,
> =
  K extends PluginShortcutApiScopeCollisionKey<C>
    ?
        | ShortcutWithHandler<TShortcut>
        | (ShortcutWithoutHandler<TShortcut> & {
            target: 'api';
          })
        | (ShortcutWithoutHandler<TShortcut> & {
            readOnly?: false;
            target: 'update';
          })
    : K extends PluginShortcutUpdateKey<C>
      ?
          | ShortcutWithHandler<TShortcut>
          | (ShortcutWithoutHandler<TShortcut> & {
              readOnly?: false;
              target?: 'update';
            })
      : K extends PluginShortcutApiKey<C>
        ?
            | ShortcutWithHandler<TShortcut>
            | (ShortcutWithoutHandler<TShortcut> & { target?: 'api' })
        : ShortcutWithHandler<TShortcut>;

/** Shortcut declarations for capabilities already named by an explicit config. */
export type DeclaredPluginShortcutInput<
  C extends AnyBasePluginDefinition,
  TShortcut = EditorShortcut,
> = Partial<{
  [
    K in PluginShortcutApiKey<C> | PluginShortcutUpdateKey<C>
  ]: PluginShortcutForKey<C, K, TShortcut> | null;
}>;

type UnknownShortcutFields<TDeclared, TShortcut> = {
  [P in Exclude<keyof TDeclared, keyof TShortcut>]: never;
};

/**
 * Validate inferred shortcut object keys against callable plugin commands.
 * Unknown names require a custom handler; ambiguous names require an explicit
 * route, except plugin/editor API collisions which require a custom handler.
 * Fields outside the shortcut shape are rejected, because inference would
 * otherwise accept them as known properties.
 */
export type PluginShortcutInput<
  C extends AnyBasePluginDefinition,
  TShortcuts extends Record<string, TShortcut | null | undefined>,
  TShortcut = EditorShortcut,
> = TShortcuts & {
  [K in keyof TShortcuts]: K extends string
    ?
        | Extract<TShortcuts[K], null | undefined>
        | (Exclude<TShortcuts[K], null | undefined> extends never
            ? never
            : PluginShortcutForKey<C, K, TShortcut> &
                UnknownShortcutFields<
                  Exclude<TShortcuts[K], null | undefined>,
                  TShortcut
                >)
    : never;
};
