import type {
  MdxJsxAttribute,
  MdxJsxFlowElement,
  MdxJsxTextElement,
  PhrasingContent,
  RootContent,
  UnistNode,
} from '../mdast';
import type {
  Descendant,
  EditorDocumentValue,
  EditorJsonValue,
  PluginFormatModelView,
  PluginFormatRegistry,
  RootKey,
} from './coreCompat';

type MarkdownTagNode = MdxJsxFlowElement | MdxJsxTextElement;

const MARKDOWN_REFUSAL_SYMBOL = Symbol('platejs.markdown.refusal');

export type MarkdownRefusal = Readonly<{
  [MARKDOWN_REFUSAL_SYMBOL]: string;
}>;

type MarkdownTagAttributeView = Readonly<{
  attributes: Readonly<Record<string, string | true>>;
  properties: Readonly<Record<string, unknown>>;
}>;

export type MarkdownMarks = Readonly<
  Record<string, EditorJsonValue | undefined>
>;

export type MarkdownMarkWrapper =
  | Readonly<{ type: 'delete' }>
  | Readonly<{ type: 'emphasis' }>
  | Readonly<{
      attributes?: readonly MdxJsxAttribute[];
      name: string;
      type: 'mdxJsxTextElement';
    }>
  | Readonly<{ type: 'strong' }>;

export type MarkdownMappingDiagnosticInput = Readonly<{
  action: 'dropped' | 'replaced' | 'unwrapped';
  impact?: 'lossless' | 'lossy';
  kind?: 'element' | 'mark' | 'property';
  message: string;
  nodeType: string;
}>;

export type MarkdownOmittedPropertyInput = Readonly<{
  key: string;
  message: string;
  reason?: 'invalid' | 'unsupported';
}>;

type PluginFormatContext = Readonly<{
  pluginState: unknown;
  registry: PluginFormatRegistry;
  report: (
    diagnostic: MarkdownMappingDiagnosticInput | MarkdownOmittedPropertyInput
  ) => void;
  schema: PluginFormatModelView;
}>;

export type MarkdownDecodeContext<TNode extends UnistNode = UnistNode> =
  PluginFormatContext &
    Readonly<{
      caption: (
        children: readonly Descendant[]
      ) => readonly Descendant[] | null;
      decode: (
        nodes: readonly RootContent[],
        marks?: MarkdownMarks
      ) => Descendant[];
      decodeLine: (
        children: readonly PhrasingContent[],
        marks?: MarkdownMarks
      ) => Descendant[];
      isBlock: (node: Descendant) => boolean;
      isInline: (node: Descendant) => boolean;
      marks: MarkdownMarks;
      node: TNode;
      readTagAttributes: (tag?: MarkdownTagNode) => MarkdownTagAttributeView;
      refuse: (message: string) => MarkdownRefusal;
    }>;

export type MarkdownEncodeContext<TNode extends Descendant = Descendant> =
  PluginFormatContext &
    Readonly<{
      contentRoot: (slot: string) => readonly Descendant[];
      document: EditorDocumentValue;
      encode: (
        nodes: readonly Descendant[],
        options?: Readonly<{
          flow?: boolean;
          phrasing?: boolean;
          tableCell?: boolean;
        }>
      ) => RootContent[];
      encodeAttributes: (
        properties: Readonly<Record<string, unknown>>
      ) => MdxJsxAttribute[];
      encodeFlow: (nodes: readonly Descendant[]) => RootContent[];
      encodeLine: (nodes: readonly Descendant[]) => PhrasingContent[];
      encodeNodeAttributes: (omit?: readonly string[]) => MdxJsxAttribute[];
      encodePhrasing: (nodes: readonly Descendant[]) => PhrasingContent[];
      isBlock: (node: Descendant) => boolean;
      isInline: (node: Descendant) => boolean;
      node: TNode;
      path: readonly number[];
      preserve: (...keys: readonly string[]) => void;
      readPlainInline: (nodes: readonly Descendant[]) => string | null;
      refuse: (message: string) => MarkdownRefusal;
      root: RootKey;
    }>;

export type MarkdownNodeMapping = Readonly<{
  accept?: (ctx: MarkdownDecodeContext<any>) => boolean;
  attributes?: Readonly<Record<string, string>>;
  decode?: (
    ctx: MarkdownDecodeContext<any>
  ) =>
    | Descendant
    | readonly Descendant[]
    | MarkdownMarks
    | MarkdownRefusal
    | null
    | undefined;
  encode?: (
    ctx: MarkdownEncodeContext<any>
  ) =>
    | RootContent
    | readonly RootContent[]
    | MarkdownMarkWrapper
    | MarkdownRefusal
    | null
    | undefined;
  encodeMark?: (
    ctx: PluginFormatContext &
      Readonly<{
        key: string;
        value: EditorJsonValue;
      }>
  ) => MarkdownMarkWrapper | MarkdownRefusal | null | undefined;
  match?: (ctx: MarkdownEncodeContext<any>) => boolean;
  nestedTags?: readonly string[];
  node?: string;
  priority?: number;
  style?: string;
  tag?: string;
  tagKind?: 'flow' | 'text';
  value?: EditorJsonValue;
  wrap?: (
    ctx: MarkdownEncodeContext<any> & Readonly<{ value: unknown }>
  ) => MarkdownMarkWrapper | MarkdownRefusal | undefined;
}>;

export type MarkdownMappingContribution = Readonly<{
  declaration: MarkdownNodeMapping;
  ownedPropertyKeys: readonly string[];
  owner: string;
  ownerPlugin: string;
  targetKey: string | null;
  targetKind: 'element' | 'mark' | 'none';
  targetPlugin: string;
  targetType: string | null;
}>;
