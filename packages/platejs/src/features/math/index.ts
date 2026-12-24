import {
  type CodecEntry,
  ContentSlice,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlText,
  isElementNode,
  isTextNode,
  type Path,
  type PluginInputRule,
  type Point,
  type Transaction,
  selectionRoot,
  blocksInsert,
  nodeGet,
  nodesBlock,
  nodesGet,
  nodesInsert,
  pointsStart,
  selectionGet,
  selectionSet,
  htmlSerialize,
  textDeleteAt,
  textString,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { runBlockUpdate } from '../../core/tx-internal';
import {
  installEquationHtmlRuntime,
  parseEquationHtml,
  parseMathmlElementFromHtml,
  resolveEquationEditorFromTransfer,
  serializeEquationNodeHtml,
} from './equationHtml.internal';
import {
  MATHML_ELEMENTS,
  type MathmlAttrLike,
  type MathmlElementLike,
  type MathmlElementName,
  type MathmlNodeLike,
  type MathmlTex,
  type MathmlTexChoice,
  type MathmlTexLoss,
  rebuildTexFromMathml,
} from './mathmlTex.internal';

export { MATHML_ELEMENTS, rebuildTexFromMathml };
export type {
  MathmlAttrLike,
  MathmlElementLike,
  MathmlElementName,
  MathmlNodeLike,
  MathmlTex,
  MathmlTexChoice,
  MathmlTexLoss,
};

/** Converts a MathML element or HTML/MathML string containing `<math>` into TeX. */
export function mathmlToTex(
  mathOrHtml: MathmlElementLike | string,
  display: 'block' | 'inline' = 'inline'
): MathmlTex {
  if (typeof mathOrHtml === 'string') {
    const math = parseMathmlElementFromHtml(mathOrHtml);
    if (!math) {
      return {
        element: {
          attributes: [],
          childNodes: [],
          children: [],
          getAttribute: () => null,
          localName: 'math',
          nodeType: 1,
          textContent: '',
        },
        kind: 'refused',
      };
    }
    const resolvedDisplay =
      math.getAttribute('display') === 'block' ? 'block' : display;
    return rebuildTexFromMathml(math, resolvedDisplay);
  }
  return rebuildTexFromMathml(mathOrHtml, display);
}

/** Block-level void element node storing a LaTeX math expression. */
export interface BlockEquationElement extends ElementNode {
  readonly latex: string;
  readonly tex?: string;
  readonly type: 'equation';
}

/** Inline void element node storing a LaTeX math expression. */
export interface InlineEquationElement extends ElementNode {
  readonly latex: string;
  readonly tex?: string;
  readonly type: 'inlineEquation' | 'inline_equation';
}

/** Void element node storing a LaTeX math expression. */
export interface EquationElement extends ElementNode {
  readonly latex: string;
  readonly tex?: string;
  readonly type: 'equation' | 'inlineEquation' | 'inline_equation';
}

const LATEX_STRING_PROP = Object.freeze({
  default: '',
  key: 'latex',
  kind: 'string' as const,
  omitDefault: false,
  placement: 'element' as const,
  value: Object.freeze({
    default: '',
    kind: 'string' as const,
    omitDefault: false,
  }),
});

const readEquationLatex = (node: Record<string, unknown>): string =>
  typeof node.latex === 'string'
    ? node.latex
    : typeof node.tex === 'string'
      ? node.tex
      : '';

const hasExplicitLatex = (props?: Readonly<Record<string, unknown>>): boolean =>
  Boolean(
    props && (typeof props.latex === 'string' || typeof props.tex === 'string')
  );

const isInsideAncestorType = (
  editor: Editor,
  point: Point,
  types: ReadonlySet<string>
): boolean => {
  for (let len = point.path.length - 1; len >= 1; len -= 1) {
    const ancestor = nodeGet(editor, point.path.slice(0, len), point.root);
    if (ancestor && isElementNode(ancestor) && types.has(ancestor.type)) {
      return true;
    }
  }
  return false;
};

const CODE_BLOCK_TYPES = new Set(['codeBlock', 'code_block', 'code-block']);
const LINK_TYPES = new Set(['a', 'link']);
const EQUATION_TYPES = new Set([
  'equation',
  'inlineEquation',
  'inline_equation',
]);

const isInsideCodeBlock = (editor: Editor, point: Point): boolean =>
  isInsideAncestorType(editor, point, CODE_BLOCK_TYPES);

const isInsideLink = (editor: Editor, point: Point): boolean =>
  isInsideAncestorType(editor, point, LINK_TYPES);

const isInsideEquation = (editor: Editor, point: Point): boolean =>
  isInsideAncestorType(editor, point, EQUATION_TYPES);

const isStruckAuthoredText = (node: Descendant): boolean => {
  if (!isTextNode(node)) return false;
  const { authored } = node as Record<string, unknown>;
  if (!Array.isArray(authored)) return false;
  return authored.some(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      (entry as { readonly kind?: unknown }).kind === 'delete'
  );
};

const normalizeEquationPatch = (
  patch: Readonly<Record<string, unknown>> | undefined
): Record<string, unknown> => {
  if (!patch) return {};
  const next: Record<string, unknown> = { ...patch };
  if (typeof patch.latex === 'string' && patch.tex === undefined) {
    next.tex = patch.latex;
  } else if (typeof patch.tex === 'string' && patch.latex === undefined) {
    next.latex = patch.tex;
  }
  return next;
};

const resolveEquationTarget = (
  tx: Transaction,
  types: readonly string[],
  opts?: { readonly at?: Path; readonly root?: string }
): { readonly path: Path; readonly root?: string } | null => {
  const sel = tx.selection();
  const root =
    opts?.root ?? (sel && typeof sel.root === 'string' ? sel.root : undefined);
  if (Array.isArray(opts?.at) && opts.at.length > 0) {
    return { path: opts.at, ...(root !== undefined ? { root } : {}) };
  }
  const probe =
    sel?.kind === 'text'
      ? sel.anchor.path
      : sel?.kind === 'node' && sel.paths.length > 0
        ? sel.paths[0]
        : null;
  if (!probe) return null;
  for (let len = probe.length; len >= 1; len -= 1) {
    const candidatePath = probe.slice(0, len);
    const node = nodesGet(tx, candidatePath, root)?.[0];
    if (node && isElementNode(node) && types.includes(node.type)) {
      return { path: candidatePath, ...(root !== undefined ? { root } : {}) };
    }
  }
  return null;
};

const isPointLike = (value: unknown): value is Point =>
  Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as Point).path) &&
    typeof (value as Point).offset === 'number'
  );

