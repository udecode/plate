import {
  captureTextQuoteAnchorInNodes,
  createEditor as _createCoreEditor,
  createKit as _createCoreKit,
  definePlugin as _defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getPlainText,
  type Path,
  type Point,
  type Range,
  relocateTextQuoteAnchorInNodes,
  type TextNode,
  type TextQuoteAnchor,
} from '../../core';
import { sanitizeInterchangeUrl } from '../../interchange';

export * from '../../core';
export {
  type Descendant as Node,
  type Editor as EditorRuntimeCarrier,
  type EditorCanTransaction as CanTransaction,
  type ElementNode as Ancestor,
  type ElementNode as Element,
  type ElementNode as ReadElement,
  type TextNode as Text,
} from '../../core';
export * from '../../core/sensitivity';
export * from '../../features/basic';
export {
  BlockquotePlugin as BaseBlockquotePlugin,
  BoldPlugin as BaseBoldPlugin,
  CodeBlockPlugin as BaseCodeBlockPlugin,
  CodePlugin as BaseCodePlugin,
  HeadingPlugin as BaseHeadingPlugin,
  HighlightPlugin as BaseHighlightPlugin,
  HorizontalRulePlugin as BaseHorizontalRulePlugin,
  ItalicPlugin as BaseItalicPlugin,
  LinkPlugin as BaseLinkPlugin,
  ParagraphPlugin as BaseParagraphPlugin,
  StrikethroughPlugin as BaseStrikethroughPlugin,
  UnderlinePlugin as BaseUnderlinePlugin,
} from '../../features/basic';
export { HistoryPlugin } from '../../history';
export { HtmlPlugin } from '../../html';

export function createEditor(
  kitOrOptions: any = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: { readonly readOnly?: boolean; readonly userId?: string }
): Editor {
  const { createEditor: createCore, createKit: buildKit } = _coreRuntime;
  if (
    typeof kitOrOptions === 'object' &&
    kitOrOptions !== null &&
    'pluginsOrdered' in kitOrOptions
  ) {
    return createCore(
      kitOrOptions,
      initialValue ?? [{ children: [{ text: '' }], type: 'paragraph' }],
      opts?.userId ? { userId: opts.userId } : undefined
    );
  }
  const options = (kitOrOptions ?? {}) as {
    readonly initialValue?: DocumentValue | readonly Descendant[];
    readonly plugins?: ReadonlyArray<import('../../core').AnyPlugin>;
    readonly userId?: string;
    readonly value?: DocumentValue | readonly Descendant[];
  };
  const kit = buildKit(options.plugins ?? []);
  return createCore(
    kit,
    options.value ??
      options.initialValue ?? [{ children: [{ text: '' }], type: 'paragraph' }],
    options.userId ? { userId: options.userId } : undefined
  );
}

export interface RootPluginCodecSpec {
  readonly decode?: (ctx: any) => any;
  readonly encode?: (ctx: any) => any;
  readonly match?:
    | ((node: any, ctx?: any) => boolean)
    | ReadonlyArray<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

export interface RootPluginFormatMap {
  readonly docx?: RootPluginCodecSpec;
  readonly element?: any;
  readonly html?: RootPluginCodecSpec & {
    readonly prepareDocument?: (ctx: {
      readonly document: {
        readonly querySelectorAll: <T = import('../../core').DOMElementLike>(
          selector: string
        ) => Iterable<T> & {
          readonly length: number;
          readonly [index: number]: T;
        };
        readonly [key: string]: unknown;
      };
      readonly editor?: Editor;
      readonly [key: string]: unknown;
    }) => any;
  };
  readonly leaf?: any;
  readonly markdown?: RootPluginCodecSpec;
  readonly plainText?: {
    readonly encode?: (ctx: {
      readonly document: DocumentValue;
      readonly node: any;
      readonly parent: any;
      readonly path: Path;
      readonly pluginState: any;
      readonly root: string;
    }) => any;
    readonly [key: string]: unknown;
  };
  readonly version?: number;
  readonly [key: string]: unknown;
}

export interface RootPluginRuleEntry {
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../../core').Transaction;
  }) => void;
  readonly corrections?: readonly RootPluginRuleEntry[];
  readonly event?: string;
  readonly [key: string]: unknown;
}

export interface RootPluginSpecInput<
  TState extends object = Record<string, unknown>,
