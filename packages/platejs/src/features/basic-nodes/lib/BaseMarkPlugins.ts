import {
  definePlugin,
  createMarkInputRule,
  type InsertTextInputRule,
  type MarkInputRuleConfig,
  type MarkInputRuleMatch,
  property,
  PLUGINS,
} from '../../../core';
import {
  inputRulePluginVeto,
  rangeHasVetoedMark,
} from '../../../lib/plugins/input-rules/inputRuleVeto.internal';
import {
  createMarkInputRuleInternal,
  type MarkSpanAcceptor,
} from '../../../lib/plugins/input-rules/markInputRule.internal';

const findHtmlParentElement = (
  element: HTMLElement | null,
  nodeName: string
): HTMLElement | null => {
  if (!element || element.nodeName === nodeName) return element;

  return findHtmlParentElement(element.parentElement, nodeName);
};

const HEAVY_WEIGHT = 600;

const BOLD_WEIGHT = 700;

const BOLD_TAGS = new Set(['B', 'STRONG']);

const BOLD_BLOCK_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TH']);

const bolderWeight = (parent: number) =>
  parent < 350 ? 400 : parent < 550 ? 700 : Math.max(parent, 900);

const lighterWeight = (parent: number) =>
  parent < 100 ? parent : parent < 550 ? 100 : parent < 750 ? 400 : 700;

const CSS_NUMBER = /^\+?(\d+|\d*\.\d+)(e[+-]?\d+)?$/;

const statedWeight = (element: Element) =>
  (element as HTMLElement).style?.fontWeight?.trim().toLowerCase() ?? '';

const absoluteWeight = (value: string) => {
  if (value === 'normal' || value === 'initial') return 400;
  if (value === 'bold') return BOLD_WEIGHT;
  if (!CSS_NUMBER.test(value)) return undefined;

  const weight = Number(value);

  return weight >= 1 && weight <= 1000 ? weight : undefined;
};

const statedOrRelativeWeight = (value: string, parent: () => number) => {
  if (value === 'inherit' || value === 'unset') return parent();
  if (value === 'bolder') return bolderWeight(parent());
  if (value === 'lighter') return lighterWeight(parent());

  return absoluteWeight(value);
};

const drawnWeights = new WeakMap<Element, number>();

const drawnWeight = (element: Element | null): number => {
  if (!element) return 400;

  let weight = drawnWeights.get(element);

  if (weight === undefined) {
    weight = resolveDrawnWeight(element);
    drawnWeights.set(element, weight);
  }

  return weight;
};

const resolveDrawnWeight = (element: Element): number => {
  const parent = () => drawnWeight(element.parentElement);
  const weight = statedOrRelativeWeight(statedWeight(element), parent);

  if (weight !== undefined) return weight;
  if (BOLD_TAGS.has(element.nodeName)) {
    return Math.max(BOLD_WEIGHT, bolderWeight(parent()));
  }
  if (BOLD_BLOCK_TAGS.has(element.nodeName)) return BOLD_WEIGHT;

  return parent();
};

const decodeBold = (element: HTMLElement) => {
  const parent = () => drawnWeight(element.parentElement);
  const weight = statedOrRelativeWeight(statedWeight(element), parent);

  if (weight === undefined) return BOLD_TAGS.has(element.nodeName) || undefined;
  if (weight >= HEAVY_WEIGHT) return true;

  const insideDrawnBold = parent() >= HEAVY_WEIGHT;

  return insideDrawnBold ? false : undefined;
};

const ITALIC_TAGS = new Set(['EM', 'I']);

const STRIKETHROUGH_TAGS = new Set(['DEL', 'S', 'STRIKE']);

const UNDERLINE_TAGS = new Set(['U']);

const statedFontStyle = (element: Element) =>
  (element as HTMLElement).style?.fontStyle?.trim().toLowerCase() ?? '';

const isItalicStyle = (value: string) =>
  value === 'italic' || value === 'oblique' || value.startsWith('oblique ');

const isResetStyle = (value: string) =>
  value === 'normal' || value === 'initial';

const drawnItalic = (element: Element | null): boolean => {
  if (!element) return false;
  const style = statedFontStyle(element);

  if (isItalicStyle(style)) return true;
  if (isResetStyle(style)) return false;
  if (style === 'inherit' || style === 'unset') {
    return drawnItalic(element.parentElement);
  }

  return (
    ITALIC_TAGS.has(element.nodeName) || drawnItalic(element.parentElement)
  );
};

