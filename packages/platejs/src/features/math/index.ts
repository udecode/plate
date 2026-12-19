import {
  type CodecEntry,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlText,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Transaction,
} from '../../core';

/** Void element node storing a LaTeX math expression. */
export interface EquationElement extends ElementNode {
  readonly latex: string;
  readonly tex?: string;
  readonly type: 'equation' | 'inlineEquation' | 'inline_equation';
}

const readEquationLatex = (node: Record<string, unknown>): string =>
  typeof node.latex === 'string'
    ? node.latex
    : typeof node.tex === 'string'
      ? node.tex
      : '';

const isInsideCodeBlock = (editor: Editor, point: Point): boolean => {
  for (let len = point.path.length - 1; len >= 1; len -= 1) {
    const ancestor = editor.read.node(point.path.slice(0, len), point.root);
    if (
      ancestor &&
      isElementNode(ancestor) &&
      (ancestor.type === 'codeBlock' || ancestor.type === 'code_block')
    ) {
      return true;
    }
  }
  return false;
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
    const node = tx.nodes.get(candidatePath, root)?.[0];
    if (node && isElementNode(node) && types.includes(node.type)) {
      return { path: candidatePath, ...(root !== undefined ? { root } : {}) };
    }
  }
  return null;
};

/** Headless plugin providing block math equations, commands, and codecs. */
export const MathPlugin = definePlugin({
  commands: ({ editor }) => {
    const ed = editor;
    return {
      insertEquation: (index: number, latex: string) => {
        ed.tx((tx) => {
          tx.insertNodes([], index, [
            { children: [{ text: '' }], latex, tex: latex, type: 'equation' },
          ]);
        });
      },
      updateEquation: (path: Path, latex: string) => {
        ed.tx((tx) => {
          tx.setNodeProps(path, { latex, tex: latex });
        });
      },
    };
  },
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
    plainText: {
      encode: ({ node }: { readonly node: EquationElement }) =>
        readEquationLatex(node),
    } as unknown as CodecEntry,
  },
  key: 'equation',
  node: { type: 'equation', void: true },
  renderStatic: (node) => {
    const latex = readEquationLatex(node);
    return `<div data-equation="true">${escapeHtmlText(latex)}</div>`;
  },
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    return {
      set: (
        patch: Readonly<Record<string, unknown>>,
        opts?: { readonly at?: Path; readonly root?: string }
      ): boolean => {
        const target = resolveEquationTarget(tx, ['equation'], opts);
        if (!target) return false;
        const normalized = normalizeEquationPatch(patch);
        if (Object.keys(normalized).length === 0) return false;
        tx.setNodeProps(target.path, normalized, target.root);
        return true;
      },
      upsert: (
        props?: Readonly<Record<string, unknown>>,
        opts?: {
          readonly after?: Path;
          readonly at?: Path;
          readonly before?: Path;
          readonly replaceEmpty?: boolean;
          readonly root?: string;
          readonly select?: boolean;
        }
      ): boolean => {
        const latex = props ? readEquationLatex(props) : '';
        const node: ElementNode = {
          ...props,
          children: [{ text: '' }],
          latex,
          tex: latex,
          type: 'equation',
        };
        const currentBlock =
          !opts?.after && !opts?.before && !opts?.at
            ? tx.nodes.block()
            : undefined;
        const inserted = tx.blocks.insert(node, {
          ...(currentBlock ? { after: currentBlock[1] } : {}),
          replaceEmpty: true,
          ...opts,
        });
        return inserted !== false && inserted !== undefined;
      },
    };
  },
});

export { MathPlugin as BaseEquationPlugin };