> {
  readonly afterPublish?: (ctx: {
    readonly commit: import('../../core').Commit;
    readonly editor: Editor;
    readonly [key: string]: unknown;
  }) => void;
  readonly api?: (ctx: {
    readonly api: any;
    readonly editor: Editor;
    readonly options: any;
    readonly plugin: any;
    readonly state: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly viewStore: any;
  }) => Record<string, unknown>;
  readonly commands?: (ctx: {
    readonly api: any;
    readonly around: (
      cmd: any,
      fn: (c: {
        readonly editor: Editor;
        readonly next: ((...args: any[]) => any) & {
          readonly after: (...args: any[]) => any;
          readonly [key: string]: unknown;
        };
        readonly state: {
          readonly nodes: import('../../core').ReadNodesHelper;
          readonly selection: any;
          readonly transaction: ((
            fn: (tx: import('../../core').Transaction) => void
          ) => any) & {
            readonly extend: (
              base: any,
              fn: (tx: import('../../core').Transaction) => void
            ) => any;
            readonly [key: string]: unknown;
          };
        };
        readonly tx: import('../../core').Transaction;
      }) => any
    ) => any;
    readonly editor: Editor;
    readonly options: any;
    readonly plugin: any;
    readonly state: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly viewStore: any;
  }) => Record<string, unknown> | readonly any[];
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
    readonly node: any;
    readonly path: Path;
    readonly tx: import('../../core').Transaction;
  }) => void;
  readonly corrections?: readonly RootPluginRuleEntry[];
  readonly decode?: (ctx: any) => any;
  readonly decorate?:
    | ((ctx: any) => any)
    | {
        readonly observe?: (ctx: {
          readonly editor: Editor;
          readonly refresh: (opts?: any) => void;
          readonly store: import('../../core').StateStore<TState>;
          readonly viewStore: any;
        }) => any;
        readonly read?: (ctx: {
          readonly editor: Editor;
          readonly entry: readonly [any, Path];
          readonly node: any;
          readonly path: Path;
          readonly store: import('../../core').StateStore<TState>;
          readonly viewStore: any;
        }) => any;
        readonly static?: boolean;
        readonly [key: string]: unknown;
      };
  readonly docx?: RootPluginCodecSpec;
  readonly effects?: (ctx: {
    readonly afterPublish: (
      fn: (c: {
        readonly commit: import('../../core').Commit;
        readonly editor: Editor;
      }) => void
    ) => void;
    readonly editor: Editor;
    readonly plugin: any;
    readonly store: import('../../core').StateStore<TState>;
    readonly viewStore: any;
  }) => any;
  readonly encode?: (ctx: Record<string, unknown>) => any;
  readonly formats?:
    | ((ctx: {
        readonly defineFormats: (spec: RootPluginFormatMap) => any;
        readonly plugins: any;
        readonly schema: any;
      }) => any)
    | {
        readonly docx?: RootPluginCodecSpec;
        readonly html?: RootPluginCodecSpec & {
          readonly prepareDocument?: (ctx: {
            readonly document: {
              readonly querySelectorAll: <
                T = import('../../core').DOMElementLike,
              >(
                selector: string
              ) => Iterable<T> & {
                readonly length: number;
                readonly [index: number]: T;
              };
              readonly [key: string]: unknown;
            };
            readonly editor?: Editor;
            readonly [key: string]: unknown;
          }) => any;
        };
        readonly markdown?: RootPluginCodecSpec;
        readonly [key: string]: unknown;
      };
  readonly handler?: (ctx: {
    readonly editor: Editor;
    readonly event?: any;
    readonly [key: string]: unknown;
  }) => any;
  readonly html?: RootPluginCodecSpec;
  readonly initialState?: TState | (() => TState);
  readonly inject?: {
    readonly nodeProps?: {
      readonly nodeKey?: string;
      readonly query?: (ctx: {
        readonly editor: Editor;
        readonly element: any;
        readonly nodeProps: Record<string, unknown>;
        readonly path: Path;
        readonly [key: string]: unknown;
      }) => boolean;
      readonly transformProps?: (ctx: {
        readonly editor: Editor;
        readonly element: any;
        readonly nodeValue: any;
        readonly path: Path;
        readonly props: Record<string, unknown>;
        readonly [key: string]: unknown;
      }) => any;
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly inputRules?: readonly any[];
  readonly invariants?: readonly RootPluginRuleEntry[];
  readonly key?: string;
  readonly markdown?: RootPluginCodecSpec;
  readonly match?:
    | ((node: any, ctx?: any) => boolean)
    | ReadonlyArray<Record<string, unknown>>;
  readonly nodeProps?: {
    readonly nodeKey?: string;
    readonly transformProps?: (ctx: {
      readonly editor: Editor;
      readonly element: any;
      readonly nodeValue: any;
      readonly path: Path;
      readonly props: Record<string, unknown>;
      readonly [key: string]: unknown;
    }) => any;
    readonly [key: string]: unknown;
  };
  readonly normalize?:
    | ((ctx: {
        readonly editor: Editor;
        readonly entry: readonly [any, Path];
        readonly node: any;
        readonly path: Path;
        readonly tx: import('../../core').Transaction;
      }) => void)
    | readonly RootPluginRuleEntry[];
  readonly on?: {
    readonly commit?: (ctx: {
      readonly commit: import('../../core').Commit;
      readonly editor: Editor;
      readonly [key: string]: unknown;
    }) => void;
    readonly [key: string]: unknown;
  };
  readonly options?: Record<string, unknown>;
  readonly parsers?: Record<string, RootPluginCodecSpec>;
  readonly placeholder?:
    | string
    | ((ctx: {
        readonly editor: Editor;
        readonly node: any;
        readonly path: Path;
        readonly type: string;
        readonly [key: string]: unknown;
      }) => any);
  readonly read?: (ctx: {
    readonly document: any;
    readonly editor: Editor;
    readonly state: {
      readonly nodes: import('../../core').ReadNodesHelper;
      readonly selection: any;
    };
    readonly store: import('../../core').StateStore<TState>;
    readonly viewStore: any;
  }) => Record<string, unknown>;
  readonly readMiddleware?: (ctx: {
    readonly around: (
      read: any,
      fn: (c: {
        readonly editor: Editor;
        readonly input: any;
        readonly next: (...args: any[]) => any;
        readonly state: any;
      }) => any
    ) => any;
  }) => readonly any[];
  readonly rules?: Record<string, unknown> | readonly RootPluginRuleEntry[];
  readonly schema?: ((ctx: any) => any) | Record<string, unknown>;
  readonly serializers?: Record<string, RootPluginCodecSpec>;
  readonly shortcuts?: Record<
    string,
    | ((ctx: {
        readonly editor: Editor;
        readonly [key: string]: unknown;
      }) => any)
    | {
        readonly handler?: (ctx: {
          readonly editor: Editor;
          readonly [key: string]: unknown;
        }) => any;
        readonly [key: string]: unknown;
      }
  >;
  readonly slots?: Record<string, unknown>;
  readonly state?: Record<string, unknown>;
  readonly transformProps?: (ctx: {
    readonly editor: Editor;
    readonly element: any;
    readonly nodeValue?: any;
    readonly path: Path;
    readonly props: Record<string, unknown>;
    readonly [key: string]: unknown;
  }) => Record<string, unknown>;
  readonly update?: (ctx: {
    readonly editor: Editor;
    readonly schema: { readonly type: string };
    readonly tx: import('../../core').Transaction;
  }) => Record<string, unknown>;
  readonly validate?: (value: any) => boolean;
  readonly viewState?: (() => any) | Record<string, unknown>;
  readonly [key: string]: unknown;
}

type InferPropertyValue<P> = P extends { readonly __valueType?: infer V }
  ? V
  : any;

type InferSchemaElementNode<TSpec> = TSpec extends {
  readonly schema?: {
    readonly element?: {
      readonly properties?: infer P extends object;
    };
  };
}
  ? ElementNode & { readonly [K in keyof P]: InferPropertyValue<P[K]> }
  : ElementNode;

type InferRootInitialState<TSpec> = TSpec extends {
  readonly initialState: () => infer S extends object;
}
  ? S
  : TSpec extends {
        readonly initialState: infer S extends object;
      }
    ? S
    : Record<never, never>;

type InferRootViewState<TSpec> = TSpec extends {
  readonly initialViewState: () => infer VS extends object;
}
  ? VS
  : TSpec extends {
        readonly initialViewState: infer VS extends object;
      }
    ? VS
    : Record<never, never>;

type InferRootSpecState<TSpec> = [
  keyof (InferRootInitialState<TSpec> & InferRootViewState<TSpec>),
] extends [never]
  ? Record<string, unknown>
  : InferRootInitialState<TSpec> & InferRootViewState<TSpec>;

type InferRootSpecApi<TSpec> = TSpec extends {
  readonly api: (...args: any[]) => infer A extends object;
}
  ? A
  : Record<string, unknown>;

export type RootPluginHandle<
  TState extends object = Record<string, unknown>,
  TNode extends ElementNode | TextNode = ElementNode,
  TApi extends object = Record<string, unknown>,
> = import('../../core').PluginHandle<
  string,
  Record<string, unknown>,
  TNode,
  Record<string, (...args: any[]) => any>,
  TApi,
  TState
>;

export function definePlugin<
  TSpec extends RootPluginSpecInput<any> = RootPluginSpecInput<any>,
>(
  spec: TSpec
): RootPluginHandle<
  InferRootSpecState<TSpec>,
  InferSchemaElementNode<TSpec>,
  InferRootSpecApi<TSpec>
>;
export function definePlugin<
  TSpec extends RootPluginSpecInput<any> = RootPluginSpecInput<any>,
>(
  key: string,
  spec?: TSpec
): RootPluginHandle<
  InferRootSpecState<TSpec>,
  InferSchemaElementNode<TSpec>,
  InferRootSpecApi<TSpec>
>;
export function definePlugin(specOrKey: any, maybeSpec?: any): any {
  const raw =
    typeof specOrKey === 'string'
      ? _defineCorePlugin({ ...maybeSpec, key: specOrKey })
      : _defineCorePlugin(specOrKey);
  return raw;
}
export {
  defineLens,
  defineRecordLens,
  type EditorLens,
  EditorLensError,
} from '../../lens';

const _coreRuntime = {
  createEditor: _createCoreEditor,
  createKit: _createCoreKit,
};

export const IS_APPLE = false;
export type Selection = Range & {
  readonly kind?: string;
  readonly root?: string;
  readonly [key: string]: unknown;
};

export type Value = readonly Descendant[];
export type NodeKey = import('../../core').NodeKey | string;
export type EditorDocumentValue<_T = any> = DocumentValue;
export type InitialValue =
  | DocumentValue
  | readonly Descendant[]
  | {
      readonly document: DocumentValue;
      readonly format?: string;
      readonly version?: number;
    };
export type ElementOf<T> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode;
export type ElementWith<T = Record<string, unknown>> = T extends {
  readonly __nodeType?: infer N;
}
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode & T;

export type Anchor<T = any> = {
  readonly release: () => void;
  readonly resolve: (editor?: any) => T | null;
  readonly [key: string]: unknown;
};
export type RelativeAnchorOffset = number;
export type NodeTarget = Path | ElementNode;
export type SchemaTarget = string;
export type SchemaPropertyKey = string;
export type PluginReference = {
  readonly key?: string;
  readonly name?: string;
};
export type BasePluginInput = import('../../core').AnyPlugin;
export type PluginTransaction = import('../../core').Transaction;
export type EditorUpdateTransaction = import('../../core').Transaction;
export type EditorApplicationSchema = import('../../core').CompiledSchema;
export type NodeComponent<TProps = Record<string, unknown>> = (
  props: TProps
) => unknown;

export interface EditorViewOptions {
  readonly authored?: {
    readonly preview?: unknown;
    readonly [key: string]: unknown;
  };
  readonly authorId?: string;
  readonly readOnly?: boolean;
  readonly root?: string | null;
  readonly [key: string]: unknown;
}

export interface NodeInsertOptions {
  readonly at?: import('../../core').Location;
  readonly select?: boolean;
}

export type Decoration<_T = any> =
  | {
      readonly anchor?: Point;
      readonly attributes: DecorationAttributes;
      readonly focus?: Point;
      readonly key?: string;
      readonly kind?: 'mark';
      readonly range: Range;
      readonly [key: string]: unknown;
    }
  | {
      readonly anchor?: Point;
      readonly attributes?: DecorationAttributes;
      readonly focus?: Point;
      readonly key?: string;
      readonly kind: 'node' | 'widget';
      readonly range?: Range;
      readonly [key: string]: unknown;
    };

export type DecorationAttributes = Readonly<Record<string, unknown>>;
export type DecorationSource<T = Decoration, _U = any> = {
  readonly getDecorations?: () => readonly T[];
  readonly id?: string;
  readonly observe?: (ctx: {
    readonly editor: Editor;
    readonly refresh: (opts?: any) => void;
    readonly store?: any;
  }) => any;
  readonly read: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [any, Path];
  }) => any;
  readonly subscribe?: (listener: () => void) => () => void;
};
export type { DecorationSource as DecorationSourceObject };
export type MarkDecoration = Extract<Decoration, { readonly kind?: 'mark' }> & {
  readonly mark?: string;
};