const isEditorPluginInstalled = (editor: Editor, key: string): boolean =>
  editor.kit.pluginsByKey.has(key) || editor.kit.schema.nodes.has(key);

const INLINE_MATH_BOUNDARY_RE = /[\s([{'"`]/;
const INLINE_MATH_FOLLOW_RE = /[\s)\]}:;,.!?'"`]/;

const runInlineMathRuleAtPoint = (
  editor: Editor,
  point: Point,
  block: ElementNode | undefined,
  enabled?: (context: {
    readonly editor: Editor;
    readonly point: Point;
  }) => boolean
): boolean => {
  if (!isEditorPluginInstalled(editor, 'inlineEquation')) return false;
  if (
    isInsideCodeBlock(editor, point) ||
    isInsideLink(editor, point) ||
    isInsideEquation(editor, point)
  ) {
    return false;
  }
  if (enabled && !enabled({ editor, point })) return false;
  if (point.path.length < 2) return false;
  const parentPath = point.path.slice(0, -1);
  const parent = block ?? nodeGet(editor, parentPath, point.root);
  if (!parent || !isElementNode(parent)) return false;

  const leafIdx = point.path.at(-1) ?? 0;
  const leaf = parent.children[leafIdx];
  if (!leaf || !isTextNode(leaf)) return false;

  const closeOffset = point.offset;
  if (closeOffset < 1 || leaf.text[closeOffset - 1] !== '$') return false;

  // Check follow boundary if there is text right after the closing `$`
  if (
    closeOffset < leaf.text.length &&
    !INLINE_MATH_FOLLOW_RE.test(leaf.text[closeOffset])
  ) {
    return false;
  }

  // Case 1: Opening `$` is in the same text leaf (fast path)
  const beforeClose = leaf.text.slice(0, closeOffset - 1);
  const sameLeafOpen = beforeClose.lastIndexOf('$');
  if (sameLeafOpen !== -1) {
    const latex = beforeClose.slice(sameLeafOpen + 1);
    if (!latex || latex.includes('\n') || /^\s|\s$/.test(latex)) return false;
    if (
      sameLeafOpen > 0 &&
      !INLINE_MATH_BOUNDARY_RE.test(leaf.text[sameLeafOpen - 1])
    ) {
      return false;
    }

    const fullLen = closeOffset - sameLeafOpen;
    const hasTrailing = closeOffset < leaf.text.length;
    const eqNode: ElementNode = {
      children: [{ text: '' }],
      latex,
      type: 'inlineEquation',
    };

    const committed = editor.tx((tx) => {
      textDeleteAt(
        tx,
        { offset: sameLeafOpen, path: point.path },
        fullLen,
        point.root
      );
      let afterIdx = leafIdx + 2;
      if (sameLeafOpen === 0 && !hasTrailing) {
        nodesInsert(tx, [eqNode, { text: '' }], {
          at: [...parentPath, leafIdx + 1],
          root: point.root,
        });
        afterIdx = leafIdx + 2;
      } else {
        if (hasTrailing && sameLeafOpen > 0) {
          tx.splitLeaf(point.path, sameLeafOpen, point.root);
        }
        const eqIdx = sameLeafOpen === 0 ? leafIdx : leafIdx + 1;
        const nodesToInsert: Descendant[] = hasTrailing
          ? sameLeafOpen === 0
            ? [{ text: '' }, eqNode]
            : [eqNode]
          : [eqNode, { text: '' }];
        nodesInsert(tx, nodesToInsert, {
          at: [...parentPath, eqIdx],
          root: point.root,
        });
        afterIdx = sameLeafOpen === 0 && hasTrailing ? eqIdx + 2 : eqIdx + 1;
      }
      const nextPoint: Point = {
        offset: 0,
        path: [...parentPath, afterIdx],
        ...(point.root !== undefined ? { root: point.root } : {}),
      };
      tx.setSelection({
        anchor: nextPoint,
        focus: nextPoint,
        kind: 'text',
        ...(point.root !== undefined ? { root: point.root } : {}),
      });
    });
    return committed !== null;
  }

  // Case 2: Scan backward across sibling text leaves, skipping struck authored deletions
  // and refusing to cross any element node (such as an existing inlineEquation).
  const collectedParts: Array<{
    readonly index: number;
    readonly text: string;
  }> = [{ index: leafIdx, text: beforeClose }];
  let openLeafIdx = -1;
  let openOffset = -1;

  for (let i = leafIdx - 1; i >= 0; i -= 1) {
    const sib = parent.children[i];
    if (!isTextNode(sib)) {
      // Never cross an inline element (e.g. inlineEquation)
      return false;
    }
    if (isStruckAuthoredText(sib)) {
      continue;
    }
    const idx = sib.text.lastIndexOf('$');
    if (idx !== -1) {
      if (idx > 0 && !INLINE_MATH_BOUNDARY_RE.test(sib.text[idx - 1])) {
        return false;
      }
      openLeafIdx = i;
      openOffset = idx;
      collectedParts.push({ index: i, text: sib.text.slice(idx + 1) });
      break;
    }
    collectedParts.push({ index: i, text: sib.text });
  }

  if (openLeafIdx === -1) return false;

  const latex = collectedParts
    .reverse()
    .map((p) => p.text)
    .join('');
  if (!latex || latex.includes('\n') || /^\s|\s$/.test(latex)) return false;

  // Rebuild parent children preserving struck authored leaves in order
  const eqNode: ElementNode = {
    children: [{ text: '' }],
    latex,
    type: 'inlineEquation',
  };

  const committed = editor.tx((tx) => {
    const curParent = nodesGet(tx, parentPath, point.root)?.[0];
    if (!curParent || !isElementNode(curParent)) return;
    const nextChildren: Descendant[] = [];
    for (let i = 0; i < curParent.children.length; i += 1) {
      const child = curParent.children[i];
      if (i < openLeafIdx || i > leafIdx) {
        nextChildren.push(child);
        continue;
      }
      if (isStruckAuthoredText(child)) {
        nextChildren.push(child);
        continue;
      }
      if (i === openLeafIdx && isTextNode(child)) {
        const prefix = child.text.slice(0, openOffset);
        if (prefix.length > 0) {
          nextChildren.push({ ...child, text: prefix });
        }
        continue;
      }
      if (i === leafIdx && isTextNode(child)) {
        const suffix = child.text.slice(closeOffset);
        nextChildren.push(eqNode);
        nextChildren.push(
          suffix.length > 0 ? { ...child, text: suffix } : { text: '' }
        );
      }
    }
    if (nextChildren.length === 0) nextChildren.push({ text: '' });

    // Replace children in parent
    nodesReplaceChildren(tx, [], {
      at: parentPath,
      count: curParent.children.length,
      index: 0,
      root: point.root,
    });
    nodesInsert(tx, nextChildren, { at: [...parentPath, 0], root: point.root });
    const eqIndex = nextChildren.indexOf(eqNode);
    const afterIdx = eqIndex !== -1 ? eqIndex + 1 : nextChildren.length - 1;
    const nextPoint: Point = {
      offset: 0,
      path: [...parentPath, afterIdx],
      ...(point.root !== undefined ? { root: point.root } : {}),
    };
    tx.setSelection({
      anchor: nextPoint,
      focus: nextPoint,
      kind: 'text',
      ...(point.root !== undefined ? { root: point.root } : {}),
    });
  });

  return committed !== null;
};

const containsEquation = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (node) =>
      isElementNode(node) &&
      (EQUATION_TYPES.has(node.type) || containsEquation(node.children))
  );

const EQUATION_HTML_TRANSFER_FORMAT = {
  accept: ({ data }: Readonly<{ data?: string }>) =>
    typeof data === 'string' &&
    (data.includes('<math') ||
      data.includes('data-editor-html-equation') ||
      data.includes('katex') ||
      data.includes('mw:Extension/math') ||
      data.includes('MathJax')),
  decode: ({
    data,
    editor,
    registry,
    snapshot,
    state,
  }: Readonly<{
    data?: string;
    editor?: Editor;
    registry?: { readonly get?: (key: string) => unknown };
    snapshot?: { readonly getData?: (type: string) => string };
    state?: unknown;
  }>) => {
    const resolvedEditor =
      editor ?? resolveEquationEditorFromTransfer(state, registry);
    if (typeof data !== 'string' || !resolvedEditor) return null;
    const parsed = parseEquationHtml(data, resolvedEditor, {
      lossPolicy: 'allow',
    });
    if (!parsed.ok) return null;
    if (parsed.nodes.length === 0) {
      const plain = snapshot?.getData?.('text/plain') ?? '';
      if (!plain) return null;
      return {
        content: [{ children: [{ text: plain }], type: 'paragraph' }],
        openEnd: 0,
        openStart: 0,
      };
    }
    return {
      content: parsed.nodes,
      openEnd: 0,
      openStart: 0,
    };
  },
  encode: ({ editor, slice }: { editor: Editor; slice: unknown }) => {
    const children = ContentSlice.isContentSlice(slice) ? slice.content : slice;
    if (
      !editor.kit.pluginsByKey.has('html') ||
      !Array.isArray(children) ||
      !containsEquation(children)
    ) {
      return null;
    }
    const result = htmlSerialize(editor, { children });
    return result.ok ? result.data : null;
  },
  mimeType: 'text/html',
  priority: 75,
};

const decodeEquationHtmlElement = ({
  element,
  preserve,
}: Readonly<{
  element: {
    readonly getAttribute: (name: string) => string | null;
  };
  preserve?: (...attrs: readonly string[]) => void;
}>) => {
  const latex = element.getAttribute('data-editor-html-equation-latex');
  if (latex === null) return undefined;
  preserve?.('data-editor-html-equation', 'data-editor-html-equation-latex');
  return { children: [{ text: '' }], latex };
};

const buildMathCommandMiddlewares = (
  around: (
    command: string,
    handler: (ctx: {
      readonly editor: Editor;
      readonly input?: unknown;
      readonly next: (input?: unknown) => unknown;
    }) => unknown
  ) => unknown
) => {
  const selectPrevEquationOnDeleteBackward = (cmdEditor: Editor): boolean => {
    const sel = selectionGet(cmdEditor);
    if (
      sel?.kind === 'text' &&
      sel.anchor.offset === 0 &&
      sel.focus.offset === 0 &&
      sel.anchor.path.length === 2 &&
      sel.focus.path.length === 2 &&
      sel.anchor.path[0] === sel.focus.path[0] &&
      sel.anchor.path[1] === 0 &&
      sel.focus.path[1] === 0 &&
      sel.anchor.path[0] > 0
    ) {
      const selRoot = selectionRoot(sel);
      const prevIdx = sel.anchor.path[0] - 1;
      const prevBlock = nodeGet(cmdEditor, [prevIdx], selRoot);
      if (
        prevBlock &&
        isElementNode(prevBlock) &&
        prevBlock.type === 'equation'
      ) {
        const eqPoint: Point = {
          offset: 0,
          path: [prevIdx, 0],
          ...(selRoot !== undefined ? { root: selRoot } : {}),
        };
        cmdEditor.tx((tx) => {
          tx.setSelection({
            anchor: eqPoint,
            focus: eqPoint,
            kind: 'text',
            ...(selRoot !== undefined ? { root: selRoot } : {}),
          });
        });
        return true;
      }
    }
    return false;
  };

  return [
    around('delete', ({ editor: cmdEditor, input, next }) => {
      if (
        input &&
        typeof input === 'object' &&
        'at' in input &&
        (input as { readonly at?: unknown }).at !== undefined
      ) {
        return next();
      }
      const direction =
        input && typeof input === 'object' && 'direction' in input
          ? (input as { readonly direction?: string }).direction
          : undefined;
      const reverse =
        input && typeof input === 'object' && 'reverse' in input
          ? (input as { readonly reverse?: boolean }).reverse
          : undefined;
      if (direction === 'forward' || reverse === false) {
        return next();
      }
      if (selectPrevEquationOnDeleteBackward(cmdEditor)) {
        return true;
      }
      return next();
    }),
    around('deleteBackward', ({ editor: cmdEditor, next }) => {
      if (selectPrevEquationOnDeleteBackward(cmdEditor)) {
        return true;
      }
      return next();
    }),
    around('insertText', ({ editor: cmdEditor, next }) => {
      const sel = selectionGet(cmdEditor);
      if (sel?.kind === 'text' && isInsideEquation(cmdEditor, sel.anchor)) {
        return false;
      }
      return next();
    }),
  ];
};

/** Placement options when inserting or upserting a block equation. */
export interface BlockEquationInsertOptions {
  readonly after?: Path;
  readonly at?: Path;
  readonly before?: Path;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}

/** Placement options when inserting an inline equation. */
export interface InlineEquationInsertOptions {
  readonly at?: Path | Point;
  readonly root?: string;
  readonly select?: boolean;
}

/** Inserts a block-level equation element on `target`. */
export function equationInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockEquationInsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const latex = props ? readEquationLatex(props) : '';
    const node: ElementNode = {
      ...props,
      children: [{ text: '' }],
      latex,
      type: 'equation',
    };
    if (Array.isArray(opts?.at) && opts.at.length > 0) {
      const parentPath = opts.at.slice(0, -1);
      const idx = opts.at.at(-1) ?? 0;
      nodesInsert(tx, [node], { at: [...parentPath, idx], root: opts.root });
      if (opts.select) {
        const pt = pointsStart(tx, opts.at, opts.root);
        if (pt) selectionSet(tx, pt);
      }
      return true;
    }
    const currentBlock =
      !opts?.after && !opts?.before ? nodesBlock(tx) : undefined;
    const inserted = blocksInsert(tx, node, {
      ...(currentBlock ? { after: currentBlock[1] } : {}),
      replaceEmpty: opts?.replaceEmpty ?? true,
      ...opts,
    });
    return inserted !== false && inserted !== undefined;
  });
}