const decodeItalic = (element: HTMLElement) => {
  const style = statedFontStyle(element);

  if (isItalicStyle(style)) return true;
  if (isResetStyle(style)) {
    return drawnItalic(element.parentElement) ? false : undefined;
  }
  if (style === 'inherit' || style === 'unset') return undefined;

  return ITALIC_TAGS.has(element.nodeName) || undefined;
};

const textDecorationTokens = (element: Element) => {
  const { style } = element as HTMLElement;
  const raw = [style?.textDecorationLine, style?.textDecoration]
    .filter(Boolean)
    .join(' ')
    .trim()
    .toLowerCase();

  return raw ? raw.split(/\s+/) : [];
};

const drawnTextDecoration = (
  element: Element | null,
  token: 'line-through' | 'underline',
  tags: ReadonlySet<string>
): boolean => {
  if (!element) return false;
  const tokens = textDecorationTokens(element);

  if (tokens.includes(token)) return true;
  if (tokens.includes('none') || tokens.includes('initial')) return false;
  if (tokens.includes('inherit') || tokens.includes('unset')) {
    return drawnTextDecoration(element.parentElement, token, tags);
  }

  return (
    tags.has(element.nodeName) ||
    drawnTextDecoration(element.parentElement, token, tags)
  );
};

const decodeTextDecoration = (
  element: HTMLElement,
  token: 'line-through' | 'underline',
  tags: ReadonlySet<string>
) => {
  const tokens = textDecorationTokens(element);

  if (tokens.includes(token)) return true;
  if (tokens.includes('none') || tokens.includes('initial')) {
    return drawnTextDecoration(element.parentElement, token, tags)
      ? false
      : undefined;
  }
  if (tokens.includes('inherit') || tokens.includes('unset')) return undefined;

  return tags.has(element.nodeName) || undefined;
};

const scriptValues = ['sub', 'sup'] as const;

export type ScriptValue = (typeof scriptValues)[number];

type MarkdownMarkRuleOptions = Pick<
  MarkInputRuleConfig,
  'enabled' | 'priority'
>;

export const BoldRules = {
  markdown: ({
    variant = '*',
    ...options
  }: MarkdownMarkRuleOptions & { variant?: '*' | '_' } = {}) =>
    createMarkInputRule({
      ...options,
      end: variant,
      start: variant.repeat(2),
      trigger: variant,
    }),
};

export const CodeRules = {
  markdown: (options: MarkdownMarkRuleOptions = {}) =>
    createMarkInputRule({
      ...options,
      start: '`',
      trigger: '`',
    }),
};

export const HighlightRules = {
  markdown: ({
    variant = '==',
    ...options
  }: MarkdownMarkRuleOptions & { variant?: '==' | '≡' } = {}) =>
    createMarkInputRule({
      ...options,
      end: variant === '≡' ? undefined : '=',
      start: variant === '≡' ? '≡' : '==',
      trigger: variant === '≡' ? '≡' : '=',
    }),
};

export const ItalicRules = {
  markdown: ({
    variant = '*',
    ...options
  }: MarkdownMarkRuleOptions & { variant?: '*' | '_' } = {}) =>
    createMarkInputRule({
      ...options,
      start: variant,
      trigger: variant,
    }),
};

const acceptScriptSpan: MarkSpanAcceptor = ({
  content,
  context,
  previousChar,
  start,
}) => {
  if (!/[\p{L}\p{N}]/u.test(content)) return false;
  if (
    previousChar.trim() &&
    (!/^[\d)A-Za-z]$/.test(previousChar) ||
      !/^[+-]?[\dA-Za-z]+[+-]?$/.test(content))
  ) {
    return false;
  }

  const caret = context.editor.read.selection()?.anchor;

  if (!caret) return false;

  return !rangeHasVetoedMark(context.editor, { anchor: start, focus: caret });
};

export const ScriptRules = {
  markdown: ({
    value,
    ...options
  }: MarkdownMarkRuleOptions & {
    value: ScriptValue;
  }): InsertTextInputRule<MarkInputRuleMatch> =>
    createMarkInputRuleInternal(
      {
        ...options,
        start: value === 'sub' ? '~' : '^',
        trigger: value === 'sub' ? '~' : '^',
        value,
      },
      acceptScriptSpan
    ),
};