export interface BaseInputRule<TMatch = any> {
  readonly apply?: (
    ctx: {
      readonly editor: Editor;
      readonly tx: import('../../core').Transaction;
      readonly [key: string]: unknown;
    },
    match: any
  ) => any;
  readonly match?: RegExp;
  readonly resolve?: (
    context: InsertDataInputRuleReadContext
  ) => TMatch | undefined;
  readonly run?: (
    editor: Editor,
    match: RegExpMatchArray,
    point: Point
  ) => boolean | void;
  readonly target?: string;
  readonly trigger?: string | RegExp | readonly string[];
  readonly [key: string]: unknown;
}

export interface InsertDataInputRuleReadContext {
  readonly data: any;
  readonly editor: Editor;
  readonly point: Point;
  readonly text: string;
}

export type ListType = 'decimal' | 'disc' | 'todo' | (string & {});
export type { ListType as ListStyle };
export type ListLevel = {
  readonly label?: string;
  readonly style: string;
};
export type ListLevels = Readonly<Record<string, ListLevel>> & {
  readonly [index: number]: ListLevel;
};
export type ScriptValue = 'sub' | 'sup';
export type TextCapitalization =
  | 'capitalize'
  | 'lowercase'
  | 'none'
  | 'title'
  | 'uppercase';