/** Updates properties on the targeted or active block equation on `target`. */
export function equationSet(
  target: Editor | Transaction,
  patch: Readonly<Record<string, unknown>>,
  opts?: { readonly at?: Path; readonly root?: string }
): boolean {
  return runBlockUpdate(target, (tx) => {
    const resolved = resolveEquationTarget(tx, ['equation'], opts);
    if (!resolved) return false;
    const normalized = normalizeEquationPatch(patch);
    if (Object.keys(normalized).length === 0) return false;
    nodesSet(tx, normalized, { at: resolved.path, root: resolved.root });
    return true;
  });
}

/** Inserts or upserts a block-level equation element on `target`. */
export function equationUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockEquationInsertOptions
): boolean {
  return equationInsert(target, props, {
    replaceEmpty: true,
    ...opts,
  });
}

/** Inserts an inline equation element on `target`. */
export function inlineEquationInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: InlineEquationInsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const sel = tx.selection();
    const root =
      opts?.root ??
      (sel && typeof sel.root === 'string' ? sel.root : undefined);

    let latex = props ? readEquationLatex(props) : '';

    if (Array.isArray(opts?.at)) {
      if (opts.at.length < 2) return false;
      const eqNode: ElementNode = {
        ...props,
        children: [{ text: '' }],
        latex,
        type: 'inlineEquation',
      };
      const parentPath = opts.at.slice(0, -1);
      const idx = opts.at.at(-1) ?? 0;
      nodesInsert(tx, [eqNode, { text: '' }], {
        at: [...parentPath, idx],
        root,
      });
      if (opts.select) {
        const pt = pointsStart(tx, [...parentPath, idx], root);
        if (pt) selectionSet(tx, pt);
      }
      return true;
    }

    if (isPointLike(opts?.at)) {
      if (opts.at.path.length < 2) return false;
    } else {
      if (!sel || sel.kind !== 'text' || sel.anchor.path.length < 2) {
        return false;
      }
      const isExpanded =
        sel.anchor.offset !== sel.focus.offset ||
        sel.anchor.path.length !== sel.focus.path.length ||
        sel.anchor.path.some((v, idx) => v !== sel.focus.path[idx]);
      if (isExpanded && !hasExplicitLatex(props)) {
        latex = textString(tx, sel, root);
      }
    }

    const eqNode: ElementNode = {
      ...props,
      children: [{ text: '' }],
      latex,
      type: 'inlineEquation',
    };
    const before = tx.getValue();
    nodesInsert(tx, eqNode, {
      ...(isPointLike(opts?.at) ? { at: opts.at } : {}),
      ...(root !== undefined ? { root } : {}),
      ...(opts?.select !== undefined ? { select: opts.select } : {}),
    });
    return tx.getValue() !== before;
  });
}

