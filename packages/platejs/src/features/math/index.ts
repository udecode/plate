import {
  blockOf,
  createBlockInputRule,
  dataTransferFormatFacet,
  defineInputRule,
  definePlugin,
  Delete,
  docxRule,
  domElementSpecFacet,
  draw,
  type Editor,
  elementOf,
  type ElementNode,
  ends,
  findAbove,
  htmlRule,
  type InputRule,
  insertBlocks,
  InsertText,
  isCollapsed,
  isElementNode,
  type Json,
  type NodeKey,
  nodeSchema,
  override,
  plainTextRule,
  type Plugin,
  type Point,
  point,
  type Props,
  provide,
  rangeOf,
  renderStaticFacet,
  replace,
  select,
  setBlock,
  setProps,
  type Span,
  span,
  textOf,
  type Transaction,
} from '../../core';
import { escapeHtmlText } from '../../core/render-values';
import {
  decodeEquationHtml,
  equationTransferFormat,
  prepareEquationHtml,
  encodeEquationHtml,
} from './equationHtml.internal';
import { readMathml } from './mathmlSource.internal';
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
    const math = readMathml(mathOrHtml);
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

const readEquationLatex = (node: Readonly<Record<string, unknown>>): string =>
  typeof node.latex === 'string'
    ? node.latex
    : typeof node.tex === 'string'
      ? node.tex
      : '';

const hasExplicitLatex = (props?: Readonly<Record<string, unknown>>): boolean =>
  Boolean(
    props && (typeof props.latex === 'string' || typeof props.tex === 'string')
  );

const EQUATION_TYPES = new Set([
  'equation',
  'inlineEquation',
  'inline_equation',
]);

const normalizeEquationPatch = (
  patch: Readonly<Record<string, Json>> | undefined
): Props => {
  if (!patch) return {};
  const next: Record<string, Json> = { ...patch };
  if (typeof patch.latex === 'string' && patch.tex === undefined) {
    next.tex = patch.latex;
  } else if (typeof patch.tex === 'string' && patch.latex === undefined) {
    next.latex = patch.tex;
  }
  return next;
};

const runMathTx = (
  target: Editor | Transaction,
  run: (tx: Transaction) => boolean
): boolean => {
  if ('step' in target && 'start' in target) return run(target);
  let ok = false;
  return (
    target.update((tx) => {
      ok = run(tx);
    }) !== null && ok
  );
};

const resolveEquationKey = (
  tx: Transaction,
  types: readonly string[],
  at?: NodeKey | Span
): NodeKey | null => {
  if (typeof at === 'string') {
    const el = elementOf(tx, at);
    return el && types.includes(el.node.type) ? el.key : null;
  }
  const sel = tx.state.selection;
  if (sel?.kind === 'node') {
    for (const k of sel.keys) {
      const el = elementOf(tx, k);
      if (el && types.includes(el.node.type)) return el.key;
    }
  }
  const targetPoint = at?.anchor ?? rangeOf(sel)?.anchor;
  if (!targetPoint) return null;
  const above = findAbove(tx, (n) => types.includes(n.type), targetPoint);
  return above?.key ?? null;
};

const buildMathCommandOverrides = (): readonly Plugin[] => [
  override(Delete, ({ input, next, tx }) => {
    if (!input.backward) return next();
    const range = rangeOf(tx.state.selection);
    if (!range || !isCollapsed(range)) return next();
    const block = blockOf(tx, range.focus);
    if (!block || range.focus.pos !== block.start || block.at <= 0) {
      return next();
    }
    const prevPos = block.at - 1;
    for (const [key, , node] of tx.state.doc.nodes(
      span(prevPos, prevPos + 1, block.root)
    )) {
      if (isElementNode(node) && node.type === 'equation') {
        select(tx, { kind: 'node', keys: [key] });
        return true;
      }
    }
    return next();
  }),
  override(InsertText, ({ next, tx }) => {
    const range = rangeOf(tx.state.selection);
    if (
      range &&
      findAbove(tx, (node) => EQUATION_TYPES.has(node.type), range.anchor)
    ) {
      return false;
    }
    return next();
  }),
];

/** Placement options when inserting or upserting a block equation. */
export interface BlockEquationInsertOptions {
  readonly after?: NodeKey | Point;
  readonly at?: NodeKey | Point;
  readonly before?: NodeKey | Point;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}