export type ParagraphBorderStyle =
  | 'dashed'
  | 'dotted'
  | 'double'
  | 'none'
  | 'solid';
export interface ParagraphBorderSide {
  readonly color?: string;
  readonly style?: ParagraphBorderStyle;
  readonly width?: number;
}
export type ParagraphBorderSideValue = ParagraphBorderSide | boolean;
export interface ParagraphBorder extends ParagraphBorderSide {
  readonly between?: ParagraphBorderSideValue;
  readonly bottom?: ParagraphBorderSideValue;
  readonly left?: ParagraphBorderSideValue;
  readonly padding?: number;
  readonly right?: ParagraphBorderSideValue;
  readonly top?: ParagraphBorderSideValue;
  readonly [key: string]: unknown;
}

export type ParagraphTabStopAlignment = 'center' | 'left' | 'right';
export interface ParagraphTabStop {
  readonly alignment: ParagraphTabStopAlignment;
  readonly positionPx: number;
}

export interface PersistedDocument {
  readonly children: readonly Descendant[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  readonly version: number;
  readonly [key: string]: unknown;
}

export interface PlainTextDiagnostic {
  readonly code: string;
  readonly message: string;
}

export interface PlainTextDocumentOptions {
  readonly blockSeparator?: string;
}

export type DocxInline =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly [key: string]: unknown;
    }
  | {
      readonly instruction: string;
      readonly kind: 'wordField';
      readonly placeholder?: any;
      readonly [key: string]: unknown;
    }
  | {
      readonly kind:
        | 'bookmark'
        | 'break'
        | 'footnoteRef'
        | 'hyperlink'
        | 'image'
        | 'math'
        | 'tab';
      readonly [key: string]: unknown;
    };
export type { DocxInline as DocxImportInline };
export interface DocxBlock {
  readonly captionCategory?: any;
  readonly children?: ReadonlyArray<DocxBlock | DocxInline>;
  readonly kind: string;
  readonly namedBookmark?: any;
  readonly placeholder?: any;
  readonly [key: string]: unknown;
}
export interface DocxTableRow {
  readonly cells: ReadonlyArray<
    | DocxBlock
    | {
        readonly children: readonly DocxBlock[];
        readonly header?: boolean;
        readonly [key: string]: unknown;
      }
  >;
  readonly [key: string]: unknown;
}

export interface EditorStateField<T = unknown> {
  readonly collab?: 'local' | 'shared';
  readonly history?: 'ignore' | 'push';
  readonly initial: () => T;
  readonly key: string;
}

export interface EditorStateRecordsApi {
  readonly entries: (collection: any) => ReadonlyArray<readonly [string, any]>;
  readonly get: (collection: any, id?: string) => any;
  readonly list: (collection: any) => readonly any[];
}

export interface EditorTransactionRecordsApi {
  readonly delete: (collection: any, id: string) => void;
  readonly drop: (collection: any, id: string) => void;
  readonly entries: (collection: any) => ReadonlyArray<readonly [string, any]>;
  readonly get: (collection: any, id?: string) => any;
  readonly patch: (collection: any, id: string, patch?: any) => void;
  readonly put: (collection: any, id: string, value?: any) => void;
  readonly set: (collection: any, id: string, value?: any) => void;
}

export interface EditorEffectHistoryReplayContext {
  readonly direction: 'redo' | 'undo';
  readonly editor: Editor;
}

export interface EditorEffectHistoryReplayResult {
  readonly ok: boolean;
}

export type EditorBranchConflictKind =
  | 'property'
  | 'record'
  | 'root'
  | 'structure'
  | 'text-overlap';
export type EditorBranchConflictChoice =
  | 'base'
  | 'branch'
  | 'local'
  | 'main'
  | 'remote'
  | (string & {});
export interface EditorBranchConflict {
  readonly base?: unknown;
  readonly branch?: unknown;
  readonly id: string;
  readonly kind: EditorBranchConflictKind;
  readonly main?: unknown;
  readonly path: Path;
  readonly reason?: string;
  readonly [key: string]: unknown;
}
export interface EditorBranch {
  readonly destroy: () => void;
  readonly id: string;
  readonly value: DocumentValue;
}

export interface SnapshotInput {
  readonly children: readonly Descendant[];
}

export interface SpeculativeLaneSnapshot<TTail = any, _TMeta = any> {
  readonly active: boolean;
  readonly hypothesisTail?: TTail;
  readonly id: string;
  readonly status?: string;
  readonly value: DocumentValue;
  readonly [key: string]: unknown;
}

export interface SpeculativeLane {
  readonly abort: () => void;
  readonly commit: () => boolean;
  readonly revise: (...args: any[]) => any;
  readonly snapshot: () => SpeculativeLaneSnapshot;
  readonly [key: string]: unknown;
}

export class EditorSchemaValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditorSchemaValidationError';
  }
}

