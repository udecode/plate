import * as C from '../core';
import * as CL from '../interchange/conversion-laws';
import { type HtmlCodecLoss, tagOf } from './engine/read';
import { createWidthSolver } from './lists-tables';
import {
  type HtmlCodecs,
  resolveCodecs,
  resolveSchema,
  stateFor,
} from './registry';
import { readStream } from './stream';
import { createStyleReader, isRawSpace } from './style';
import {
  type HtmlKind,
  type HtmlTreeReader,
  prepareNotionClipboardHtml,
  readHtmlRoot,
} from './tree';
import type * as T from './types';

type HtmlLoss = HtmlCodecLoss & {
  attribute?: string;
  owner: string;
  path?: readonly number[];
  tag?: string;
};
type HtmlContent = {
  nodes: readonly C.NodeJSON[];
  roots: Readonly<Record<string, readonly C.NodeJSON[]>>;
  inlineOnly: boolean;
  hasLost: boolean;
};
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
  const placeOf = (el: Element): number[] => {
    const path: number[] = [];
    for (let at: Node | null = el; at && at !== root; at = at.parentNode) {
      let idx = 0;
      for (let p = at.previousSibling; p; p = p.previousSibling) idx += 1;
      path.push(idx);
    }
    return path.toReversed();
  };
  for (const [prepareDocument, key] of codecs.all) {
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
  return codecs.all.size > 0;
};

const fitContent = (
  { nodes, roots, ...rest }: HtmlContent,
  schema: C.EditorSchema,
  isSlice: boolean,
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
        if (!isSlice && children.length > 1) {
          const pad = (n?: C.NodeJSON) =>
            n?.type &&
            schema.nodes.get(n.type)?.void &&
            schema.nodes.get(n.type)?.inline;
          if (pad(children[0]) || pad(children.at(-1))) {
            next = {
              ...fitted,
              children: [
                ...(pad(children[0]) ? [{ text: '' }] : []),
                ...children,
                ...(pad(children.at(-1)) ? [{ text: '' }] : []),
              ],
            };
          }
        }
        if (
          next === fitted &&
          (fitted !== node || children !== fitted.children)
        ) {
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

const readHtml = (
  source: string,
  kind: HtmlKind,
  options: HtmlReadOptions
): HtmlReadResult => {
  CL.assertOptionsObject('HTML parse', options);
  const { clipboard, limits } = options;
  const lossPolicy = CL.resolveLossPolicy(options.lossPolicy);
  const codecs = resolveCodecs(options);
  const isSlice = kind === 'slice';
  const tree = readHtmlRoot(
    source,
    isSlice && PAGE.test(source) ? 'document' : kind,
    {
      admitsMathml:
        codecs.matches.some((r) => r.match.tags?.includes('math')) ||
        lossPolicy === 'allow',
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
  if (prepare(codecs, root, report)) tree.sanitize();
  const schema = resolveSchema(options);
  const roots: Record<string, C.NodeJSON[]> = {};
  const unmappedMedia = new Set<string>();
  const nodes = readStream(
    root,
    codecs,
    source,
    roots,
    stateFor(codecs, options.editor),
    options.collapseWhitespace === false ||
      (!isSlice && isRawSpace(createStyleReader()(root), false)),
    { widths: createWidthSolver },
    (el, owner, lossKind, loss) =>
      report({
        owner,
        kind: lossKind,
        tag: tagOf(el),
        message: `No HTML mapping for ${owner}.`,
        ...loss,
      }),
    (el, claimed, li, custom) => {
      const tag = tagOf(el);
      if (
        !custom &&
        /^(img|iframe|video|audio)$/.test(tag) &&
        (el.getAttribute('src') || el.querySelector('source'))
      ) {
        unmappedMedia.add(tag);
      }
      if (tag === 'canvas') {
        report({
          owner: 'core:html',
          kind: 'element',
          tag,
          message: 'Unwrapped canvas.',
        });
      }
      for (const attribute of el.getAttributeNames()) {
        if (
          !attribute.startsWith('data-editor-html-') ||
          claimed.includes(attribute)
        ) {
          continue;
        }
        const part = attribute.slice(17);
        if (
          (li && /^(list-|checked)/.test(part)) ||
          /^(indent|code-|language|paragraph-border-|space-)/.test(part) ||
          (tag === 'table' &&
            /^(border-style|layout|density|sticky-header|sticky-column|striped)$/.test(
              part
            ))
        ) {
          continue;
        }
        report({
          owner: 'core:html',
          kind: 'attribute',
          attribute,
          tag,
          message: `No HTML mapping for ${attribute}.`,
        });
      }
    }
  );
  if (unmappedMedia.size) {
    const tags = [...unmappedMedia];
    report({
      owner: 'core:html',
      kind: 'element',
      tag: tags.length === 1 ? tags[0] : undefined,
      message: `No HTML mapping for ${tags.map((tag) => `<${tag}>`).join(', ')}.`,
    });
  }
  const inlineOnly =
    nodes.length > 0 &&
    nodes.every(
      (n) => !n.type || n.type === 'link' || schema?.nodes.get(n.type)?.inline
    );
  const read: HtmlContent = {
    nodes: inlineOnly ? [{ type: 'paragraph', children: nodes }] : nodes,
    roots,
    inlineOnly,
    hasLost: false,
  };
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
};

const rootsOf = ({ roots }: HtmlContent) =>
  Object.keys(roots).length ? { roots } : undefined;
const toSlice = (content: HtmlContent): C.Slice => ({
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
