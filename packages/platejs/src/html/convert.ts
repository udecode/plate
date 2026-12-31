import * as C from '../core';
import {
  hasLivePendingAuthored,
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
  projectLiveAuthoredDocument,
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
  Readonly<{
    compiledPlugins?: C.CompiledPlugins;
    editor?: C.Editor;
    liveSource?: C.Editor;
  }>;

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
  schema: C.EditorSchema,
  _isSlice: boolean,
  report: (d: T.HtmlDiagnostic) => void
): HtmlContent => {
  let root = 'main';
  const path: number[] = [];
  const fitNodes = (given: readonly C.NodeJSON[]): readonly C.NodeJSON[] => {
    let out: C.NodeJSON[] | null = null;
    for (let i = 0; i < given.length; i += 1) {
      const node = given[i];
      if (!node) continue;
      path.push(i);
      let fitted = node;
      let keyCount = 0;
      for (const key in node) {
        if (Object.hasOwn(node, key)) {
          keyCount += 1;
          if (keyCount > 1) break;
        }
      }
      if (keyCount > 1) {
        const bad = schema.invalid(schema, node);
        if (bad.length > 0) {
          const own: Record<string, C.Json | undefined> = { ...node };
          let mutated = false;
          for (const property of bad) {
            if (
              property === 'type' ||
              property === 'children' ||
              property === 'text' ||
              !Object.hasOwn(own, property)
            ) {
              continue;
            }
            delete own[property];
            mutated = true;
            report({
              action: 'dropped',
              code: 'html-unsupported-content',
              impact: 'lossy',
              kind: 'attribute',
              message: `HTML omitted property "${property}" on "${C.isElementNode(node) ? node.type : 'text'}": the schema does not allow it.`,
              model: { path: [...path], property, root },
              owner: property,
              phase: 'parse',
              severity: 'warning',
            });
          }
          if (mutated) fitted = own as unknown as C.NodeJSON;
        }
      }
      let next = fitted;
      if (C.isElementNode(fitted)) {
        const children = fitNodes(fitted.children);
        if (fitted !== node || children !== fitted.children) {
          next = { ...fitted, children };
        }
      }
      path.pop();
      if (next !== node) {
        out ??= given.slice(0, i);
        out.push(next);
      } else if (out) {
        out.push(node);
      }
    }
    return out ?? given;
  };
  const top = fitNodes(nodes);
  let others: Record<string, readonly C.NodeJSON[]> = roots;
  const rootEntries = Object.entries(roots);
  if (rootEntries.length > 0) {
    others = {};
    for (const [name, content] of rootEntries) {
      root = name;
      others[name] = fitNodes(content);
    }
  }
  return top === nodes && others === roots
    ? { nodes, roots, ...rest }
    : { ...rest, nodes: top, roots: others };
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
      allowUploadBlobs: Boolean(codecs?.known.has('upload')),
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
  if (codecs?.hasPrepare && prepare(codecs, root, report)) tree.sanitize();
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
export const toSlice = (content: HtmlContent): C.Slice => ({
  openEnd: 0,
  openStart: 0,
  value: {
    children:
      content.inlineOnly && C.isElementNode(content.nodes[0])
        ? content.nodes[0].children
        : content.nodes,
    ...rootsOf(content),
  },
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
        slice: r.content ? toSlice(r.content) : C.sliceOf([]),
      };
};
const documentOf = (
  source: C.DocumentJSON | readonly C.NodeJSON[]
): C.DocumentJSON => ('children' in source ? source : { children: source });
export const toHtml = (
  source: C.DocumentJSON | readonly C.NodeJSON[],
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
  source: C.DocumentJSON | readonly C.NodeJSON[],
  options: SerializeOptions
): T.HtmlSerializeResult => {
  const lossPolicy = CL.resolveLossPolicy(options.lossPolicy);
  const projection = CL.resolveFormatProjection(options.projection);
  const given = documentOf(source);
  const hasLivePending = options.liveSource
    ? hasLivePendingAuthored(options.liveSource)
    : false;
  if (!projection && (hasLivePending || hasPendingAuthoredDocument(given))) {
    throw new TypeError(CL.FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const baseDoc =
    projection && options.liveSource && hasLivePending
      ? projectLiveAuthoredDocument(options.liveSource, projection)
      : given;
  const document = projection
    ? projectAuthoredDocument(baseDoc, { projection }).document
    : baseDoc;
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
