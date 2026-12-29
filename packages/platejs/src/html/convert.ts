import {
  AuthoredPolicyPort,
  type CompiledPlugins,
  type CompiledSchema,
  type Descendant,
  type DocumentValue,
  dropRefusedProperties,
  type Editor,
  isElementNode,
} from '../core';
import { getOrInit, isObj } from '../core/plugin-utils';
import type { ContentSlice } from '../core/public';
import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../interchange/authored-projection.internal';
import {
  assertOptionsObject,
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  partitionErrorFirstDiagnostics,
  resolveFormatProjection,
  resolveLossPolicy,
} from '../interchange/conversion-laws';
import { MAX_NODES, TooManyNodesError } from './engine/builder';
import { tagOf } from './engine/read';
import { createStyleReader, isRawSpace } from './html-parse.rules.internal';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';
import type { HtmlLoss } from './properties';
import {
  type HtmlCodecs,
  resolveCodecs,
  resolveCompiledPlugins,
  resolveSchema,
} from './registry';
import { type HtmlContent, readHtmlContent } from './rules';
import {
  HtmlLimitError,
  type HtmlKind,
  type HtmlTreeReader,
  readHtmlRoot,
} from './tree';
import type {
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlErrorDiagnostic,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlWarningDiagnostic,
} from './types';
import { writeHtml } from './write';

type Failure = Readonly<{
  diagnostics: readonly [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];
  ok: false;
}>;
type HtmlReadResult =
  | Failure
  | Readonly<{
      /** Nothing when the HTML only repeats the text beside it on the clipboard. */
      content: HtmlContent | null;
      diagnostics: readonly HtmlWarningDiagnostic[];
      ok: true;
    }>;
type HtmlReadOptions = HtmlParseOptions &
  Readonly<{
    clipboard?: Pick<DataTransfer, 'getData' | 'types'>;
    compiledPlugins?: CompiledPlugins;
    editor?: Editor;
    read: HtmlTreeReader;
    recovery?: boolean;
    skipMaxBytes?: boolean;
  }>;

type SerializeOptions = HtmlSerializeOptions &
  Readonly<{
    compiledPlugins?: CompiledPlugins;
    editor?: Editor;
    includeEditorAttrs?: boolean;
  }>;

const isWarning = (
  diagnostic: HtmlDiagnostic
): diagnostic is HtmlWarningDiagnostic => diagnostic.severity === 'warning';

const PAGE = /^\s*(?:<!doctype\s+html[^>]*>\s*)?<html\b/i;

const lossDiagnostic = (
  { action = 'dropped', attribute, kind, message, owner, path, tag }: HtmlLoss,
  lossPolicy: 'allow' | 'reject'
): HtmlDiagnostic => {
  const place = {
    kind: 'tree',
    path: path ?? [],
    ...(attribute && { attribute }),
    ...(tag && { tag }),
  } as const;
  const own = {
    action,
    code: 'html-unsupported-content',
    impact: 'lossy',
    kind,
    message,
    owner,
    phase: 'parse',
    ...((tag || attribute) && { source: place }),
  } as const;
  return lossPolicy === 'reject' && kind === 'element'
    ? { ...own, severity: 'error' }
    : { ...own, severity: 'warning' };
};

/** Finds the place of elements in the page, as it is at the first question. */
const createPlaces = (root: Element) => {
  let places: Map<Node, number> | undefined;
  const count = (parent: Node, into: Map<Node, number>): Map<Node, number> => {
    let index = 0;
    for (let kid = parent.firstChild; kid; kid = kid.nextSibling) {
      into.set(kid, index);
      index += 1;
      if (kid.firstChild) count(kid, into);
    }
    return into;
  };
  return (element: Element): number[] | undefined => {
    places ??= count(root, new Map());
    const path: number[] = [];
    let at: Node | null = element;
    while (at && at !== root) {
      path.push(places.get(at) ?? 0);
      at = at.parentNode;
    }
    return at ? path.toReversed() : undefined;
  };
};

/** Lets plugins change the page before it is read. Each function runs once. */
const prepare = (
  codecs: HtmlCodecs,
  root: Element,
  report: (loss: HtmlLoss) => void
): boolean => {
  const seen = new Set<unknown>();
  const placeOf = createPlaces(root);
  for (const { key, prepareDocument } of codecs.all) {
    if (!prepareDocument || seen.has(prepareDocument)) continue;
    seen.add(prepareDocument);
    try {
      prepareDocument({
        document: root.ownerDocument,
        has: (name) => codecs.known.has(name),
        report: ({ element, ...loss }) =>
          report({
            ...loss,
            owner: key,
            ...(element && { path: placeOf(element), tag: tagOf(element) }),
          }),
      });
    } catch {
      continue;
    }
  }
  return seen.size > 0;
};