/** Placement options when inserting an inline equation. */
export interface InlineEquationInsertOptions {
  readonly at?: Point | Span;
  readonly select?: boolean;
}

/** Inserts a block-level equation element on `target`. */
export function equationInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: BlockEquationInsertOptions
): boolean {
  return runMathTx(target, (tx) => {
    const latex = props ? readEquationLatex(props) : '';
    const node: ElementNode = {
      ...props,
      children: [],
      latex,
      type: 'equation',
    };
    const cur = blockOf(tx);
    if (
      !opts?.at &&
      !opts?.before &&
      !opts?.after &&
      (opts?.replaceEmpty ?? true) &&
      cur &&
      cur.node.type === 'paragraph' &&
      textOf(tx, cur.key).length === 0
    ) {
      replace(tx, cur.at, cur.end + 1, cur.root, [node]);
      return true;
    }
    const anchor =
      opts?.before ??
      opts?.after ??
      opts?.at ??
      cur?.key ??
      point(tx.state.doc.size(opts?.root), opts?.root);
    insertBlocks(tx, [node], anchor, opts?.before ? 'before' : 'after');
    return true;
  });
}

/** Updates properties on the targeted or active block equation on `target`. */
export function equationSet(
  target: Editor | Transaction,
  patch: Readonly<Record<string, Json>>,
  opts?: { readonly at?: NodeKey | Span }
): boolean {
  return runMathTx(target, (tx) => {
    const key = resolveEquationKey(tx, ['equation'], opts?.at);
    if (!key) return false;
    const normalized = normalizeEquationPatch(patch);
    if (Object.keys(normalized).length === 0) return false;
    setProps(tx, key, normalized);
    return true;
  });
}

/** Inserts or upserts a block-level equation element on `target`. */
export function equationUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: BlockEquationInsertOptions
): boolean {
  return equationInsert(target, props, { replaceEmpty: true, ...opts });
}

/** Inserts an inline equation element on `target`. */
export function inlineEquationInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: InlineEquationInsertOptions
): boolean {
  return runMathTx(target, (tx) => {
    const targetSpan =
      opts?.at !== undefined
        ? 'pos' in opts.at
          ? { anchor: opts.at, focus: opts.at }
          : opts.at
        : rangeOf(tx.state.selection);
    if (!targetSpan) return false;
    const { from, to, root } = ends(targetSpan);
    let latex = props ? readEquationLatex(props) : '';
    if (!isCollapsed(targetSpan) && !hasExplicitLatex(props)) {
      latex = textOf(tx, targetSpan);
    }
    const eqNode: ElementNode = {
      ...props,
      children: [],
      latex,
      type: 'inlineEquation',
    };
    replace(tx, from, to, root, [eqNode]);
    if (opts?.select !== false) {
      select(tx, point(from + 1, root));
    }
    return true;
  });
}

/** Updates properties on the targeted or active inline equation on `target`. */
export function inlineEquationSet(
  target: Editor | Transaction,
  patch: Readonly<Record<string, Json>>,
  opts?: { readonly at?: NodeKey | Span }
): boolean {
  return runMathTx(target, (tx) => {
    const key = resolveEquationKey(
      tx,
      ['inlineEquation', 'inline_equation'],
      opts?.at
    );
    if (!key) return false;
    const normalized = normalizeEquationPatch(patch);
    if (Object.keys(normalized).length === 0) return false;
    setProps(tx, key, normalized);
    return true;
  });
}

/** Updates an existing inline equation or inserts a new one on `target`. */
export function inlineEquationUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: InlineEquationInsertOptions & { readonly at?: NodeKey | Point | Span }
): boolean {
  return runMathTx(target, (tx) => {
    const existing =
      typeof opts?.at === 'string'
        ? resolveEquationKey(tx, ['inlineEquation', 'inline_equation'], opts.at)
        : resolveEquationKey(
            tx,
            ['inlineEquation', 'inline_equation'],
            opts?.at && 'anchor' in opts.at ? opts.at : undefined
          );
    if (existing) {
      const normalized = normalizeEquationPatch(props);
      if (Object.keys(normalized).length > 0) {
        setProps(tx, existing, normalized);
      }
      return true;
    }
    return inlineEquationInsert(
      tx,
      props,
      typeof opts?.at === 'string' ? undefined : opts
    );
  });
}

