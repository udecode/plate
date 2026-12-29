import {
  decideInterchangeUrl,
  isScriptCapableUrl,
  isScriptUrl,
} from '../interchange/url-policy';
import { unsafeDiag } from './diagnostics';
import type {
  IrNode,
  IrRoot,
  MarkdownDiagnostic,
  MarkdownSourceLocation,
} from './types';

type SafetyOptions = Readonly<{
  lossPolicy: 'allow' | 'reject';
  phase: 'parse' | 'serialize';
  report: (d: MarkdownDiagnostic) => void;
  sourceLocation?: (n: IrNode) => MarkdownSourceLocation | undefined;
}>;
const isUnsafe = (role: 'image' | 'navigation', url: string) => {
  const d = decideInterchangeUrl(role, url);
  return !d.ok && d.reason !== 'empty';
};

export const cleanMarkdownDestinations = (
  tree: IrRoot,
  { lossPolicy, phase, report, sourceLocation }: SafetyOptions
) => {
  const warn = (node: IrNode, impact: 'lossless' | 'lossy', message: string) =>
    report(
      unsafeDiag(
        impact,
        message,
        node.type,
        phase,
        impact === 'lossless' || lossPolicy === 'allow' || node.type !== 'image'
          ? 'warning'
          : 'error',
        { source: sourceLocation?.(node) }
      )
    );
  const clean = (parent: { children?: IrNode[] }) => {
    if (!parent.children) return;
    const next = parent.children.flatMap((c): IrNode[] => {
      const url = c.url ?? '';
      if (
        (c.type === 'link' || c.type === 'definition') &&
        isUnsafe('navigation', url)
      ) {
        warn(
          c,
          isScriptCapableUrl(url) ? 'lossless' : 'lossy',
          c.type === 'link'
            ? 'Markdown link destination is not safe to open and was removed; its label was kept.'
            : 'Markdown link definition is not safe to open and was removed; its references read as text.'
        );
        if (c.type === 'definition') return [];
        clean(c);
        return c.children ?? [];
      }
      if (c.type === 'image' && isUnsafe('image', url)) {
        warn(
          c,
          isScriptUrl(url) ? 'lossless' : 'lossy',
          c.alt
            ? 'Markdown image source is not an allowed image source; the image was removed and its alt text kept.'
            : 'Markdown image source is not an allowed image source; the image was removed.'
        );
        return c.alt ? [{ type: 'text', value: c.alt }] : [];
      }
      if (c.children) clean(c);
      return [c];
    });
    parent.children = next.reduce<IrNode[]>((out, c) => {
      const prev = out.at(-1);
      if (prev?.type === 'text' && c.type === 'text' && !isGfmAlertText(prev)) {
        out[out.length - 1] = {
          ...prev,
          value: (prev.value ?? '') + (c.value ?? ''),
        };
      } else out.push(c);
      return out;
    }, []);
  };
  clean(tree);
};