/** Updates properties on the targeted or active inline equation on `target`. */
export function inlineEquationSet(
  target: Editor | Transaction,
  patch: Readonly<Record<string, unknown>>,
  opts?: { readonly at?: Path; readonly root?: string }
): boolean {
  return runBlockUpdate(target, (tx) => {
    const resolved = resolveEquationTarget(
      tx,
      ['inlineEquation', 'inline_equation'],
      opts
    );
    if (!resolved) return false;
    const normalized = normalizeEquationPatch(patch);
    if (Object.keys(normalized).length === 0) return false;
    nodesSet(tx, normalized, { at: resolved.path, root: resolved.root });
    return true;
  });
}

/** Updates an existing inline equation or inserts a new one on `target`. */
export function inlineEquationUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: {
    readonly at?: Path;
    readonly root?: string;
    readonly select?: boolean;
  }
): boolean {
  return runBlockUpdate(target, (tx) => {
    const existing = resolveEquationTarget(
      tx,
      ['inlineEquation', 'inline_equation'],
      opts
    );
    if (existing) {
      const normalized = normalizeEquationPatch(props);
      if (Object.keys(normalized).length > 0) {
        nodesSet(tx, normalized, { at: existing.path, root: existing.root });
      }
      return true;
    }
    return inlineEquationInsert(tx, props, opts);
  });
}

