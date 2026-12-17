import {
  BaseParagraphPlugin,
  type BlockFenceInputRuleConfig,
  createBlockFenceInputRule,
  defineInputRule,
  definePlugin,
  type ElementOf,
  type HtmlMatcher,
  type HtmlPrepareDiagnosticInput,
  inputRuleVeto,
  locateAt,
  matchDelimitedInline,
  type NodeInsertOptions,
  type PluginFormatRegistry,
  type PluginReference,
  PLUGINS,
  property,
  type SelectionInputRuleContext,
  txLocate,
} from '../../core';
import {
  getCaretInline,
  selectAfterInline,
} from '../../internal/plugin/inlineInsertion';
import { isHtmlBlockElement } from '../../lib/plugins/html/htmlDom';
import {
  compileMatcher,
  isHtmlContainerBoundary,
  isHtmlMappedBlock,
  matches,
} from '../../lib/plugins/html/htmlMatcher.internal';
import { type MathmlTex, rebuildTexFromMathml } from './mathmlTex.internal';

const MATH_DELIMITERS = ['$', '¥', '￥', '＄'] as const;
const MATH_DELIMITER_SET: ReadonlySet<string> = new Set(MATH_DELIMITERS);
const isMathDelimiter = (char: string | undefined): boolean =>
  char !== undefined && MATH_DELIMITER_SET.has(char);