export const PLUGINS = Object.freeze({
  ai: 'ai',
  aiChat: 'aiChat',
  audio: 'audio',
  blockquote: 'blockquote',
  board: 'board',
  bold: 'bold',
  bookmark: 'bookmark',
  callout: 'callout',
  code: 'code',
  codeBlock: 'code-block',
  codeHighlight: 'code-highlight',
  column: 'column',
  columnGroup: 'column_group',
  comment: 'comment',
  comments: 'comments',
  database: 'database',
  date: 'date',
  details: 'details',
  detailsSummary: 'summary',
  dnd: 'dnd',
  emoji: 'emoji_input',
  equation: 'equation',
  excalidraw: 'excalidraw',
  field: 'field',
  file: 'file',
  find: 'find',
  fontBackgroundColor: 'backgroundColor',
  fontColor: 'color',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  footnote: 'footnote',
  footnoteDefinition: 'footnote_definition',
  heading: 'heading',
  highlight: 'highlight',
  horizontalRule: 'hr',
  hr: 'hr',
  image: 'img',
  img: 'img',
  indent: 'indent',
  inlineEquation: 'inline_equation',
  italic: 'italic',
  kbd: 'kbd',
  lineHeight: 'lineHeight',
  link: 'link',
  lint: 'lint',
  list: 'list',
  lock: 'lock',
  mediaEmbed: 'media_embed',
  mention: 'mention',
  nonPrinting: 'non_printing',
  pageBreak: 'page_break',
  pageFlow: 'pageFlow',
  paragraph: 'paragraph',
  paragraphBorder: 'paragraphBorder',
  paragraphShading: 'paragraphShading',
  placeholder: 'placeholder',
  reference: 'reference',
  script: 'script',
  slash: 'slash_input',
  strikethrough: 'strikethrough',
  suggestion: 'suggestion',
  syncedBlock: 'synced_block',
  tab: 'tab',
  table: 'table',
  tableCell: 'td',
  tableHeader: 'th',
  tableRow: 'tr',
  tabs: 'tabs',
  textAlign: 'textAlign',
  toc: 'toc',
  toggle: 'toggle',
  underline: 'underline',
  upload: 'upload',
  video: 'video',
} as const);

export const BaseCodeHighlightPlugin = definePlugin({ key: 'code-highlight' });
export const BaseBookmarkPlugin = definePlugin({
  key: 'bookmark',
  node: { inline: true, type: 'bookmark', void: true },
});
export const BaseFontBackgroundColorPlugin = definePlugin({
  key: 'backgroundColor',
});
export const BaseFontColorPlugin = definePlugin({ key: 'color' });
export const BaseFontFamilyPlugin = definePlugin({ key: 'fontFamily' });
export const BaseFontSizePlugin = definePlugin({ key: 'fontSize' });
export const BaseFormattingPlugin = definePlugin({ key: 'formatting' });
export const BaseIndentPlugin = definePlugin({ key: 'indent' });
export const BaseKbdPlugin = definePlugin({ key: 'kbd' });
export const BaseLineHeightPlugin = definePlugin({ key: 'lineHeight' });
export const BaseListPlugin = _defineCorePlugin({
  dom: {
    element: (el: ElementNode) => ({
      attrs: {
        'data-list-type':
          typeof el.listType === 'string' ? el.listType : 'disc',
      },
      tag: 'li',
    }),
  },
  key: 'list',
  node: { type: 'list' },
});
export const BasePageFlowPlugin = definePlugin({ key: 'pageFlow' });
export const BaseParagraphBorderPlugin = definePlugin({
  key: 'paragraphBorder',
});
export const BaseParagraphShadingPlugin = definePlugin({
  key: 'paragraphShading',
});
export const BaseScriptPlugin = definePlugin({ key: 'script' });
export const BaseTextAlignPlugin = definePlugin({ key: 'textAlign' });
export const SingleBlockPlugin = definePlugin({ key: 'singleBlock' });
export const SingleLinePlugin = definePlugin({ key: 'singleLine' });
export const TrailingBlockPlugin = definePlugin({ key: 'trailingBlock' });

export interface CodeHighlightLowlight {
  readonly highlight: (
    lang: string,
    code: string
  ) => {
    readonly children: readonly any[];
  };
  readonly registered: (lang: string) => boolean;
}

export interface CodeHighlightPluginState {
  readonly defaultLanguage?: string | null;
  readonly lowlight: CodeHighlightLowlight | null;
}

const makeRule = (match: RegExp): BaseInputRule => ({
  match,
  run: () => false,
});

export const BoldRules = Object.freeze({
  markdown: (opts?: { readonly variant?: '*' | '_' }) =>
    makeRule(opts?.variant === '_' ? /__([^_]+)__$/ : /\*\*([^*]+)\*\*$/),
});
export const ItalicRules = Object.freeze({
  markdown: (opts?: { readonly variant?: '*' | '_' }) =>
    makeRule(opts?.variant === '_' ? /_([^_]+)_$/ : /\*([^*]+)\*$/),
});
export const CodeRules = Object.freeze({
  markdown: () => makeRule(/`([^`]+)`$/),
});
export const StrikethroughRules = Object.freeze({
  markdown: () => makeRule(/~~([^~]+)~~$/),
});
export const HighlightRules = Object.freeze({
  markdown: (_opts?: { readonly variant?: string }) =>
    makeRule(/[=]=([^=]+)==$/),
});
export const ScriptRules = Object.freeze({
  markdown: (opts?: { readonly value?: ScriptValue }) =>
    makeRule(opts?.value === 'sup' ? /\^([^^]+)\^$/ : /~([^~]+)~$/),
});
export const MarkComboRules = Object.freeze({
  markdown: (_opts?: { readonly variant?: string }) =>
    makeRule(/\*\*\*([^*]+)\*\*\*$/),
});
export const HeadingRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) => makeRule(/^(#{1,6})\s$/),
});
export const BlockquoteRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) => makeRule(/^>\s$/),
});
export const HorizontalRuleRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) =>
    makeRule(/^(?:---|___|\*\*\*)$/),
});
export const CodeBlockRules = Object.freeze({
  autoImage: (_opts?: Record<string, unknown>) =>
    makeRule(/^!\[([^\]]*)\]\(([^)]+)\)$/),
  markdown: (_opts?: Record<string, unknown>) =>
    makeRule(/^```([a-z0-9_-]*)\s$/i),
});
export const BulletedListRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) => makeRule(/^[-*+]\s$/),
});
export const OrderedListRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) => makeRule(/^\d+\.\s$/),
});
export const TaskListRules = Object.freeze({
  markdown: (_opts?: Record<string, unknown>) => makeRule(/^\[[ xX]\]\s$/),
});
export const LinkRules = Object.freeze({
  autolink: (_opts?: Record<string, unknown>) => makeRule(/https?:\/\/\S+$/),
  markdown: (_opts?: Record<string, unknown>) =>
    makeRule(/\[([^\]]+)\]\(([^)]+)\)$/),
});