/** Headless plugin providing block math equations, commands, and codecs. */
export const MathPlugin = definePlugin({
  activate: ({ editor }) => installEquationHtmlRuntime(editor as Editor),
  commands: ({ editor }) => {
    const ed = editor;
    return {
      insertEquation: (index: number, latex: string) => {
        ed.tx((tx) => {
          nodesInsert(
            tx,
            [{ children: [{ text: '' }], latex, tex: latex, type: 'equation' }],
            { at: [index] }
          );
        });
      },
      updateEquation: (path: Path, latex: string) => {
        ed.tx((tx) => {
          nodesSet(tx, { latex, tex: latex }, { at: path });
        });
      },
    };
  },
  ...({
    dataTransferFormats: [EQUATION_HTML_TRANSFER_FORMAT],
  } as Record<string, unknown>),
  dom: {
    element: (el) => {
      const latex = readEquationLatex(el);
      return {
        attrs: {
          'data-editor-html-equation': 'block',
          'data-editor-html-equation-latex': latex,
          'data-tex': latex,
        },
        foreignSurface: 'foreign-widget',
        tag: 'div',
        void: true,
        widget: true,
      };
    },
  },
  formats: {
    docx: {
      decode: ({ node }: { readonly node: { readonly latex: string } }) => ({
        children: [{ text: '' }],
        latex: node.latex,
        type: 'equation',
      }),
      encode: ({ node }: { readonly node: EquationElement }) => {
        const latex = readEquationLatex(node);
        return latex
          ? { kind: 'blockEquation', latex }
          : {
              children: [
                {
                  kind: 'text',
                  placeholder: 'equation',
                  text: '[Empty equation]',
                },
              ],
              kind: 'paragraph',
            };
      },
      node: 'blockEquation',
    } as unknown as CodecEntry,
    html: {
      decode: decodeEquationHtmlElement,
      match: [
        { attributes: { 'data-editor-html-equation': 'block' } },
        { attributes: { display: 'block' }, tag: 'math' },
      ],
      priority: 12,
      serialize: (node: EquationElement) =>
        serializeEquationNodeHtml(readEquationLatex(node), true),
    } as unknown as CodecEntry,
    markdown: {
      decode: ({ node }: { readonly node: { readonly value: string } }) => ({
        children: [{ text: '' }],
        latex: node.value,
        type: 'equation',
      }),
      encode: ({
        node,
        preserve,
      }: {
        readonly node: EquationElement;
        readonly preserve?: (...keys: readonly string[]) => void;
      }) => {
        preserve?.('latex');
        return { type: 'math', value: readEquationLatex(node) };
      },
      node: 'math',
    } as unknown as CodecEntry,
    plainText: {
      encode: ({ node }: { readonly node: EquationElement }) =>
        readEquationLatex(node),
    } as unknown as CodecEntry,
  },
  key: 'equation',
  node: {
    properties: { latex: LATEX_STRING_PROP },
    type: 'equation',
    void: true,
  },
  renderStatic: (node) => {
    const latex = readEquationLatex(node);
    return `<div data-equation="true">${escapeHtmlText(latex)}</div>`;
  },
  schema: {
    element: {
      properties: { latex: LATEX_STRING_PROP },
      void: 'block',
    },
  },
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    return {
      insert: (
        props?: Readonly<Record<string, unknown>>,
        opts?: BlockEquationInsertOptions
      ): boolean => equationInsert(tx, props, opts),
      set: (
        patch: Readonly<Record<string, unknown>>,
        opts?: { readonly at?: Path; readonly root?: string }
      ): boolean => equationSet(tx, patch, opts),
      upsert: (
        props?: Readonly<Record<string, unknown>>,
        opts?: BlockEquationInsertOptions
      ): boolean => equationUpsert(tx, props, opts),
    };
  },
}).extend(() => ({
  commands: ({ around }) =>
    typeof around === 'function' ? buildMathCommandMiddlewares(around) : [],
}));

