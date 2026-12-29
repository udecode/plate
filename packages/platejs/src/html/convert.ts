import * as C from '../core';
import type { ContentSlice } from '../core/public';
import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../interchange/authored-projection.internal';
import * as CL from '../interchange/conversion-laws';
import { MAX_NODES, TooManyNodesError } from './engine/builder';
import { tagOf } from './engine/read';
import { type HtmlCodecs, resolveCodecs, resolveSchema } from './registry';
import { type HtmlContent, type HtmlLoss, readHtmlContent } from './rules';
import { createStyleReader, isRawSpace } from './style';
import {
  HtmlLimitError,
  type HtmlKind,
  type HtmlTreeReader,
  prepareNotionClipboardHtml,
  readHtmlRoot,
} from './tree';
import type * as T from './types';
import { writeHtml } from './write';

type HtmlReadResult =
  | Readonly<{
      diagnostics: readonly [T.HtmlErrorDiagnostic, ...T.HtmlDiagnostic[]];
      ok: false;
    }>
  | Readonly<{
      content: HtmlContent | null;
      diagnostics: readonly T.HtmlWarningDiagnostic[];
      ok: true;
    }>;
type HtmlReadOptions = T.HtmlParseOptions &
  Readonly<{
    clipboard?: Pick<DataTransfer, 'getData' | 'types'>;
    compiledPlugins?: C.CompiledPlugins;
    editor?: C.Editor;
    read: HtmlTreeReader;
    recovery?: boolean;
    skipMaxBytes?: boolean;
  }>;
type SerializeOptions = T.HtmlSerializeOptions &
  Readonly<{ compiledPlugins?: C.CompiledPlugins; editor?: C.Editor }>;

const isWarning = (d: T.HtmlDiagnostic): d is T.HtmlWarningDiagnostic =>
  d.severity === 'warning';
const PAGE = /^\s*(?:<!doctype\s+html[^>]*>\s*)?<html\b/i;

const lossDiag = (
  { action = 'dropped', attribute, kind, message, owner, path, tag }: HtmlLoss,
  lp: 'allow' | 'reject'
): T.HtmlDiagnostic => ({
  action,
  code: 'html-unsupported-content',
  impact: 'lossy',
  kind,
  message,
  owner,
  phase: 'parse',
  severity: lp === 'reject' && kind === 'element' ? 'error' : 'warning',
  ...((tag || attribute) && {
    source: {
      kind: 'tree',
      path: path ?? [],
      ...(attribute && { attribute }),
      ...(tag && { tag }),
    } as const,
  }),
});

const prepare = (
  codecs: HtmlCodecs,
  root: Element,
  report: (loss: HtmlLoss) => void
): boolean => {
  const seen = new Set<unknown>();
  const placeOf = (el: Element): number[] => {
    const path: number[] = [];
    for (let at: Node | null = el; at && at !== root; at = at.parentNode) {
      let idx = 0;
      for (let p = at.previousSibling; p; p = p.previousSibling) idx += 1;
      path.push(idx);
    }
    return path.toReversed();
  };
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
      /* ignore */
    }
  }
  return seen.size > 0;
};

const fitContent = (
  { nodes, roots, ...rest }: HtmlContent,
  schema: C.CompiledSchema,
  isSlice: boolean,
  report: (d: T.HtmlDiagnostic) => void
): HtmlContent => {
  let root = 'main';
  const fitNodes = (
    given: readonly C.Descendant[],
    parent?: string,
    path: number[] = []
  ): readonly C.Descendant[] =>
    given.map((node, i) => {
      const nextPath = [...path, i];
      let fitted = node;
      if (Object.keys(node).length > 1) {
        const own = { ...node };
        C.dropRefusedProperties(schema, own, parent, (property) => {
          fitted = own;
          report({
            action: 'dropped',
            code: 'html-unsupported-content',
            impact: 'lossy',
            kind: 'attribute',
            message: `HTML omitted property "${property}" on "${C.isElementNode(node) ? node.type : 'text'}": the schema does not allow it.`,
            model: { path: nextPath, property, root },
            owner: property,
            phase: 'parse',
            severity: 'warning',
          });
        });
      }
      if (!C.isElementNode(node)) return fitted;
      const children = fitNodes(node.children, node.type, nextPath);
      return fitted === node && children === node.children
        ? node
        : { ...fitted, children };
    });
  const top = fitNodes(nodes, isSlice ? undefined : 'root');
  const others: Record<string, readonly C.Descendant[]> = {};
  for (const [name, content] of Object.entries(roots)) {
    root = name;
    others[name] = fitNodes(content, 'root');
  }
  return { ...rest, nodes: top, roots: others };
};