export const StrikethroughRules = {
  markdown: (options: MarkdownMarkRuleOptions = {}) =>
    createMarkInputRule({
      ...options,
      end: '~',
      start: '~~',
      trigger: '~',
    }),
};

export const UnderlineRules = {
  markdown: (options: MarkdownMarkRuleOptions = {}) =>
    createMarkInputRule({
      ...options,
      end: '_',
      start: '__',
      trigger: '_',
    }),
};

/** Enables support for bold formatting. */
export const BaseBoldPlugin = definePlugin(PLUGINS.bold, {
  schema: {
    mark: property.boolean({ default: false, omitDefault: true }),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => (value ? true : undefined),
        encode: ({ value }) => (value ? { bold: true } : null),
        mark: 'bold',
      },
      html: {
        decode: ({ element }) => decodeBold(element),
        encode: ({ value }) => (value ? { tag: 'strong' } : null),
        match: [{ tag: ['strong', 'b'] }, { style: { fontWeight: '*' } }],
      },

      markdown: { node: 'strong' },
    }),
  component: 'strong',
});

/** Enables support for code formatting. */
export const BaseCodePlugin = definePlugin(PLUGINS.code, {
  schema: {
    mark: property.boolean({ default: false, omitDefault: true }),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => (value ? true : undefined),
        encode: ({ value }) => (value ? { code: true } : null),
        mark: 'code',
      },
      html: {
        decode: ({ element }) => {
          const blockAbove = findHtmlParentElement(element, 'P');

          return blockAbove?.style.fontFamily === 'Consolas' ||
            findHtmlParentElement(element, 'PRE')
            ? undefined
            : true;
        },
        encode: ({ value }) => (value ? { tag: 'code' } : null),
        match: [{ tag: 'code' }, { style: { fontFamily: 'Consolas' } }],
      },

      markdown: { node: 'inlineCode' },
    }),
  component: 'code',
  contributions: [inputRulePluginVeto.of({ markPlugin: PLUGINS.code })],
  rules: { selection: { affinity: 'hard' } },
});

/**
 * Enables support for highlights, useful when reviewing content or highlighting
 * it for future reference.
 */
export const BaseHighlightPlugin = definePlugin(PLUGINS.highlight, {
  schema: {
    mark: property.boolean({ default: false, omitDefault: true }),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => (value ? true : undefined),
        encode: ({ value }) => (value ? { highlight: true } : null),
        mark: 'highlight',
      },
      html: {
        decode: () => true,
        encode: ({ value }) => (value ? { tag: 'mark' } : null),
        match: [{ tag: 'mark' }],
      },

      markdown: { tag: 'mark' },
    }),
  component: 'mark',
  rules: { selection: { affinity: 'directional' } },
});

/** Enables support for italic formatting. */
export const BaseItalicPlugin = definePlugin(PLUGINS.italic, {
  schema: {
    mark: property.boolean({ default: false, omitDefault: true }),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => (value ? true : undefined),
        encode: ({ value }) => (value ? { italic: true } : null),
        mark: 'italic',
      },
      html: {
        decode: ({ element }) => decodeItalic(element),
        encode: ({ value }) => (value ? { tag: 'em' } : null),
        match: [{ tag: ['em', 'i'] }, { style: { fontStyle: '*' } }],
      },

      markdown: { node: 'emphasis' },
    }),
  component: 'em',
});

/** Enables support for keyboard-input formatting. */
export const BaseKbdPlugin = definePlugin(PLUGINS.kbd, {
  schema: {
    mark: property.boolean({ default: false, omitDefault: true }),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => (value ? true : undefined),
        encode: ({ value }) => (value ? { kbd: true } : null),
        mark: 'kbd',
      },
      html: {
        decode: () => true,
        encode: ({ value }) => (value ? { tag: 'kbd' } : null),
        match: [{ tag: 'kbd' }],
      },

      markdown: { tag: 'kbd' },
    }),
  component: 'kbd',
  contributions: [inputRulePluginVeto.of({ markPlugin: PLUGINS.kbd })],
  rules: { selection: { affinity: 'hard' } },
});