/** Drops what loading the content would refuse, such as the indent of a quote that can have none. */
const fitContent = (
  { nodes, roots, ...rest }: HtmlContent,
  schema: CompiledSchema,
  isSlice: boolean,
  report: (diagnostic: HtmlDiagnostic) => void
): HtmlContent => {
  const fitting = new Set<string>();
  const path: number[] = [];
  const valued = new Map<string, Map<string, boolean>>();
  let root = 'main';
  /** Names all that the schema looks at in a node, or nothing when a value has no short name. */
  const lookOf = (node: Descendant, parent?: string): string | undefined => {
    const type = isElementNode(node) ? node.type : undefined;
    const own = getOrInit(valued, type ?? '', () => new Map());
    let look = `${parent} ${type}`;
    for (const key of Object.keys(node)) {
      if (key === 'children' || key === 'text' || key === 'type') continue;
      look += ` ${key}`;
      const hasRule = getOrInit(own, key, () =>
        Boolean(
          schema.property(
            type
              ? { key, placement: 'element', type }
              : { key, placement: 'text' }
          )
        )
      );
      if (!hasRule) continue;
      const value: unknown = Reflect.get(node, key);
      if (isObj(value)) return undefined;
      look += ` ${JSON.stringify(value)}`;
    }
    return look;
  };
  const fitNode = (node: Descendant, parent?: string): Descendant => {
    let fitted = node;
    if (Object.keys(node).length === 1) return node;
    const look = lookOf(node, parent);
    if (look === undefined || !fitting.has(look)) {
      const own = { ...node };
      dropRefusedProperties(schema, own, parent, (property) => {
        fitted = own;
        report({
          action: 'dropped',
          code: 'html-unsupported-content',
          impact: 'lossy',
          kind: 'attribute',
          message: `HTML omitted property "${property}" on "${isElementNode(node) ? node.type : 'text'}": the schema does not allow it.`,
          model: { path: [...path], property, root },
          owner: property,
          phase: 'parse',
          severity: 'warning',
        });
      });
      if (look !== undefined && fitted === node) fitting.add(look);
    }
    if (!isElementNode(node)) return fitted;
    const children = fitNodes(node.children, node.type);
    return fitted === node && children === node.children
      ? node
      : { ...fitted, children };
  };
  const fitNodes = (
    given: readonly Descendant[],
    parent?: string
  ): readonly Descendant[] => {
    let isSame = true;
    const fitted = given.map((node, index) => {
      path.push(index);
      const next = fitNode(node, parent);
      path.pop();
      isSame &&= next === node;
      return next;
    });
    return isSame ? given : fitted;
  };
  const top = fitNodes(nodes, isSlice ? undefined : 'root');
  const others: Record<string, readonly Descendant[]> = {};
  for (const [name, content] of Object.entries(roots)) {
    root = name;
    others[name] = fitNodes(content, 'root');
  }
  return { ...rest, nodes: top, roots: others };
};

/** Reads HTML from any source: a page, a fragment or the clipboard. */
export const readHtml = (
  source: string,
  kind: HtmlKind,
  options: HtmlReadOptions
): HtmlReadResult => {
  assertOptionsObject('HTML parse', options);
  const { clipboard, editor, limits } = options;
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const codecs = resolveCodecs(options);
  const isSlice = kind === 'slice';
  const tree = readHtmlRoot(
    source,
    isSlice && PAGE.test(source) ? 'document' : kind,
    {
      admitsMathml: codecs?.admitsMathml ?? false,
      allowUploadBlobs: Boolean(
        codecs?.known.has('upload') &&
        editor?.getPort(AuthoredPolicyPort)?.getView().intent !== 'propose'
      ),
      limits,
      lossPolicy,
      plainText:
        clipboard?.getData('text/html') === source
          ? clipboard.getData('text/plain')
          : undefined,
      read: options.read,
      recovery: options.recovery ?? false,
      skipMaxBytes: options.skipMaxBytes ?? false,
    }
  );
  if (!tree.ok) return tree;
  const { diagnostics, root } = tree;
  if (!root) return { content: null, diagnostics: [], ok: true };
  if (clipboard) prepareNotionClipboardHtml(root, clipboard);
  const report = (loss: HtmlLoss) => {
    diagnostics.push(lossDiagnostic(loss, lossPolicy));
  };
  if (codecs && prepare(codecs, root, report)) tree.sanitize();
  try {
    const read = readHtmlContent(root, {
      codecs,
      editor,
      isClipboard: clipboard !== undefined,
      isSlice,
      keepsSpaces:
        options.collapseWhitespace === false ||
        (!isSlice && isRawSpace(createStyleReader()(root), false)),
      report,
      source,
    });
    const schema = resolveSchema(options);
    const content = schema
      ? fitContent(read, schema, isSlice, (loss) => diagnostics.push(loss))
      : read;
    const errors = partitionErrorFirstDiagnostics(diagnostics);
    if (errors) return { diagnostics: errors, ok: false };
    return {
      content:
        content.nodes.length || content.hasLost || isSlice
          ? content
          : {
              ...content,
              nodes: [{ children: [{ text: '' }], type: 'paragraph' }],
            },
      diagnostics: diagnostics.filter(isWarning),
      ok: true,
    };
  } catch (error) {
    if (!(error instanceof TooManyNodesError)) throw error;
    const { diagnostic } = new HtmlLimitError(
      'maxNodes',
      MAX_NODES,
      MAX_NODES + 1
    );
    return { diagnostics: [diagnostic, ...diagnostics], ok: false };
  }
};

