import {
  blocksInsert,
  type CodecEntry,
  dataTransferFormatFacet,
  Delete,
  type Descendant,
  domElementSpecFacet,
  docxRule,
  type Editor,
  type ElementNode,
  hasPlugin,
  htmlRule,
  inputRuleFacet,
  InsertText,
  isContentSlice,
  isElementNode,
  isPoint,
  pointEquals,
  isTextNode,
  lifecycleFacet,
  markdownRule,
  nodeGet,
  nodesBlock,
  nodesGet,
  nodeSchema,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
  override,
  type Path,
  plainTextRule,
  type Plugin,
  type PluginInputRule,
  type Point,
  pointsStart,
  provide,
  renderStaticFacet,
  schemaContribution,
  selectionRoot,
  selectionSet,
  textDeleteAt,
  textString,
  type Transaction,
} from '../../core';
import { htmlSerialize } from '../../core/api-html';
import { defineBuiltinPlugin } from '../../core/plugin';
import { escapeHtmlText } from '../../core/render-values';
import {
  resolveEditorFromTarget,
  runBlockUpdate,
} from '../../core/tx-internal';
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

const isEditorPluginInstalled = (editor: Editor, key: string): boolean =>
  hasPlugin(editor, key) || editor.state.schema.nodes.has(key);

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

  if (
    closeOffset < leaf.text.length &&
    !INLINE_MATH_FOLLOW_RE.test(leaf.text[closeOffset])
  ) {
    return false;
  }
  const parts: string[] = [];
  const { root, path } = point;
  for (let start = leafIdx; start >= 0; start -= 1) {
    const first = parent.children[start];
    if (!isTextNode(first)) return false;
    if (isStruckAuthoredText(first)) continue;
    const text =
      start === leafIdx ? first.text.slice(0, closeOffset - 1) : first.text;
    const offset = text.lastIndexOf('$');
    parts.push(text.slice(offset + 1));
    if (offset === -1) continue;
    if (offset > 0 && !INLINE_MATH_BOUNDARY_RE.test(text[offset - 1])) {
      return false;
    }
    const latex = parts.reverse().join('');
    if (!latex || /^\s|\s$|\n/.test(latex)) return false;
    const equation = {
      children: [{ text: '' }],
      latex,
      type: 'inlineEquation',
    };
    return (
      editor.tx((tx) => {
        let after = leafIdx + 2;
        const suffix = leaf.text.slice(closeOffset);
        if (start === leafIdx) {
          textDeleteAt(tx, { offset, path }, closeOffset - offset, root);
          if (offset && suffix) tx.splitLeaf(path, offset, root);
          const leading = !offset && !!suffix;
          const nodes = leading
            ? [{ text: '' }, equation]
            : suffix
              ? [equation]
              : [equation, { text: '' }];
          nodesInsert(tx, nodes, {
            at: [...parentPath, leading ? leafIdx : leafIdx + 1],
            root,
          });
        } else {
          // Deleted authored text stays in the document but contributes no TeX.
          const current = nodesGet(tx, parentPath, root)?.[0];
          if (!current || !isElementNode(current)) return;
          const { children } = current;
          const next = children.slice(0, start);
          if (offset) {
            next.push({ ...first, text: first.text.slice(0, offset) });
          }
          next.push(
            ...children.slice(start + 1, leafIdx).filter(isStruckAuthoredText)
          );
          const struck = isStruckAuthoredText(leaf);
          if (struck) {
            next.push({
              ...leaf,
              text: leaf.text.slice(0, closeOffset - 1) + suffix,
            });
          }
          after = next.push(equation);
          next.push(
            !struck && suffix ? { ...leaf, text: suffix } : { text: '' },
            ...children.slice(leafIdx + 1)
          );
          nodesReplaceChildren(tx, [], {
            at: parentPath,
            count: children.length,
            index: 0,
            root,
          });
          nodesInsert(tx, next, { at: [...parentPath, 0], root });
        }
        selectionSet(tx, { offset: 0, path: [...parentPath, after], root });
      }) !== null
    );
  }
  return false;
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
    snapshot,
    state,
  }: Readonly<{
    data?: string;
    editor?: Editor;
    snapshot?: { readonly getData?: (type: string) => string };
    state?: unknown;
  }>) => {
    const resolvedEditor = editor ?? resolveEquationEditorFromTransfer(state);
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
    const children = isContentSlice(slice) ? slice.content : slice;
    if (
      !hasPlugin(editor, 'html') ||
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

const buildMathCommandOverrides = (): readonly Plugin[] => {
  const selectPrevEquationOnDeleteBackward = (tx: Transaction): boolean => {
    const sel = tx.selection();
    if (
      sel?.kind === 'text' &&
      sel.anchor.offset === 0 &&
      sel.anchor.path.length >= 2 &&
      pointEquals(sel.anchor, sel.focus) &&
      sel.anchor.path.at(-1) === 0
    ) {
      const blockIdx = sel.anchor.path.at(-2) ?? 0;
      if (blockIdx <= 0) return false;
      const parentPath = sel.anchor.path.slice(0, -2);
      const selRoot = selectionRoot(sel);
      const prevPath: Path = [...parentPath, blockIdx - 1];
      const prevBlock = nodeGet(tx, prevPath, selRoot);
      if (
        prevBlock &&
        isElementNode(prevBlock) &&
        prevBlock.type === 'equation'
      ) {
        selectionSet(tx, { offset: 0, path: [...prevPath, 0], root: selRoot });
        return true;
      }
    }
    return false;
  };

  return [
    override(Delete, ({ input, next, tx }) => {
      if (
        input &&
        typeof input === 'object' &&
        'at' in input &&
        input.at !== undefined
      ) {
        return next();
      }
      if (input?.direction === 'forward' || input?.reverse === false) {
        return next();
      }
      if (selectPrevEquationOnDeleteBackward(tx)) {
        return true;
      }
      return next();
    }),
    override(InsertText, ({ next, tx }) => {
      const sel = tx.selection();
      const cmdEditor = resolveEditorFromTarget(tx);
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
      nodesInsert(tx, [node], { at: opts.at, root: opts.root });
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
      nodesInsert(tx, [eqNode, { text: '' }], {
        at: opts.at,
        root,
      });
      if (opts.select) {
        const pt = pointsStart(tx, opts.at, root);
        if (pt) selectionSet(tx, pt);
      }
      return true;
    }

    if (isPoint(opts?.at)) {
      if (opts.at.path.length < 2) return false;
    } else {
      if (!sel || sel.kind !== 'text' || sel.anchor.path.length < 2) {
        return false;
      }
      if (!pointEquals(sel.anchor, sel.focus) && !hasExplicitLatex(props)) {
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
      ...(isPoint(opts?.at) ? { at: opts.at } : {}),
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

/** Configuration options for equation plugins. */
export interface EquationPluginOptions {
  readonly inputRules?: readonly PluginInputRule[];
  readonly [key: string]: unknown;
}

const defaultEquationOptions: EquationPluginOptions = {
  inputRules: undefined,
};

function equationPlugin(inline: boolean) {
  const key = inline ? 'inlineEquation' : 'equation';
  const docx = inline ? 'inlineEquation' : 'blockEquation';
  const markdown = inline ? 'inlineMath' : 'math';
  const tag = inline ? 'span' : 'div';
  return defineBuiltinPlugin<EquationPluginOptions>({
    key,
    options: defaultEquationOptions,
    build: ({ options }) => [
      provide(lifecycleFacet, {
        key,
        mount: ({ editor }) => installEquationHtmlRuntime(editor),
      }),
      provide(dataTransferFormatFacet, EQUATION_HTML_TRANSFER_FORMAT),
      nodeSchema(
        {
          properties: { latex: LATEX_STRING_PROP },
          ...(inline ? { inline: true } : {}),
          type: key,
          void: true,
        },
        key
      ),
      schemaContribution(
        {
          element: {
            properties: { latex: LATEX_STRING_PROP },
            void: inline ? 'inline' : 'block',
          },
        },
        key
      ),
      provide(domElementSpecFacet, {
        renderer: (el) => {
          const latex = readEquationLatex(el);
          return {
            attrs: {
              'data-editor-html-equation': inline ? '' : 'block',
              'data-editor-html-equation-latex': latex,
              'data-tex': latex,
            },
            tag,
            void: true,
            ...(inline
              ? {}
              : { foreignSurface: 'foreign-widget' as const, widget: true }),
          };
        },
        type: key,
      }),
      docxRule(key, {
        decode: ({ node }: { node: { latex: string } }) => ({
          children: [{ text: '' }],
          latex: node.latex,
          type: key,
        }),
        encode: ({ node }: { node: EquationElement }) => {
          const latex = readEquationLatex(node);
          return latex
            ? { kind: docx, latex }
            : {
                children: [
                  {
                    kind: 'text',
                    placeholder: 'equation',
                    text: inline ? '[equation]' : '[Empty equation]',
                  },
                ],
                kind: 'paragraph',
              };
        },
        node: docx,
      } as unknown as CodecEntry),
      htmlRule(key, {
        decode: decodeEquationHtmlElement,
        match: inline
          ? [
              { attributes: { 'data-editor-html-equation': true } },
              { tag: 'math' },
            ]
          : [
              { attributes: { 'data-editor-html-equation': 'block' } },
              { attributes: { display: 'block' }, tag: 'math' },
            ],
        priority: inline ? 11 : 12,
        serialize: (node: EquationElement) =>
          serializeEquationNodeHtml(readEquationLatex(node), !inline),
      } as unknown as CodecEntry),
      markdownRule(key, {
        decode: ({ node }: { node: { value: string } }) => ({
          children: [{ text: '' }],
          latex: node.value,
          type: key,
        }),
        encode: ({
          node,
          preserve,
        }: {
          node: EquationElement;
          preserve?: (...keys: readonly string[]) => void;
        }) => {
          preserve?.('latex');
          return { type: markdown, value: readEquationLatex(node) };
        },
        node: markdown,
      } as unknown as CodecEntry),
      plainTextRule(key, {
        encode: ({ node }: { node: EquationElement }) =>
          readEquationLatex(node),
      } as unknown as CodecEntry),
      provide(renderStaticFacet, {
        options,
        render: (node) =>
          `<${tag} data-${inline ? 'inline-' : ''}equation="true">${escapeHtmlText(readEquationLatex(node))}</${tag}>`,
        type: key,
      }),
      ...buildMathCommandOverrides(),
      ...(options.inputRules ?? []).map((rule) =>
        provide(inputRuleFacet, rule)
      ),
    ],
  });
}
/** Headless plugin providing block math equations, commands, and codecs. */
export const MathPlugin =
  /*#__PURE__*/
  equationPlugin(false);
/** Headless plugin providing inline math equation void elements. */
export const InlineEquationPlugin =
  /*#__PURE__*/
  equationPlugin(true);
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

export { MathPlugin as EquationPlugin };