export function isDefined<T>(value: T | null | undefined): value is T {
  return value !== undefined && value !== null;
}

export function isUrl(value: string): boolean {
  return sanitizeInterchangeUrl(value) !== null;
}

export function getLinkHref(
  url: string | null | undefined,
  _options?: Record<string, unknown>
): string | undefined {
  if (!url) return undefined;
  return sanitizeInterchangeUrl(url) ?? undefined;
}

export const linkUrlValidation = Object.assign(
  (url: unknown): boolean => typeof url === 'string' && isUrl(url),
  {
    validate: (url: unknown): boolean => typeof url === 'string' && isUrl(url),
  }
);

export function isValidBookmarkSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug);
}

export function normalizeBookmarkSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function isParagraphBorder(value: unknown): value is ParagraphBorder {
  return typeof value === 'object' && value !== null;
}

export function normalizeParagraphBorder(
  value: unknown
): ParagraphBorder | undefined {
  if (!isParagraphBorder(value)) return undefined;
  return {
    ...(typeof value.color === 'string' ? { color: value.color } : {}),
    ...(typeof value.style === 'string' ? { style: value.style } : {}),
    ...(typeof value.width === 'number' && Number.isFinite(value.width)
      ? { width: Math.max(0, value.width) }
      : {}),
  };
}

export function isParagraphShading(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function normalizeParagraphTabStops(
  stops: unknown
): readonly ParagraphTabStop[] {
  if (!Array.isArray(stops)) return [];
  return [...(stops as readonly ParagraphTabStop[])]
    .filter((s) => s && Number.isFinite(s.positionPx) && s.positionPx >= 0)
    .sort((a, b) => a.positionPx - b.positionPx);
}

export function isPersistedDocument(
  value: unknown
): value is PersistedDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { children?: unknown }).children) &&
    typeof (value as { version?: unknown }).version === 'number'
  );
}

export function serializePlainText(
  nodes: DocumentValue | readonly Descendant[],
  options?: PlainTextDocumentOptions
): string {
  const list = Array.isArray(nodes) ? nodes : (nodes as DocumentValue).children;
  const sep = options?.blockSeparator ?? '\n';
  return list.map((n) => getPlainText([n])).join(sep);
}