const INLINE_EQUATION_BOUNDARY_RE =
  /[\s([{'`“‘（【《〈「『〔［｛，。、；：！？—…·"\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const INLINE_EQUATION_FOLLOW_RE =
  /[\s)\]}:;,.!?'`”’）】》〉」』〕］｝，。、；：！？—…·"\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const PURE_CURRENCY_AMOUNT_RE = /^\d[\d,.]*$/;
const LATEX_TEXT_COMMAND_RE =
  /\\(?:text|mathrm|mathbf|mathit|operatorname|mbox)\{[^{}]*\}/g;
const CJK_OR_FULLWIDTH_PROSE_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。、；：！？（）【】《》〈〉「」『』〔〕［］｛｝“”‘’—…·]/u;
const DANGLING_MATH_TRAIL_RE = /[=<>~,:;([{\\/–—→≈]$/;

const findLastMathDelimiter = (text: string) => {
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const char = text[index];

    if (isMathDelimiter(char)) {
      return { char, index };
    }
  }

  return undefined;
};

const isCurrencyOrProseMathContent = (content: string): boolean => {
  if (PURE_CURRENCY_AMOUNT_RE.test(content)) return true;
  if (DANGLING_MATH_TRAIL_RE.test(content)) return true;
  if (
    (content.endsWith('+') && !content.endsWith('^+')) ||
    (content.endsWith('-') && !content.endsWith('^-'))
  ) {
    return true;
  }

  return CJK_OR_FULLWIDTH_PROSE_RE.test(
    content.replace(LATEX_TEXT_COMMAND_RE, '')
  );
};

const matchDefaultMathBlockFence = (
  context: SelectionInputRuleContext,
  block: PluginReference | string | undefined,
  expectedLength: 1 | 2
) => {
  const { editor } = context;
  const selection = editor.read.selection();

  if (!context.isCollapsed || !selection) return undefined;

  const blockEntry = context.getBlockEntry();

  if (!blockEntry) return undefined;

  const [blockNode, path] = blockEntry;

  if (block) {
    const plugin = editor.plugin(block);

    if (!plugin.installed || !plugin.schema || !('type' in plugin.schema)) {
      return undefined;
    }

    if (blockNode.type !== plugin.schema.type) return undefined;
  }

  const endPoint = editor.read.points.end(path);

  if (!endPoint || !editor.read.points.isEnd(selection.focus, path)) {
    return undefined;
  }

  const range = context.getBlockStartRange();
  const blockText = context.getBlockStartText();

  if (
    !range ||
    blockText === undefined ||
    blockText.length !== expectedLength ||
    !Array.from(blockText).every(isMathDelimiter)
  ) {
    return undefined;
  }

  return { path, range, text: blockText };
};
const EQUATION_ATTRIBUTES = [
  'data-editor-html-equation',
  'data-editor-html-equation-latex',
] as const;
const EQUATION_SELECTOR = 'math, [data-editor-html-equation]';
const BLOCK_EQUATION_MATCH = [
  { attributes: { 'data-editor-html-equation': 'block' } },
  { attributes: { display: 'block' }, tag: 'math' },
] as const satisfies readonly HtmlMatcher[];
const BLOCK_EQUATION_MATCHERS = BLOCK_EQUATION_MATCH.map((matcher, index) =>
  compileMatcher(PLUGINS.equation, matcher, index)
);

const readEquationTex = (element: Element) => {
  const latex = element.getAttribute('data-editor-html-equation-latex');

  if (latex !== null) return latex;
  for (const annotation of element.querySelectorAll(
    'annotation[encoding="application/x-tex"]'
  )) {
    if (annotation.closest('math') === element) {
      return annotation.textContent ?? '';
    }
  }
  if (
    !element
      .getAttribute('typeof')
      ?.split(/[\t\n\f\r ]+/u)
      .includes('mw:Extension/math')
  ) {
    return undefined;
  }
  try {
    const tex = JSON.parse(element.getAttribute('data-mw') ?? '')?.body?.extsrc;

    return typeof tex === 'string' ? tex : undefined;
  } catch {
    return undefined;
  }
};

const BLANK_TEXT = /^[\t\n\f\r ]*$/u;

const holdsOnly = (parent: Element, keeps: (node: Node) => boolean) =>
  Array.from(parent.childNodes).every(
    (node) =>
      keeps(node) ||
      (node.nodeType === 3 && BLANK_TEXT.test(node.textContent ?? ''))
  );

// KaTeX writes a formula as its MathML beside its drawn glyphs.
const readKatexOutputMath = (katex: Element) => {
  const maths = katex.querySelectorAll('math');
  const math = maths[0];
  const mathml = math?.parentElement;

  if (
    maths.length !== 1 ||
    mathml?.parentElement !== katex ||
    !mathml.classList.contains('katex-mathml') ||
    !holdsOnly(mathml, (node) => node === math) ||
    !holdsOnly(
      katex,
      (node) =>
        node === mathml ||
        (node.nodeType === 1 &&
          (node as Element).classList.contains('katex-html'))
    )
  ) {
    return undefined;
  }

  return math;
};

const SHOWN_SIBLINGS_READ = 2;

// MathJax 2 writes a formula's letters as text in one hidden element beside
// its MathML, so a formula rebuilt from that MathML would paste twice.
const findDrawnBesideLetters = (root: Element, maths: readonly Element[]) => {
  const blank = new Map<Node, boolean>();
  const shown = new Map<Node, Node[]>();
  const isBlank = (node: Node): boolean => {
    let known = blank.get(node);

    if (known === undefined) {
      known = true;
      if (node.nodeType === 3) known = BLANK_TEXT.test(node.nodeValue ?? '');
      else if (node.nodeType === 1) {
        for (const child of node.childNodes) {
          if (!isBlank(child)) {
            known = false;
            break;
          }
        }
      }
      blank.set(node, known);
    }

    return known;
  };
  const shownChildren = (parent: Node) => {
    let children = shown.get(parent);

    if (children === undefined) {
      children = [];
      for (const child of parent.childNodes) {
        if (children.length > SHOWN_SIBLINGS_READ) break;
        if (!isBlank(child)) children.push(child);
      }
      shown.set(parent, children);
    }

    return children;
  };
  const isDrawnBesideLetters = (math: Element) => {
    for (let child = math; child !== root;) {
      const parent = child.parentElement;

      if (!parent) return false;
      const [other, second] = shownChildren(parent).filter(
        (node) => node !== child
      );

      if (second) return false;
      if (other) {
        return (
          other.nodeType === 1 &&
          (other as Element).getAttribute('aria-hidden') === 'true'
        );
      }
      child = parent;
    }

    return false;
  };

  return new Set(maths.filter(isDrawnBesideLetters));
};

const listOf = (items: readonly string[], last: string, separator = ',') =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(`${separator} `)}${separator === ',' ? '' : separator} ${last} ${items.at(-1)}`;

const rebuildWarning = (
  rebuilt: Exclude<MathmlTex, { kind: 'refused' }>
): HtmlPrepareDiagnosticInput => {
  const lost =
    rebuilt.kind === 'approximate'
      ? ` without its ${listOf(rebuilt.lost, 'and')}`
      : '';
  const picks =
    rebuilt.picks.length === 0
      ? ''
      : `${lost ? ',' : ''} and picked ${listOf(
          rebuilt.picks.map(
            ({ name, others }) => `${name} over ${listOf(others, 'or')}`
          ),
          'and',
          ';'
        )}`;

  return {
    action: 'replaced',
    kind: rebuilt.kind === 'approximate' ? 'style' : 'attribute',
    message: `Plate HTML decode rebuilt the TeX of <math> from its MathML${lost}${picks}.`,
  };
};

const prepareEquationHtml = ({
  document,
  registry,
  report,
}: Readonly<{
  document: Document;
  registry: PluginFormatRegistry;
  report: (diagnostic: HtmlPrepareDiagnosticInput) => void;
}>) => {
  const { body } = document;

  if (!body.querySelector(EQUATION_SELECTOR)) return;

  const hasBlock = registry.has(PLUGINS.equation);
  const hasInline = registry.has(PLUGINS.inlineEquation);
  const hasLink = registry.has(PLUGINS.link);
  const isTaken = (element: Element & ElementCSSInlineStyle) =>
    hasInline ||
    (hasBlock &&
      BLOCK_EQUATION_MATCHERS.some((matcher) => matches(element, matcher)));
  const formulas = Array.from(body.querySelectorAll('math'))
    .filter((math) => !math.parentElement?.closest('math'))
    .map((math) => ({
      block: math.getAttribute('display') === 'block',
      math,
    }));

  const hasVisibleContent = (node: globalThis.Node): boolean => {
    if (node.nodeType === 3) return (node.textContent ?? '').trim().length > 0;
    if (node.nodeType !== 1) return false;

    const el = node as Element;

    if (el.hasAttribute('data-editor-spacer')) return false;
    if (el.tagName === 'BR') {
      return !el.classList.contains('Apple-interchange-newline');
    }
    if (
      isHtmlMappedBlock(el) ||
      el.tagName === 'IMG' ||
      el.tagName === 'HR' ||
      el.tagName === 'TABLE' ||
      el.localName === 'math' ||
      el.tagName === 'VIDEO' ||
      el.tagName === 'AUDIO' ||
      el.tagName === 'IFRAME' ||
      el.tagName === 'CANVAS'
    ) {
      return true;
    }

    return Array.from(el.childNodes).some(hasVisibleContent);
  };

  const containsBlockOrMappedBlock = (node: globalThis.Node): boolean => {
    if (node.nodeType !== 1) return false;

    const el = node as Element;

    if (el.hasAttribute('data-editor-spacer')) return false;
    if (isHtmlBlockElement(el) || isHtmlMappedBlock(el)) return true;

    return Array.from(el.childNodes).some(containsBlockOrMappedBlock);
  };

  const isInListItemHead = (math: Element) => {
    let container: Element | null = math.parentElement;

    while (
      container &&
      container.tagName !== 'LI' &&
      !isHtmlContainerBoundary(container)
    ) {
      container = container.parentElement;
    }

    if (container?.tagName !== 'LI') return false;

    let current: Element | null = math;

    while (current && current !== container) {
      const currentIsBlock = current !== math && isHtmlBlockElement(current);

      for (
        let sibling = current.previousSibling;
        sibling;
        sibling = sibling.previousSibling
      ) {
        if (!hasVisibleContent(sibling)) continue;
        if (containsBlockOrMappedBlock(sibling)) return false;
        if (currentIsBlock) return false;
      }
      current = current.parentElement;
    }

    return true;
  };

  for (const { block, math } of formulas) {
    if (
      block &&
      (!hasBlock ||
        math.closest('h1, h2, h3, h4, h5, h6') ||
        isInListItemHead(math))
    ) {
      math.removeAttribute('display');
    }
  }
  const katexes = Array.from(body.querySelectorAll('span.katex')).flatMap(
    (katex) => {
      const math =
        readEquationTex(katex) === undefined
          ? readKatexOutputMath(katex)
          : undefined;

      return math ? [{ katex, math }] : [];
    }
  );
  const katexMaths = new Set(katexes.map(({ math }) => math));
  const carriesTex = (math: Element) => {
    for (
      let carrier = math.parentElement?.closest('[data-editor-html-equation]');
      carrier;
      carrier = carrier.parentElement?.closest('[data-editor-html-equation]')
    ) {
      if (readEquationTex(carrier) !== undefined) return true;
    }

    return false;
  };
  const warnings = new Map<Element, HtmlPrepareDiagnosticInput>();
  const refusals = new Map<Element, string>();
  const besideLetters = findDrawnBesideLetters(
    body,
    formulas.flatMap(({ math }) => (katexMaths.has(math) ? [] : [math]))
  );

  for (const { math } of formulas) {
    if (
      readEquationTex(math) !== undefined ||
      !isTaken(math) ||
      carriesTex(math) ||
      besideLetters.has(math)
    ) {
      continue;
    }
    const rebuilt = rebuildTexFromMathml(
      math,
      math.getAttribute('display') === 'block' ? 'block' : 'inline'
    );

    if (rebuilt.kind === 'refused') {
      refusals.set(math, rebuilt.element.localName);
      continue;
    }
    math.setAttribute('data-editor-html-equation-latex', rebuilt.tex);
    if (rebuilt.kind === 'approximate' || rebuilt.picks.length > 0) {
      warnings.set(math, rebuildWarning(rebuilt));
    }
  }
  const kept = new Set<Element>();
  const dropped = new Set<Element>();
  const unwrapped = new Set<Element>();
  const indents: Array<readonly [Element, string]> = [];

  for (const element of Array.from(
    body.querySelectorAll<HTMLElement | MathMLElement>(EQUATION_SELECTOR)
  )) {
    let outer = element.parentElement?.closest(EQUATION_SELECTOR);

    while (outer && !kept.has(outer) && !dropped.has(outer)) {
      outer = outer.parentElement?.closest(EQUATION_SELECTOR);
    }
    if (outer) continue;
    const isMath = element.localName === 'math';
    const refused = refusals.get(element);
    const reason = isTaken(element)
      ? readEquationTex(element) === undefined
        ? refused
          ? `whose <${refused}> has no TeX form`
          : 'which holds no TeX source'
        : undefined
      : 'which has no equation plugin to take it';

    if (reason) {
      if (isMath) {
        report({
          action: 'dropped',
          element,
          kind: 'element',
          message: `Plate HTML decode dropped <math>, ${reason}.`,
        });
        dropped.add(element);
      }
      continue;
    }
    kept.add(element);

    const warning = warnings.get(element);

    if (warning) report({ ...warning, element });

    let link = hasLink ? element.closest('a') : null;

    while (link && unwrapped.has(link)) {
      link = link.parentElement?.closest('a') ?? null;
    }
    if (link?.getAttribute('href')) {
      report({
        action: 'unwrapped',
        element: link,
        kind: 'attribute',
        message:
          'Plate HTML decode removed the link around an equation, because a link holds only text.',
      });
      unwrapped.add(link);
    }

    const indent = element
      .closest('p')
      ?.getAttribute('data-editor-html-indent');

    if (
      isMath &&
      element.getAttribute('display') === 'block' &&
      indent &&
      !element.hasAttribute('data-editor-html-indent')
    ) {
      indents.push([element, indent]);
    }
  }

  for (const { katex, math } of katexes) {
    const carrier = katex.closest('[data-editor-html-equation]');

    if (!kept.has(math) && !(carrier && kept.has(carrier))) continue;
    const display = katex.parentElement;
    const target =
      display?.classList.contains('katex-display') &&
      holdsOnly(display, (node) => node === katex)
        ? display
        : katex;

    target.replaceWith(math);
  }
  for (const math of dropped) math.remove();
  for (const link of unwrapped) {
    link.replaceWith(...Array.from(link.childNodes));
  }
  for (const [math, indent] of indents) {
    math.setAttribute('data-editor-html-indent', indent);
  }
};

const decodeEquationHtml = ({
  element,
  preserve,
}: Readonly<{
  element: Element;
  preserve: (...attributes: readonly string[]) => void;
}>) => {
  const latex = readEquationTex(element);

  if (latex === undefined) return undefined;
  preserve(...EQUATION_ATTRIBUTES);

  return { children: [{ text: '' }], latex };
};

export const BaseEquationPlugin = definePlugin(PLUGINS.equation, {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ node }) => ({
          children: [{ text: '' }],
          latex: node.latex,
          type,
        }),
        encode: ({ node }) =>
          node.latex
            ? { kind: 'blockEquation', latex: node.latex }
            : {
                children: [
                  {
                    kind: 'text',
                    placeholder: 'equation',
                    text: '[Empty equation]',
                  },
                ],
                kind: 'paragraph',
              },
        node: 'blockEquation',
      },
      html: {
        decode: decodeEquationHtml,
        encode: ({ content, node, preserve }) => {
          preserve('latex');

          return {
            attributes: {
              'data-editor-html-equation': 'block',
              'data-editor-html-equation-latex': node.latex,
            },
            children: [content, { text: `$$${node.latex}$$` }],
            tag: 'div',
          };
        },
        match: BLOCK_EQUATION_MATCH,
        prepareDocument: prepareEquationHtml,
        priority: 12,
      },
      plainText: {
        encode: ({ node }) => node.latex,
      },
      markdown: {
        node: 'math',
        decode: ({ node }) => ({
          children: [{ text: '' }],
          latex: node.value,
          type,
        }),
        encode: ({ node, preserve }) => {
          preserve('latex');

          return { type: 'math', value: node.latex };
        },
      },
    }),
  schema: {
    element: {
      properties: {
        latex: property.string({ default: '', omitDefault: false }),
      },
      void: 'block',
    },
  },
}).extend(({ schema: { type } }) => ({
  contributions: [inputRuleVeto.of({ element: type })],
}));

export const BaseInlineEquationPlugin = definePlugin(PLUGINS.inlineEquation, {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ node }) => ({
          children: [{ text: '' }],
          latex: node.latex,
          type,
        }),
        encode: ({ node }) =>
          node.latex
            ? { kind: 'inlineEquation', latex: node.latex }
            : {
                kind: 'text',
                placeholder: 'equation',
                text: '[equation]',
              },
        node: 'inlineEquation',
      },
      html: {
        decode: decodeEquationHtml,
        encode: ({ content, node, preserve }) => {
          preserve('latex');

          return {
            attributes: {
              'data-editor-html-equation': true,
              'data-editor-html-equation-latex': node.latex,
            },
            children: [content, { text: `$${node.latex}$` }],
            tag: 'span',
          };
        },
        match: [
          { attributes: { 'data-editor-html-equation': true } },
          { tag: 'math' },
        ],
        prepareDocument: prepareEquationHtml,
        priority: 11,
      },
      plainText: {
        encode: ({ node }) => node.latex,
      },
      markdown: {
        node: 'inlineMath',
        decode: ({ node }) => ({
          children: [{ text: '' }],
          latex: node.value,
          type,
        }),
        encode: ({ node, preserve }) => {
          preserve('latex');

          return { type: 'inlineMath', value: node.latex };
        },
      },
    }),
  schema: {
    element: {
      properties: {
        latex: property.string({ default: '', omitDefault: false }),
      },
      void: 'inline',
    },
  },
}).extend(({ schema: { type } }) => ({
  contributions: [inputRuleVeto.of({ element: type })],
  update: ({ tx }) => ({
    insert: txLocate(
      locateAt(1),
      ({ latex }: { latex?: string } = {}, options: NodeInsertOptions = {}) => {
        tx.nodes.insert(
          {
            children: [{ text: '' }],
            latex: latex ?? tx.text.string(),
            type,
          },
          options
        );
      }
    ),
  }),
}));

export type BlockEquationElement = ElementOf<typeof BaseEquationPlugin>;
export type InlineEquationElement = ElementOf<typeof BaseInlineEquationPlugin>;
export type EquationElement = BlockEquationElement | InlineEquationElement;

type InlineMathMatch = {
  deleteRange: NonNullable<
    ReturnType<typeof matchDelimitedInline>
  >['deleteRange'];
  latex: string;
};

export const MathRules = (() => {
  type CommonOptions = {
    enabled?: (context: SelectionInputRuleContext) => boolean;
    priority?: number;
  };

  const blockRule = ({
    block = BaseParagraphPlugin,
    enabled,
    fence = '$$',
    on,
    priority = 100,
  }: CommonOptions & {
    block?: PluginReference | string;
    fence?: string;
    on: 'break' | 'match';
  }) => {
    const isEnabled = (context: SelectionInputRuleContext) =>
      context.editor.plugin(BaseEquationPlugin).installed &&
      (!enabled || enabled(context));
    const apply: BlockFenceInputRuleConfig['apply'] = (
      { editor, tx },
      match
    ) => {
      tx.nodes.remove({ at: match.path });
      tx.nodes.insert(
        {
          children: [{ text: '' }],
          latex: '',
          type: editor.plugin(BaseEquationPlugin).schema.type,
        },
        {
          at: match.path,
          select: true,
        }
      );

      return undefined;
    };

    if (fence !== '$$') {
      return createBlockFenceInputRule({
        apply,
        block,
        enabled: isEnabled,
        fence,
        on,
        priority,
      });
    }

    if (on === 'break') {
      return defineInputRule({
        apply,
        enabled: isEnabled,
        priority,
        resolve: (context) => matchDefaultMathBlockFence(context, block, 2),
        target: 'insertBreak',
      });
    }

    return defineInputRule({
      apply,
      enabled: isEnabled,
      priority,
      resolve: (context) =>
        isMathDelimiter(context.text)
          ? matchDefaultMathBlockFence(context, block, 1)
          : undefined,
      target: 'insertText',
      trigger: MATH_DELIMITERS,
    });
  };

  const inline = ({ enabled, priority }: CommonOptions = {}) =>
    defineInputRule(BaseInlineEquationPlugin, {
      target: 'insertText',
      trigger: MATH_DELIMITERS,
      priority,
      enabled: (context) =>
        context.editor.plugin(BaseInlineEquationPlugin).installed &&
        (!enabled || enabled(context)),
      resolve: (context) => {
        const textBefore = context.getBlockStartText();

        if (!textBefore) return undefined;

        const opener = findLastMathDelimiter(textBefore);

        if (!opener) return undefined;
        if (opener.index > 0 && isMathDelimiter(textBefore[opener.index - 1])) {
          return undefined;
        }

        const match = matchDelimitedInline(context, {
          boundaryRe: INLINE_EQUATION_BOUNDARY_RE,
          followRe: INLINE_EQUATION_FOLLOW_RE,
          open: opener.char,
          requireClosingDelimiter: false,
          trim: 'reject',
        });

        if (!match) return undefined;
        if (
          (opener.char !== '$' || context.text !== '$') &&
          isCurrencyOrProseMathContent(match.content)
        ) {
          return undefined;
        }

        const inlineEquation = {
          children: [{ text: '' }],
          latex: match.content,
          type: context.editor.plugin(BaseInlineEquationPlugin).schema.type,
        };

        if (
          !context.editor.read.schema.canWrap(inlineEquation, {
            at: match.deleteRange.anchor,
          })
        ) {
          return undefined;
        }

        return {
          deleteRange: match.deleteRange,
          latex: match.content,
        } satisfies InlineMathMatch;
      },
      apply: ({ editor, tx }, match) => {
        const { type } = editor.plugin(BaseInlineEquationPlugin).schema;

        tx.text.delete({ at: match.deleteRange });
        tx.selection.set(match.deleteRange.anchor);
        tx.nodes.insert({
          children: [{ text: '' }],
          latex: match.latex,
          type,
        });

        const inlinePath = getCaretInline(tx, type);

        if (inlinePath) selectAfterInline(tx, inlinePath);
      },
    });

  return {
    markdown: (
      options:
        | (NonNullable<Parameters<typeof inline>[0]> & { variant: '$' })
        | (Parameters<typeof blockRule>[0] & { variant: '$$' })
    ) => {
      if (options.variant === '$$') {
        const { variant: _, ...ruleOptions } = options;

        return blockRule(ruleOptions);
      }

      const { variant: _, ...ruleOptions } = options;

      return inline(ruleOptions);
    },
  };
})();