/** Headless plugin providing inline math equation void elements. */
export const BaseInlineEquationPlugin = definePlugin({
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
    plainText: {
      encode: ({ node }: { readonly node: EquationElement }) =>
        readEquationLatex(node),
    } as unknown as CodecEntry,
  },
  key: 'inlineEquation',
  node: { inline: true, type: 'inlineEquation', void: true },
  renderStatic: (node) => {
    const latex = readEquationLatex(node);
    return `<span data-inline-equation="true">${escapeHtmlText(latex)}</span>`;
  },
  update: (ctx) => {
    const tx = ctx.tx as Transaction;
    const set = (
      patch: Readonly<Record<string, unknown>>,
      opts?: { readonly at?: Path; readonly root?: string }
    ): boolean => {
      const target = resolveEquationTarget(
        tx,
        ['inlineEquation', 'inline_equation'],
        opts
      );
      if (!target) return false;
      const normalized = normalizeEquationPatch(patch);
      if (Object.keys(normalized).length === 0) return false;
      tx.setNodeProps(target.path, normalized, target.root);
      return true;
    };
    const insertInline = (
      props?: Readonly<Record<string, unknown>>,
      opts?: {
        readonly at?: Path;
        readonly root?: string;
        readonly select?: boolean;
      }
    ): boolean => {
      const sel = tx.selection();
      const root =
        opts?.root ??
        (sel && typeof sel.root === 'string' ? sel.root : undefined);
      const latex = props ? readEquationLatex(props) : '';
      const eqNode: ElementNode = {
        ...props,
        children: [{ text: '' }],
        latex,
        tex: latex,
        type: 'inlineEquation',
      };
      if (Array.isArray(opts?.at) && opts.at.length >= 2) {
        const parentPath = opts.at.slice(0, -1);
        const idx = opts.at.at(-1) ?? 0;
        tx.insertNodes(parentPath, idx, [eqNode, { text: '' }], root);
        if (opts.select) {
          const pt = tx.points.start([...parentPath, idx], root);
          if (pt) tx.selection.set(pt);
        }
        return true;
      }
      if (!sel || sel.kind !== 'text' || sel.anchor.path.length < 2) {
        return false;
      }
      const pt = sel.anchor;
      const parentPath = pt.path.slice(0, -1);
      const leafIdx = pt.path.at(-1) ?? 0;
      const leaf = tx.nodes.get(pt.path, root)?.[0];
      const eqIdx = leafIdx + 1;
      if (leaf && isTextNode(leaf)) {
        if (pt.offset === 0) {
          tx.insertNodes(parentPath, leafIdx, [{ text: '' }, eqNode], root);
        } else if (pt.offset >= leaf.text.length) {
          tx.insertNodes(parentPath, leafIdx + 1, [eqNode, { text: '' }], root);
        } else {
          tx.splitLeaf(pt.path, pt.offset, root);
          tx.insertNodes(parentPath, leafIdx + 1, [eqNode], root);
        }
      } else {
        tx.insertNodes(parentPath, leafIdx + 1, [eqNode, { text: '' }], root);
      }
      const eqPath = [...parentPath, eqIdx];
      if (opts?.select) {
        const eqStart: Point = {
          offset: 0,
          path: [...eqPath, 0],
          ...(root !== undefined ? { root } : {}),
        };
        tx.setSelection({
          anchor: eqStart,
          focus: eqStart,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
      } else {
        const afterPt: Point = {
          offset: 0,
          path: [...parentPath, eqIdx + 1],
          ...(root !== undefined ? { root } : {}),
        };
        tx.setSelection({
          anchor: afterPt,
          focus: afterPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
      }
      return true;
    };
    return {
      insert: insertInline,
      set,
      upsert: (
        props?: Readonly<Record<string, unknown>>,
        opts?: {
          readonly at?: Path;
          readonly root?: string;
          readonly select?: boolean;
        }
      ): boolean => {
        const existing = resolveEquationTarget(
          tx,
          ['inlineEquation', 'inline_equation'],
          opts
        );
        if (existing) {
          const normalized = normalizeEquationPatch(props);
          if (Object.keys(normalized).length > 0) {
            tx.setNodeProps(existing.path, normalized, existing.root);
          }
          return true;
        }
        return insertInline(props, opts);
      },
    };
  },
});

const INLINE_MATH_BOUNDARY_RE = /[\s([{'"`]/;

const createInlineMathRule = () => ({
  match: /\$([^$\n]+)\$$/,
  run: (editor: Editor, m: RegExpMatchArray, point: Point): boolean => {
    if (isInsideCodeBlock(editor, point)) return false;
    const full = m[0];
    const latex = m[1];
    if (!full || !latex || /^\s|\s$/.test(latex) || point.path.length < 2) {
      return false;
    }
    const start = point.offset - full.length;
    if (start < 0) return false;
    const leaf = editor.read.node(point.path, point.root);
    if (!leaf || !isTextNode(leaf) || start + full.length > leaf.text.length) {
      return false;
    }
    if (start > 0 && !INLINE_MATH_BOUNDARY_RE.test(leaf.text[start - 1])) {
      return false;
    }
    const parentPath = point.path.slice(0, -1);
    const leafIdx = point.path.at(-1) ?? 0;
    const hasTrailing = start + full.length < leaf.text.length;
    const eqNode: ElementNode = {
      children: [{ text: '' }],
      latex,
      type: 'inlineEquation',
    };
    const committed = editor.tx((tx) => {
      tx.deleteText(point.path, start, full.length, point.root);
      let afterIdx = leafIdx + 2;
      if (start === 0 && !hasTrailing) {
        tx.insertNodes(
          parentPath,
          leafIdx + 1,
          [eqNode, { text: '' }],
          point.root
        );
        afterIdx = leafIdx + 2;
      } else {
        if (hasTrailing && start > 0) {
          tx.splitLeaf(point.path, start, point.root);
        }
        const eqIdx = start === 0 ? leafIdx : leafIdx + 1;
        const nodesToInsert: Descendant[] = hasTrailing
          ? start === 0
            ? [{ text: '' }, eqNode]
            : [eqNode]
          : [eqNode, { text: '' }];
        tx.insertNodes(parentPath, eqIdx, nodesToInsert, point.root);
        afterIdx = start === 0 && hasTrailing ? eqIdx + 2 : eqIdx + 1;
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
  },
});

const createBlockMathRule = (opts?: Readonly<Record<string, unknown>>) => ({
  match: /^\$\$$/,
  ...(opts?.on === 'break' ? { on: 'break' as const } : {}),
  run: (editor: Editor, m: RegExpMatchArray, point: Point): boolean => {
    if (isInsideCodeBlock(editor, point)) return false;
    const full = m[0];
    if (!full || point.path.length < 2) return false;
    const start = point.offset - full.length;
    if (start !== 0) return false;
    const leaf = editor.read.node(point.path, point.root);
    if (!leaf || !isTextNode(leaf) || leaf.text !== full) return false;
    const blockPath = point.path.slice(0, -1);
    const block = editor.read.node(blockPath, point.root);
    if (!block || !isElementNode(block) || block.children.length !== 1) {
      return false;
    }
    const committed = editor.tx((tx) => {
      tx.deleteText(point.path, 0, full.length, point.root);
      tx.setNodeProps(blockPath, { latex: '', type: 'equation' }, point.root);
      const nextPoint: Point = {
        offset: 0,
        path: point.path,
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
  },
});

/** Input rule factories converting LaTeX delimiters into math equations. */
export const MathRules = Object.freeze({
  block: (opts?: Readonly<Record<string, unknown>>) =>
    createBlockMathRule(opts),
  inline: () => createInlineMathRule(),
  markdown: (opts?: Readonly<Record<string, unknown>>) => {
    if (opts?.variant === '$$') {
      return createBlockMathRule(opts);
    }
    return createInlineMathRule();
  },
});