export function canonicalDocumentDigest(doc: DocumentValue): string {
  const str = JSON.stringify(doc);
  let hash = 2_166_136_261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function defineStateField<T>(
  spec: EditorStateField<T>
): EditorStateField<T> {
  return Object.freeze(spec);
}

export function defineIndex<T, TArg = any>(
  name: string,
  spec: {
    readonly compute?: (
      ctx: {
        readonly index: (idx: any, arg?: any) => any;
        readonly nodes: import('../../core').ReadNodesHelper;
        readonly roots: () => ReadonlyArray<{
          readonly owners: readonly any[];
          readonly root: string;
        }>;
        readonly value: () => {
          readonly children: readonly ElementNode[];
          readonly meta?: DocumentValue['meta'];
          readonly records?: DocumentValue['records'];
          readonly roots?: DocumentValue['roots'];
          readonly [key: string]: unknown;
        };
      },
      key: TArg
    ) => T;
    readonly equals?: (a: T, b: T) => boolean;
    readonly keyed?: boolean | ((ctx: any, key: any) => any);
    readonly [key: string]: unknown;
  }
) {
  return Object.freeze({ ...spec, name });
}

export function defineEffect<TPayload = unknown>(name: string) {
  return Object.freeze({ name, __payload: undefined as unknown as TPayload });
}

export function defineCommand<TFn extends (...args: never[]) => unknown>(
  fn: TFn
): TFn;
export function defineCommand<TInput = any, TEditor = Editor>(
  name: string,
  spec: {
    readonly build: (ctx: {
      readonly editor: TEditor;
      readonly input: TInput;
      readonly state: {
        readonly nodes: import('../../core').ReadNodesHelper;
        readonly selection: any;
        readonly transaction: (
          fn: (tx: import('../../core').Transaction) => void
        ) => any;
        readonly [key: string]: unknown;
      };
      readonly [key: string]: unknown;
    }) => any;
    readonly [key: string]: unknown;
  }
): {
  readonly name: string;
  readonly spec: any;
  readonly [key: string]: unknown;
};
export function defineCommand(fnOrName: any, spec?: any): any {
  if (typeof fnOrName === 'string') {
    return Object.freeze({ name: fnOrName, spec });
  }
  return fnOrName;
}

export function defineInputRule<TMatch = any>(
  ruleOrName: string | BaseInputRule<TMatch>,
  maybeRule?: BaseInputRule<TMatch>
): BaseInputRule<TMatch>;
export function defineInputRule<TMatch = any>(
  plugin: { readonly key: string },
  rule: {
    readonly apply?: (
      ctx: {
        readonly editor: Editor;
        readonly tx: import('../../core').Transaction;
      },
      match: TMatch
    ) => any;
    readonly followUp?: (
      ctx: {
        readonly editor: Editor;
        readonly tx: import('../../core').Transaction;
      },
      match: TMatch
    ) => any;
    readonly resolve?: (
      context: InsertDataInputRuleReadContext
    ) => TMatch | undefined;
    readonly [key: string]: unknown;
  }
): BaseInputRule<TMatch>;
export function defineInputRule<TMatch = any>(
  ruleOrName: any,
  maybeRule?: any
): BaseInputRule<TMatch> {
  if (typeof ruleOrName === 'string') {
    return Object.freeze({ ...maybeRule, name: ruleOrName });
  }
  if (maybeRule !== undefined) {
    return Object.freeze({ ...maybeRule, plugin: ruleOrName });
  }
  return Object.freeze(ruleOrName);
}

export function createTextSubstitutionInputRule(
  matchOrOptions:
    | RegExp
    | {
        readonly from?: string;
        readonly match?: RegExp;
        readonly replace?: string;
        readonly to?: string;
        readonly [key: string]: unknown;
      },
  replacementArg?: string
): BaseInputRule {
  const match =
    matchOrOptions instanceof RegExp
      ? matchOrOptions
      : (matchOrOptions.match ?? new RegExp(matchOrOptions.from ?? '$^'));
  const replacement =
    replacementArg ??
    (matchOrOptions instanceof RegExp
      ? ''
      : (matchOrOptions.replace ?? matchOrOptions.to ?? ''));
  return {
    match,
    run: (editor, m, point) => {
      const len = m[0].length;
      const start = Math.max(0, point.offset - len);
      editor.tx((tx) => {
        tx.deleteText(point.path, start, len);
        tx.insertText(point.path, start, replacement);
      });
      return true;
    },
  };
}

export function matchDelimitedInline(
  textOrContext: string | InsertDataInputRuleReadContext,
  delimiterOrOptions: string | Record<string, unknown>
): {
  readonly content: string;
  readonly deleteRange: Range;
  readonly end: number;
  readonly start: number;
  readonly [key: string]: unknown;
} | null {
  const text =
    typeof textOrContext === 'string' ? textOrContext : textOrContext.text;
  const delimiter =
    typeof delimiterOrOptions === 'string'
      ? delimiterOrOptions
      : typeof delimiterOrOptions.delimiter === 'string'
        ? delimiterOrOptions.delimiter
        : typeof delimiterOrOptions.trigger === 'string'
          ? delimiterOrOptions.trigger
          : ':';
  const endIdx = text.lastIndexOf(delimiter);
  if (endIdx <= 0) return null;
  const startIdx = text.lastIndexOf(delimiter, endIdx - delimiter.length);
  if (startIdx === -1) return null;
  const path =
    typeof textOrContext === 'string' ? [0, 0] : textOrContext.point.path;
  return {
    content: text.slice(startIdx + delimiter.length, endIdx),
    deleteRange: {
      anchor: { offset: startIdx, path },
      focus: { offset: endIdx + delimiter.length, path },
    },
    end: endIdx + delimiter.length,
    start: startIdx,
  };
}

export function defineRecordSet(
  key: string,
  spec: Record<string, unknown> = {}
) {
  return Object.freeze({ key, name: key, spec });
}

export const editorCommands = Object.assign(
  <T extends Record<string, unknown>>(cmds: T): T => cmds,
  {
    addMark: 'addMark',
    delete: 'delete',
    deleteSlice: 'deleteSlice',
    insertBreak: 'insertBreak',
    insertNodes: 'insertNodes',
    insertText: 'insertText',
    removeMark: 'removeMark',
    removeNodes: 'removeNodes',
    replaceSlice: 'replaceSlice',
    select: 'select',
    setNodes: 'setNodes',
    splitNodes: 'splitNodes',
    toggleMark: 'toggleMark',
    unwrapNodes: 'unwrapNodes',
    wrapNodes: 'wrapNodes',
  } as Record<string, unknown>
);

export const editorReads = Object.assign(
  <T extends Record<string, unknown>>(reads: T): T => reads,
  {
    slice: 'slice' as any,
  }
);

export function getEditorRuntimeOwner(editor: Editor): Editor {
  return editor;
}

export function setEditorReadOnly(_editor: Editor, _readOnly: boolean): void {}

export function setEditorViewing(_editor: Editor, _viewing: boolean): void {}

export function createEditorView(
  editor: Editor,
  options?: EditorViewOptions
): Editor & {
  readonly destroy: () => void;
  readonly editor: Editor;
  readonly options: EditorViewOptions;
} {
  return Object.assign(Object.create(editor), editor, {
    destroy: () => {},
    editor,
    options: options ?? {},
  });
}

export function createBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch {
  if (typeof editorOrId === 'string') {
    return {
      destroy: () => {},
      id: editorOrId,
      value: (valueOrOptions as DocumentValue) ?? { children: [] },
    };
  }
  return {
    destroy: () => {},
    id: `branch_${editorOrId.id}`,
    value: editorOrId.read.value(),
  };
}

export function openSpeculativeLane(
  editor: Editor,
  idOrOptions: string | Record<string, unknown> = 'speculative'
): SpeculativeLane {
  const initial = editor.read.value();
  const id =
    typeof idOrOptions === 'string'
      ? idOrOptions
      : typeof idOrOptions.id === 'string'
        ? idOrOptions.id
        : 'speculative';
  let hypothesisTail =
    typeof idOrOptions === 'object' &&
    typeof idOrOptions.hypothesisTail === 'string'
      ? idOrOptions.hypothesisTail
      : '';
  let active = true;
  return {
    abort: () => {
      active = false;
    },
    commit: () => {
      active = false;
      return true;
    },
    revise: (nextTail?: string | Record<string, unknown>) => {
      if (typeof nextTail === 'string') hypothesisTail = nextTail;
      else if (nextTail && typeof nextTail.hypothesisTail === 'string') {
        ({ hypothesisTail } = nextTail);
      }
    },
    snapshot: () => ({
      active,
      hypothesisTail,
      id,
      status: active ? 'active' : 'closed',
      value: initial,
    }),
  };
}

export function createSpeculativeDecorationSource<TWidget = any, TTail = any>(
  laneOrOptions:
    | SpeculativeLane
    | {
        readonly filter?: (snapshot: SpeculativeLaneSnapshot) => boolean;
        readonly id?: string;
        readonly render?: (snapshot: SpeculativeLaneSnapshot<TTail>) => TWidget;
        readonly [key: string]: unknown;
      }
): DecorationSource {
  const fn = () => [];
  return Object.assign(fn, {
    getDecorations: () =>
      'snapshot' in laneOrOptions &&
      typeof laneOrOptions.snapshot === 'function'
        ? laneOrOptions.snapshot().active
          ? []
          : []
        : [],
    observe: () => () => {},
    read: () => [],
  });
}

export function captureTextQuoteAnchor(editor: Editor, range: Range) {
  const base = captureTextQuoteAnchorInNodes(editor.read.children(), range);
  if (!base) return null;
  return {
    ...base,
    quote: {
      exact: base.exact ?? '',
      prefix: base.prefix,
      suffix: base.suffix,
    },
  };
}

export type RelocatedTextQuoteAnchor =
  | {
      readonly confidence?: number;
      readonly match?: 'exact' | 'fuzzy';
      readonly range: Range;
      readonly status: 'exact' | 'fuzzy';
    }
  | {
      readonly confidence?: number;
      readonly range?: undefined;
      readonly status: 'orphaned';
    };

export function relocateTextQuoteAnchor(
  editor: Editor,
  anchor: TextQuoteAnchor,
  _options?: Record<string, unknown>
): RelocatedTextQuoteAnchor {
  const res = relocateTextQuoteAnchorInNodes(editor.read.children(), anchor);
  if (res.status === 'found' || res.status === 'exact') {
    return {
      confidence: res.confidence,
      match: 'exact',
      range: res.range,
      status: 'exact',
    };
  }
  if (res.status === 'fuzzy' && res.range) {
    return {
      confidence: res.confidence,
      match: 'fuzzy',
      range: res.range,
      status: 'fuzzy',
    };
  }
  return { status: 'orphaned' };
}

export const revealTarget = Object.assign(
  (_editor: Editor, _target: unknown): boolean => true,
  {
    of: (handler: (viewEditor: Editor, target: any) => boolean | void) =>
      handler,
  }
);

export const target = Object.assign(<T>(value: T): T => value, {
  all: () => Object.freeze({ kind: 'all' as const }),
  and: (...targets: readonly any[]) =>
    Object.freeze({ kind: 'and' as const, targets: [...targets] }),
  group: (name: string) =>
    Object.freeze({ group: name, kind: 'group' as const }),
  not: (inner: any) => Object.freeze({ inner, kind: 'not' as const }),
  or: (...targets: readonly any[]) =>
    Object.freeze({ kind: 'or' as const, targets: [...targets] }),
  parent: (inner: any) => Object.freeze({ inner, kind: 'parent' as const }),
  types: (types: readonly string[]) =>
    Object.freeze({ kind: 'types' as const, types: [...types] }),
});

export function transferVeto(reason: string) {
  return Object.freeze({ allow: false as const, reason });
}

export function locateAt(index: number, ..._keys: string[]) {
  return Object.freeze({ index });
}

export function txLocate<TFn extends (...args: never[]) => unknown>(
  _locator: unknown,
  fn: TFn
): TFn {
  return fn;
}

export interface PropertyFieldOptions {
  readonly default?: any;
  readonly omitDefault?: boolean;
  readonly required?: boolean;
  readonly validate?: (value: unknown) => boolean;
  readonly validationVersion?: number;
  readonly [key: string]: unknown;
}

export const property = Object.freeze({
  array: <T = any>(
    opts?: PropertyFieldOptions | ((v: unknown) => boolean)
  ) => ({
    __valueType: undefined as unknown as readonly T[],
    kind: 'array' as const,
    opts,
  }),
  boolean: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) => ({
    __valueType: undefined as unknown as boolean,
    kind: 'boolean' as const,
    opts,
  }),
  enum: <const TValues extends readonly string[]>(
    values: TValues,
    opts?: PropertyFieldOptions
  ) => ({
    ...opts,
    __valueType: undefined as unknown as TValues[number],
    kind: 'enum' as const,
    values,
  }),
  json: <T = any>(
    opts?:
      | {
          readonly default?: T;
          readonly omitDefault?: boolean;
          readonly required?: boolean;
          readonly validate?:
            | ((value: unknown) => value is T)
            | ((value: unknown) => boolean);
          readonly validationVersion?: number;
          readonly [key: string]: unknown;
        }
      | ((v: unknown) => v is T)
      | ((v: unknown) => boolean)
  ) => ({
    __valueType: undefined as unknown as T,
    kind: 'json' as const,
    opts,
  }),
  number: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) => ({
    __valueType: undefined as unknown as number,
    kind: 'number' as const,
    opts,
  }),
  object: <T = Record<string, unknown>>(
    opts?: PropertyFieldOptions | ((v: unknown) => boolean)
  ) => ({
    __valueType: undefined as unknown as T,
    kind: 'object' as const,
    opts,
  }),
  string: (opts?: PropertyFieldOptions | ((v: unknown) => boolean)) => ({
    __valueType: undefined as unknown as string,
    kind: 'string' as const,
    opts,
  }),
});