export type IrReader = (source: string) => IrRoot;
const WRITTEN_RAW =
  /^(?:&#x[\dA-F]+;|<\/?(?:br|h[1-6]|input|li|ol|ul)(?: [\w="]+)* ?\/?>)$/;
const HTML_COMMENT = /^\s*<!--((?:(?!-->|\*\/)[\s\S])*)-->\s*$/;
const RAW_FLOW = new Set(
  'blockquote footnoteDefinition listItem mdxJsxFlowElement root'.split(' ')
);

export const readRawMarkdown = (
  tree: IrRoot,
  read: IrReader,
  onText: () => void
) => {
  const visit = (
    parent: { children?: IrNode[]; type: string },
    isRaw: boolean
  ) => {
    if (!parent.children) return;
    const isFlow = RAW_FLOW.has(parent.type);
    parent.children = parent.children.flatMap((c): IrNode[] => {
      if (isRaw) c.position = undefined;
      if (c.children) visit(c, isRaw);
      const val = c.value ?? '';
      if (c.type !== 'html' || WRITTEN_RAW.test(val)) return [c];
      if (isRaw) {
        const cm = HTML_COMMENT.exec(val)?.[1];
        if (cm !== undefined) {
          return [
            {
              type: isFlow ? 'mdxFlowExpression' : 'mdxTextExpression',
              value: `/*${cm}*/`,
            },
          ];
        }
        onText();
        return isFlow
          ? [{ children: [{ type: 'text', value: val }], type: 'paragraph' }]
          : [{ type: 'text', value: val }];
      }
      const inner = read(val);
      visit(inner, true);
      if (isFlow) return inner.children;
      const [only, ...rest] = inner.children;
      return only?.type === 'paragraph' && !rest.length
        ? (only.children ?? [])
        : [{ type: 'text', value: val }];
    });
  };
  visit(tree, false);
};

const INLINE_LT =
  /[A-Za-z][A-Za-z\d-]*(?:\s*\/?>|\s+[A-Za-z_:])|\/[A-Za-z][A-Za-z\d-]*\s*>|!(?:--|[A-Za-z]|\[CDATA\[)|\?|[A-Za-z][A-Za-z\d+.-]{1,31}:[^\0- <>]*(?:>|$)/
    .source;
const MARKUP_LT = new RegExp(`<(?=${INLINE_LT})`, 'g');
const MARKUP_LT_TEST = new RegExp(`<(?=${INLINE_LT})`);
const END_TAG_LINE =
  /^([\t ]{0,3})<(?=(?:pre|script|style|textarea)(?:[\s>]|$))/im;
const TEXT_LINE = /^(?=.*\S)/gm;
const IND_LINE = /^ {4}(?=.*\S)/gm;

const isIndented = (v: string) => {
  const l = v.split('\n').filter((x) => /\S/.test(x));
  return l.length > 0 && l.every((x) => x.startsWith('    '));
};
const hasUnsafeMathTag = (v: string) =>
  v.includes('<') && (MARKUP_LT_TEST.test(`${v}\n$$`) || END_TAG_LINE.test(v));
const isEscBlankMath = (v: string): boolean => {
  if (!v.startsWith('\n') || !isIndented(v.slice(1))) return false;
  const u = v.slice(1).replaceAll(IND_LINE, '');
  return hasUnsafeMathTag(u) || isEscBlankMath(u);
};

export const writeMathSafely = (node: IrNode, read: IrReader) => {
  const val = node.value ?? '';
  if (
    node.type === 'inlineMath' &&
    val.includes('<') &&
    MARKUP_LT_TEST.test(`${val}$`)
  ) {
    node.value = `${val}$`.replaceAll(MARKUP_LT, '< ').slice(0, -1);
  }
  if (node.type === 'math') {
    if (hasUnsafeMathTag(val) || isEscBlankMath(val)) {
      node.value = `\n${val.replaceAll(TEXT_LINE, '    ')}`;
    } else {
      const [first, ...rest] = read(`$$\n${val}\n$$`).children;
      if (
        (/\S/.test(val) && (first?.type !== 'paragraph' || rest.length > 0)) ||
        isIndented(val)
      ) {
        const ind = val.replaceAll(TEXT_LINE, '    ');
        node.value = isEscBlankMath(ind) ? `\n${ind}` : ind;
      }
    }
  }
  for (const c of node.children ?? []) writeMathSafely(c, read);
};

export const readMathSafely = (node: IrNode) => {
  const val = node.value ?? '';
  if (node.type === 'math') {
    if (isEscBlankMath(val)) node.value = val.slice(1).replaceAll(IND_LINE, '');
    else if (isIndented(val)) node.value = val.replaceAll(IND_LINE, '');
  }
  for (const c of node.children ?? []) readMathSafely(c);
};

const gfmAlerts =
  /*#__PURE__*/
  new WeakSet<object>();
export const markGfmAlertText = <T extends object>(n: T): T => {
  gfmAlerts.add(n);
  return n;
};
export const isGfmAlertText = (n: object): boolean => gfmAlerts.has(n);

const normNote = (l: string) => l.replaceAll(/\s+/g, ' ').trim().toLowerCase();
export const allocateMarkdownFootnoteLabels = (
  tree: IrRoot,
  reportUnresolved: (label: string) => void
) => {
  const nodes: IrNode[] = [];
  const walk = (n: IrNode) => {
    if (n.type === 'footnoteDefinition' || n.type === 'footnoteReference') {
      nodes.push(n);
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(tree);
  if (!nodes.length) return;
  const labels = new Map<string, string>();
  const taken = new Set<string>();
  const def = new Set<string>();
  for (const n of nodes) {
    const id = n.identifier ?? '';
    if (n.type === 'footnoteDefinition') def.add(id);
    if (labels.has(id)) continue;
    let l = id;
    for (let s = 2; taken.has(normNote(l)); s += 1) l = `${id}-${s}`;
    labels.set(id, l);
    taken.add(normNote(l));
  }
  for (const n of nodes) {
    const id = n.identifier ?? '';
    const l = labels.get(id) ?? id;
    if (n.type === 'footnoteReference' && !def.has(id)) reportUnresolved(id);
    n.identifier = l;
    n.label = l;
  }
};