export { MathPlugin as BaseEquationPlugin };

/** Headless plugin providing inline math equation void elements. */
export const BaseInlineEquationPlugin = definePlugin({
  activate: ({ editor }) => installEquationHtmlRuntime(editor as Editor),
  ...({
    dataTransferFormats: [EQUATION_HTML_TRANSFER_FORMAT],
  } as Record<string, unknown>),
  dom: {
    element: (el) => {
      const latex = readEquationLatex(el);
      return {
        attrs: {
          'data-editor-html-equation': '',
          'data-editor-html-equation-latex': latex,
          'data-tex': latex,
        },
        tag: 'span',
        void: true,
      };
    },
  },
  formats: {
    docx: {
      decode: ({ node }: { readonly node: { readonly latex: string } }) => ({
        children: [{ text: '' }],
        latex: node.latex,
        type: 'inlineEquation',
      }),
      encode: ({ node }: { readonly node: EquationElement }) => {
        const latex = readEquationLatex(node);
        return latex
          ? { kind: 'inlineEquation', latex }
          : {
              children: [
                {
                  kind: 'text',
                  placeholder: 'equation',
                  text: '[equation]',
                },
              ],
              kind: 'paragraph',
            };
      },
      node: 'inlineEquation',
    } as unknown as CodecEntry,
    html: {
      decode: decodeEquationHtmlElement,
      match: [
        { attributes: { 'data-editor-html-equation': true } },
        { tag: 'math' },
      ],
      priority: 11,
      serialize: (node: EquationElement) =>
        serializeEquationNodeHtml(readEquationLatex(node), false),
    } as unknown as CodecEntry,
    markdown: {
      decode: ({ node }: { readonly node: { readonly value: string } }) => ({
        children: [{ text: '' }],
        latex: node.value,
        type: 'inlineEquation',
      }),
      encode: ({
        node,
        preserve,
      }: {
        readonly node: EquationElement;
        readonly preserve?: (...keys: readonly string[]) => void;
      }) => {
        preserve?.('latex');
        return { type: 'inlineMath', value: readEquationLatex(node) };
      },
      node: 'inlineMath',
    } as unknown as CodecEntry,
    plainText: {
      encode: ({ node }: { readonly node: EquationElement }) =>
        readEquationLatex(node),
    } as unknown as CodecEntry,
  },
  key: 'inlineEquation',
  node: {
    inline: true,
    properties: { latex: LATEX_STRING_PROP },
    type: 'inlineEquation',
    void: true,
  },
  renderStatic: (node) => {
    const latex = readEquationLatex(node);
    return `<span data-inline-equation="true">${escapeHtmlText(latex)}</span>`;
  },
  schema: {
    element: {
      properties: { latex: LATEX_STRING_PROP },
      void: 'inline',
    },
  },
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    return {
      insert: (
        props?: Readonly<Record<string, unknown>>,
        opts?: InlineEquationInsertOptions
      ): boolean => inlineEquationInsert(tx, props, opts),
      set: (
        patch: Readonly<Record<string, unknown>>,
        opts?: { readonly at?: Path; readonly root?: string }
      ): boolean => inlineEquationSet(tx, patch, opts),
      upsert: (
        props?: Readonly<Record<string, unknown>>,
        opts?: {
          readonly at?: Path;
          readonly root?: string;
          readonly select?: boolean;
        }
      ): boolean => inlineEquationUpsert(tx, props, opts),
    };
  },
}).extend(() => ({
  commands: ({ around }) =>
    typeof around === 'function' ? buildMathCommandMiddlewares(around) : [],
}));