export const schema = Object.freeze({
  content: Object.freeze({
    all: (...args: unknown[]) => ({ args, kind: 'all' as const }),
    any: (...args: unknown[]) => ({ args, kind: 'any' as const }),
    choice: (...args: unknown[]) => ({ args, kind: 'choice' as const }),
    element: (...args: unknown[]) => ({ args, kind: 'element' as const }),
    not: (...args: unknown[]) => ({ args, kind: 'not' as const }),
    optional: (...args: unknown[]) => ({ args, kind: 'optional' as const }),
    prefix: (...args: unknown[]) => ({ args, kind: 'prefix' as const }),
    repeat: (...args: unknown[]) => ({ args, kind: 'repeat' as const }),
    sequence: (...args: unknown[]) => ({ args, kind: 'sequence' as const }),
    types: (...args: unknown[]) => ({ args, kind: 'types' as const }),
  }),
  element: Object.freeze({
    block: (...args: unknown[]) => ({ args, kind: 'block' as const }),
    inline: (...args: unknown[]) => ({ args, kind: 'inline' as const }),
    textBlock: (...args: unknown[]) => ({ args, kind: 'textBlock' as const }),
    void: (...args: unknown[]) => ({ args, kind: 'void' as const }),
  }),
  elementProperty: (...args: unknown[]) => ({
    args,
    kind: 'elementProperty' as const,
  }),
});