const SUB_LEAF_DOM_SPEC = Object.freeze({ tags: Object.freeze(['sub']) });
const SUP_LEAF_DOM_SPEC = Object.freeze({ tags: Object.freeze(['sup']) });

/** Enables subscript and superscript through one enum-valued mark. */
export const BaseScriptPlugin = definePlugin(PLUGINS.script, {
  schema: {
    mark: property.enum(scriptValues),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => value,
        encode: ({ value }) =>
          value === 'sub' || value === 'sup' ? { script: value } : null,
        mark: 'script',
      },
      html: {
        decode: ({ element }) =>
          element.tagName === 'SUB' || element.style.verticalAlign === 'sub'
            ? 'sub'
            : 'sup',
        encode: ({ value }) => {
          if (value === 'sub') return { tag: 'sub' };
          if (value === 'sup') return { tag: 'sup' };

          return null;
        },
        match: [
          { tag: 'sub' },
          { tag: 'sup' },
          { style: { verticalAlign: 'sub' } },
          { style: { verticalAlign: 'super' } },
        ],
      },

      markdown: [
        { tag: 'sub', value: 'sub' },
        { tag: 'sup', value: 'sup' },
      ],
    }),
  render: {
    domSpec: ({ leaf }) =>
      leaf.script === 'sub' ? SUB_LEAF_DOM_SPEC : SUP_LEAF_DOM_SPEC,
  },
  rules: { selection: { affinity: 'directional' } },
});

/** Enables support for strikethrough formatting. */
export const BaseStrikethroughPlugin = definePlugin(PLUGINS.strikethrough, {
  schema: {
    mark: property.boolean({ default: false, omitDefault: true }),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => (value ? true : undefined),
        encode: ({ value }) => (value ? { strikethrough: true } : null),
        mark: 'strikethrough',
      },
      html: {
        decode: ({ element }) =>
          decodeTextDecoration(element, 'line-through', STRIKETHROUGH_TAGS),
        encode: ({ value }) => (value ? { tag: 's' } : null),
        match: [
          { tag: ['s', 'del', 'strike'] },
          { style: { textDecoration: '*' } },
          { style: { textDecorationLine: '*' } },
        ],
      },

      markdown: [{ node: 'delete' }, { tag: 'del' }],
    }),
  component: 's',
  rules: { selection: { affinity: 'directional' } },
});

/** Enables support for underline formatting. */
export const BaseUnderlinePlugin = definePlugin(PLUGINS.underline, {
  schema: {
    mark: property.boolean({ default: false, omitDefault: true }),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => (value ? true : undefined),
        encode: ({ value }) => (value ? { underline: true } : null),
        mark: 'underline',
      },
      html: {
        decode: ({ element }) =>
          decodeTextDecoration(element, 'underline', UNDERLINE_TAGS),
        encode: ({ value }) => (value ? { tag: 'u' } : null),
        match: [
          { tag: 'u' },
          { style: { textDecoration: '*' } },
          { style: { textDecorationLine: '*' } },
        ],
      },

      markdown: { tag: 'u' },
    }),
  component: 'u',
});

const MARK_COMBOS = {
  boldItalic: { marks: [BaseBoldPlugin, BaseItalicPlugin], start: '***' },
  boldItalicUnderline: {
    marks: [BaseUnderlinePlugin, BaseBoldPlugin, BaseItalicPlugin],
    start: '___***',
  },
  boldUnderline: {
    marks: [BaseUnderlinePlugin, BaseBoldPlugin],
    start: '__**',
  },
  italicUnderline: {
    marks: [BaseUnderlinePlugin, BaseItalicPlugin],
    start: '__*',
  },
} as const;

/**
 * Markdown rules that atomically apply combinations of independent marks. By
 * default they run before the single-mark rules whose delimiters begin each
 * combo's runs.
 */
export const MarkComboRules = {
  markdown: ({
    variant,
    priority = 1,
    ...options
  }: MarkdownMarkRuleOptions & {
    variant: keyof typeof MARK_COMBOS;
  }) => {
    const { marks, start } = MARK_COMBOS[variant];
    const close = start.split('').toReversed().join('');

    return createMarkInputRule({
      ...options,
      end: close.slice(0, -1),
      marks,
      priority,
      start,
      trigger: close.slice(-1),
    });
  },
};