/** Configuration options for equation plugins. */
export interface EquationPluginOptions {
  readonly inputRules?: readonly InputRule[];
  readonly [key: string]: unknown;
}

function equationPlugin(inline: boolean) {
  const key = inline ? 'inlineEquation' : 'equation';
  const docx = inline ? 'inlineEquation' : 'blockEquation';
  const tag = inline ? 'span' : 'div';
  return definePlugin<EquationPluginOptions>({
    build: ({ options }) => [
      nodeSchema(
        {
          defaults: { latex: '' },
          ...(inline ? { inline: true } : {}),
          properties: {
            latex: { kind: 'string' },
            tex: { kind: 'string' },
          },
          type: key,
          void: true,
        },
        key
      ),
      provide(dataTransferFormatFacet, equationTransferFormat),
      provide(domElementSpecFacet, {
        renderer: (el) => {
          const latex = readEquationLatex(el);
          return draw({
            attrs: {
              'data-editor-html-equation': inline ? '' : 'block',
              'data-editor-html-equation-latex': latex,
              'data-tex': latex,
            },
            children: [],
            tag,
          });
        },
        type: key,
      }),
      docxRule(key, {
        decode: ({ node }: { node: { latex: string } }) => ({
          children: [],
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
      }),
      htmlRule(key, {
        decode: decodeEquationHtml,
        match: inline
          ? [
              { attributes: { 'data-editor-html-equation': true } },
              { tag: 'math' },
            ]
          : [
              { attributes: { 'data-editor-html-equation': 'block' } },
              { attributes: { display: 'block' }, tag: 'math' },
            ],
        prepareDocument: prepareEquationHtml,
        priority: inline ? 11 : 12,
        encode: ({
          node,
          preserve,
        }: {
          node: EquationElement;
          preserve: (...keys: string[]) => void;
        }) => {
          preserve('latex');
          return encodeEquationHtml(readEquationLatex(node), inline);
        },
      }),
      plainTextRule(key, {
        encode: ({ node }) => readEquationLatex(node),
      }),
      provide(renderStaticFacet, {
        options,
        render: (node) =>
          `<${tag} data-${inline ? 'inline-' : ''}equation="true">${escapeHtmlText(readEquationLatex(node))}</${tag}>`,
        type: key,
      }),
      ...buildMathCommandOverrides(),
      ...(options.inputRules ?? []).flatMap((rule) =>
        defineInputRule({ ...rule, pluginKey: rule.pluginKey ?? key })
      ),
    ],
    key,
    options: {},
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
): InputRule => ({
  enabled:
    typeof opts?.enabled === 'function'
      ? (opts.enabled as InputRule['enabled'])
      : undefined,
  match: /(?<![\w$])\$([^\s$](?:[^$]*?[^\s$])?)\$$/,
  pluginKey: 'inlineEquation',
  run: ({ match, range, tx }) => {
    const latex = match[1];
    if (!latex || latex.includes('\uFFFC')) return false;
    const { from, to, root } = ends(range);
    if (findAbove(tx, 'link', point(from, root))) return false;
    replace(tx, from, to, root, [
      { children: [], latex, type: 'inlineEquation' },
    ]);
    select(tx, point(from + 1, root));
    return true;
  },
});

const createBlockMathRule = (
  opts?: Readonly<Record<string, unknown>>
): InputRule => {
  const fence = typeof opts?.fence === 'string' ? opts.fence : '$$';
  const onBreak = opts?.on === 'break';
  return createBlockInputRule({
    enabled:
      typeof opts?.enabled === 'function'
        ? (opts.enabled as InputRule['enabled'])
        : undefined,
    match: fence,
    ...(onBreak ? { on: 'break' as const } : {}),
    pluginKey: 'equation',
    run: ({ block, tx }) => {
      setBlock(
        tx,
        { latex: '', type: 'equation' },
        span(block.start, block.start, block.root)
      );
      return true;
    },
  });
};

/** Input rule factories converting LaTeX delimiters into math equations. */
export const MathRules = Object.freeze({
  block: (opts?: Readonly<Record<string, unknown>>) =>
    createBlockMathRule(opts),
  inline: (opts?: Readonly<Record<string, unknown>>) =>
    createInlineMathRule(opts),
  markdown: (opts?: Readonly<Record<string, unknown>>) =>
    opts?.variant === '$$'
      ? createBlockMathRule(opts)
      : createInlineMathRule(opts),
});

export { MathPlugin as EquationPlugin };