const createInlineMathRule = (
  opts?: Readonly<Record<string, unknown>>
): PluginInputRule => {
  const enabled =
    typeof opts?.enabled === 'function'
      ? (opts.enabled as (ctx: {
          readonly editor: Editor;
          readonly point: Point;
        }) => boolean)
      : undefined;
  return {
    inline: true,
    match: /\$$/,
    run: (editor, _match, point, context) =>
      runInlineMathRuleAtPoint(
        editor,
        point,
        context?.getBlockEntry()?.[0],
        enabled
      ),
  };
};

const createBlockMathRule = (
  opts?: Readonly<Record<string, unknown>>
): PluginInputRule => {
  const fence = typeof opts?.fence === 'string' ? opts.fence : '$$';
  const enabled =
    typeof opts?.enabled === 'function'
      ? (opts.enabled as (ctx: {
          readonly editor: Editor;
          readonly point: Point;
        }) => boolean)
      : undefined;
  const onBreak = opts?.on === 'break';
  return {
    target: onBreak ? 'insertBreak' : 'insertText',
    resolve: ({ editor, point, getBlockEntry, isCollapsed, text }) => {
      if (!isCollapsed || point.offset + text.length !== fence.length) {
        return false;
      }
      const block = getBlockEntry()?.[0];
      const leaf = block?.children[0];
      return (
        block?.children.length === 1 &&
        leaf &&
        isTextNode(leaf) &&
        point.offset === leaf.text.length &&
        leaf.text + text === fence &&
        isEditorPluginInstalled(editor, 'equation') &&
        !isInsideCodeBlock(editor, point) &&
        !isInsideEquation(editor, point) &&
        (!enabled || enabled({ editor, point }))
      );
    },
    apply: ({ point, selection, tx }) => {
      const root = selection?.root ?? point.root;
      textDeleteAt(tx, { offset: 0, path: point.path }, point.offset, root);
      nodesSet(
        tx,
        { latex: '', type: 'equation' },
        { at: point.path.slice(0, -1), root }
      );
      selectionSet(tx, { ...point, offset: 0, root });
    },
  };
};

/** Input rule factories converting LaTeX delimiters into math equations. */
export const MathRules = Object.freeze({
  block: (opts?: Readonly<Record<string, unknown>>) =>
    createBlockMathRule(opts),
  inline: (opts?: Readonly<Record<string, unknown>>) =>
    createInlineMathRule(opts),
  markdown: (opts?: Readonly<Record<string, unknown>>) => {
    if (opts?.variant === '$$') {
      return createBlockMathRule(opts);
    }
    return createInlineMathRule(opts);
  },
});

export {
  MathPlugin as EquationPlugin,
  BaseInlineEquationPlugin as InlineEquationPlugin,
};