const rootsOf = ({ roots }: HtmlContent) =>
  Object.keys(roots).length ? { roots } : undefined;

/** The slice that pastes content. Text that stood in no block goes on in a line. */
export const toSlice = (content: HtmlContent): ContentSlice => {
  const { inlineOnly, nodes } = content;
  const [first] = nodes;
  return {
    content: inlineOnly && isElementNode(first) ? first.children : nodes,
    openEnd: 0,
    openStart: 0,
    ...rootsOf(content),
  };
};

export const parseHtmlDocument = (
  source: string,
  options: HtmlReadOptions
): HtmlDocumentParseResult => {
  const result = readHtml(source, 'document', options);
  if (!result.ok) return result;
  const { content, diagnostics } = result;
  return {
    diagnostics,
    document: {
      children: content?.nodes ?? [],
      ...(content && rootsOf(content)),
    },
    ok: true,
  };
};

export const parseHtmlSlice = (
  source: string,
  options: HtmlReadOptions
): HtmlSliceParseResult => {
  const result = readHtml(source, 'slice', options);
  if (!result.ok) return result;
  const { content, diagnostics } = result;
  return {
    diagnostics,
    ok: true,
    slice: content
      ? toSlice(content)
      : { content: [], openEnd: 0, openStart: 0 },
  };
};

/** `parseHtml` for one parser. */
export const parseHtmlWith = (
  source: string,
  options: HtmlParseOptions | undefined,
  own: Pick<HtmlReadOptions, 'read' | 'recovery'>
): HtmlDocumentParseResult => {
  assertOptionsObject('HTML parse', options, true);
  return parseHtmlDocument(source, {
    ...options,
    compiledPlugins: resolveCompiledPlugins(options?.plugins),
    ...own,
  });
};

const documentOf = (
  source: DocumentValue | readonly Descendant[]
): DocumentValue => ('children' in source ? source : { children: source });

/** Writes content as it is, without a word about what HTML cannot hold. */
export const toHtml = (
  source: DocumentValue | readonly Descendant[],
  options: SerializeOptions = {}
): string =>
  writeHtml(documentOf(source), {
    codecs: resolveCodecs(options),
    editor: options.editor,
    includeEditorAttrs: options.includeEditorAttrs,
    lossPolicy: 'allow',
    report: () => {},
  });

/** Writes a document, and reports what HTML cannot hold. */
export const serializeDocument = (
  source: DocumentValue | readonly Descendant[],
  options: SerializeOptions
): HtmlSerializeResult => {
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const projection = resolveFormatProjection(options.projection);
  const given = documentOf(source);
  if (!projection && hasPendingAuthoredDocument(given)) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const policy = options.editor?.getPort(AuthoredPolicyPort);
  const document = projection
    ? (policy?.project?.(given, projection) ??
      projectAuthoredDocument(given, { projection }).document)
    : given;
  const diagnostics: HtmlDiagnostic[] = [];
  const data = writeHtml(document, {
    codecs: resolveCodecs(options),
    editor: options.editor,
    includeEditorAttrs: options.includeEditorAttrs,
    lossPolicy,
    report: (diagnostic) => diagnostics.push(diagnostic),
  });
  const errors = partitionErrorFirstDiagnostics(diagnostics);
  if (errors) return { diagnostics: errors, ok: false };
  const lost = Object.keys(document.meta ?? {}).map(
    (key): HtmlWarningDiagnostic => ({
      code: 'html-unsupported-metadata',
      impact: 'lossy',
      key,
      message: 'HTML omits document metadata.',
      severity: 'warning',
    })
  );
  return {
    data,
    diagnostics: [...diagnostics.filter(isWarning), ...lost],
    ok: true,
  };
};

/** Serializes a document value or node list into an HTML string. */
export const serializeNodesToHtml = (
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions & { readonly includeEditorAttrs?: boolean }
): string =>
  toHtml(source, {
    ...options,
    compiledPlugins: resolveCompiledPlugins(options?.plugins),
  });

/** Serialize a Plate document or node list into semantic HTML. */
export const serializeHtml = (
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions & { readonly includeEditorAttrs?: boolean }
): HtmlSerializeResult => {
  assertOptionsObject('HTML serialize', options, true);
  return serializeDocument(source, {
    ...options,
    compiledPlugins: resolveCompiledPlugins(options?.plugins),
  });
};