export const readHtml = (
  source: string,
  kind: HtmlKind,
  options: HtmlReadOptions
): HtmlReadResult => {
  CL.assertOptionsObject('HTML parse', options);
  const { clipboard, editor, limits } = options;
  const lossPolicy = CL.resolveLossPolicy(options.lossPolicy);
  const codecs = resolveCodecs(options);
  const isSlice = kind === 'slice';
  const tree = readHtmlRoot(
    source,
    isSlice && PAGE.test(source) ? 'document' : kind,
    {
      admitsMathml: codecs?.admitsMathml ?? false,
      allowUploadBlobs: Boolean(
        codecs?.known.has('upload') &&
        editor?.getPort(C.AuthoredPolicyPort)?.getView().intent !== 'propose'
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
  const report = (loss: HtmlLoss) =>
    diagnostics.push(lossDiag(loss, lossPolicy));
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
    const errors = CL.partitionErrorFirstDiagnostics(diagnostics);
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
    return {
      diagnostics: [
        new HtmlLimitError('maxNodes', MAX_NODES, MAX_NODES + 1).diagnostic,
        ...diagnostics,
      ],
      ok: false,
    };
  }
};

const rootsOf = ({ roots }: HtmlContent) =>
  Object.keys(roots).length ? { roots } : undefined;
export const toSlice = (content: HtmlContent): ContentSlice => ({
  content:
    content.inlineOnly && C.isElementNode(content.nodes[0])
      ? content.nodes[0].children
      : content.nodes,
  openEnd: 0,
  openStart: 0,
  ...rootsOf(content),
});
export const parseHtmlDocument = (
  source: string,
  options: HtmlReadOptions
): T.HtmlDocumentParseResult => {
  const r = readHtml(source, 'document', options);
  return !r.ok
    ? r
    : {
        diagnostics: r.diagnostics,
        document: {
          children: r.content?.nodes ?? [],
          ...(r.content && rootsOf(r.content)),
        },
        ok: true,
      };
};
export const parseHtmlSlice = (
  source: string,
  options: HtmlReadOptions
): T.HtmlSliceParseResult => {
  const r = readHtml(source, 'slice', options);
  return !r.ok
    ? r
    : {
        diagnostics: r.diagnostics,
        ok: true,
        slice: r.content
          ? toSlice(r.content)
          : { content: [], openEnd: 0, openStart: 0 },
      };
};
const documentOf = (
  source: C.DocumentValue | readonly C.Descendant[]
): C.DocumentValue => ('children' in source ? source : { children: source });
export const toHtml = (
  source: C.DocumentValue | readonly C.Descendant[],
  options: SerializeOptions = {}
): string =>
  writeHtml(documentOf(source), {
    codecs: resolveCodecs(options),
    editor: options.editor,
    includeEditorAttrs: options.includeEditorAttrs,
    lossPolicy: 'allow',
    report: () => {},
  });

export const serializeDocument = (
  source: C.DocumentValue | readonly C.Descendant[],
  options: SerializeOptions
): T.HtmlSerializeResult => {
  const lossPolicy = CL.resolveLossPolicy(options.lossPolicy);
  const projection = CL.resolveFormatProjection(options.projection);
  const given = documentOf(source);
  if (!projection && hasPendingAuthoredDocument(given)) {
    throw new TypeError(CL.FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const policy = options.editor?.getPort(C.AuthoredPolicyPort);
  const document = projection
    ? (policy?.project?.(given, projection) ??
      projectAuthoredDocument(given, { projection }).document)
    : given;
  const diagnostics: T.HtmlDiagnostic[] = [];
  const data = writeHtml(document, {
    codecs: resolveCodecs(options),
    editor: options.editor,
    includeEditorAttrs: options.includeEditorAttrs,
    lossPolicy,
    report: (d) => diagnostics.push(d),
  });
  const errors = CL.partitionErrorFirstDiagnostics(diagnostics);
  if (errors) return { diagnostics: errors, ok: false };
  const lost = Object.keys(document.meta ?? {}).map(
    (key): T.HtmlWarningDiagnostic => ({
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
