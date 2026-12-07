import { isHtmlContainerBoundary } from '../../../lib/plugins/html/htmlMatcher.internal';
import {
  clampIndentPxToMax,
  clampToIndentMax,
  isNonZeroIndentPx,
  isPositiveIndentPx,
  isPositiveSafeInteger,
  toIndentLevel,
} from './indentLevel.internal';

export { toIndentLevel };

export const HTML_INDENT_START_ATTR = 'data-editor-html-indent-start';
export const HTML_INDENT_END_ATTR = 'data-editor-html-indent-end';
export const HTML_FIRST_LINE_INDENT_ATTR = 'data-editor-html-first-line-indent';

type MarginIndentConfig = Readonly<{
  indentMax?: number | null;
  offset?: number;
  unit?: string;
}>;

const CSS_LENGTH_RE =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(px|pt|em|rem|in|cm|mm)$/i;

export const cssUnitToPx = (
  amount: number,
  unit: string
): number | undefined => {
  switch (unit.trim().toLowerCase()) {
    case 'px': {
      return amount;
    }
    case 'pt': {
      return amount * (4 / 3);
    }
    case 'em':
    case 'rem': {
      return amount * 16;
    }
    case 'in': {
      return amount * 96;
    }
    case 'cm': {
      return (amount * 96) / 2.54;
    }
    case 'mm': {
      return (amount * 96) / 25.4;
    }
    default: {
      return undefined;
    }
  }
};

const readMarginLevel = (
  styleValue: string,
  { offset = 24, unit = 'px' }: MarginIndentConfig
) => {
  const trimmed = styleValue.trim();

  if (!trimmed || !offset) return undefined;

  if (!unit || trimmed.endsWith(unit)) {
    const raw = unit ? trimmed.slice(0, -unit.length).trim() : trimmed;

    if (raw !== '') {
      const amount = Number(raw);

      if (Number.isFinite(amount)) {
        // A margin from a source that indents on another grid, such as 40px steps,
        // decodes to the nearest level instead of losing its indentation.
        return toIndentLevel(Math.round(amount / offset));
      }
    }
  }

  const parsed = CSS_LENGTH_RE.exec(trimmed);

  if (!parsed) return undefined;

  const valuePx = cssUnitToPx(Number(parsed[1]), parsed[2]);
  const stepPx = cssUnitToPx(offset, unit);

  if (valuePx === undefined || stepPx === undefined || stepPx <= 0) {
    return undefined;
  }

  return toIndentLevel(Math.round(valuePx / stepPx));
};

const MAX_HTML_INDENT_PX = 1000;

const parseCssLengthPx = (styleValue: string): number | undefined => {
  const trimmed = styleValue.trim();

  if (!trimmed) return undefined;
  if (trimmed === '0' || trimmed === '+0' || trimmed === '-0') return 0;

  const parsed = CSS_LENGTH_RE.exec(trimmed);

  if (!parsed) return undefined;

  const value = cssUnitToPx(Number(parsed[1]), parsed[2]);

  return value !== undefined && Number.isFinite(value) ? value : undefined;
};

const isRtlElement = (element: HTMLElement): boolean =>
  element.closest('[dir]')?.getAttribute('dir')?.trim().toLowerCase() === 'rtl';

export const readHtmlMarginIndent = (
  element: HTMLElement,
  state: MarginIndentConfig
) =>
  readMarginLevel(element.style.marginInlineStart, state) ??
  readMarginLevel(
    isRtlElement(element)
      ? element.style.marginRight
      : element.style.marginLeft,
    state
  );

const readHtmlMarginEndPx = (element: HTMLElement): number | undefined => {
  if (element.tagName === 'IMG') return undefined;

  const raw =
    element.style.marginInlineEnd ||
    (isRtlElement(element)
      ? element.style.marginLeft
      : element.style.marginRight);
  const px = parseCssLengthPx(raw);

  if (px === undefined || px <= 0 || px > MAX_HTML_INDENT_PX) return undefined;

  return px;
};

const readHtmlFirstLineIndentPx = (
  element: HTMLElement
): number | undefined => {
  if (element.tagName === 'LI') return undefined;
  if (element.getAttribute('style')?.toLowerCase().includes('mso-list')) {
    return undefined;
  }

  const px = parseCssLengthPx(element.style.textIndent);

  if (px === undefined || px === 0 || Math.abs(px) > MAX_HTML_INDENT_PX) {
    return undefined;
  }

  return px;
};

export const decodeHtmlIndentProps = ({
  element,
  hasListPlugin,
  isWordPaste = false,
  pluginState,
  preserve,
}: Readonly<{
  element: HTMLElement;
  hasListPlugin: boolean;
  isWordPaste?: boolean;
  pluginState: Readonly<{
    indentMax: number | null;
    offset: number;
    unit: string;
  }>;
  preserve: (...names: readonly string[]) => void;
}>) => {
  const decoded: {
    firstLineIndent?: number;
    indent?: number;
    indentEnd?: number;
    indentStart?: number;
  } = {};
  const offsetPx =
    cssUnitToPx(pluginState.offset, pluginState.unit) ?? pluginState.offset;
  const clampDecoded = (level: number | undefined) => {
    if (level === undefined) return undefined;

    const { indentMax } = pluginState;

    if (
      element.tagName === 'LI' &&
      hasListPlugin &&
      typeof indentMax === 'number' &&
      Number.isFinite(indentMax) &&
      Math.trunc(indentMax) <= 0
    ) {
      return level;
    }

    return clampToIndentMax(level, indentMax) ?? undefined;
  };

  const dataIndentStart = element.getAttribute(HTML_INDENT_START_ATTR);

  if (dataIndentStart !== null) {
    const parsedStart = Number(dataIndentStart);

    if (isPositiveIndentPx(parsedStart)) {
      preserve(HTML_INDENT_START_ATTR);
      const clamped = clampIndentPxToMax(
        parsedStart,
        pluginState.indentMax,
        offsetPx
      );

      if (clamped !== null) decoded.indentStart = clamped;
    }
  } else {
    let level: number | undefined;
    const dataIndent = element.getAttribute('data-editor-html-indent');
    const parsedDataIndent =
      dataIndent !== null ? toIndentLevel(Number(dataIndent)) : undefined;

    if (parsedDataIndent !== undefined) {
      preserve('data-editor-html-indent');
      level = clampDecoded(parsedDataIndent);
    } else {
      const ariaLevel = element.getAttribute('aria-level');
      const parsedAriaLevel =
        ariaLevel !== null ? toIndentLevel(Number(ariaLevel)) : undefined;

      if (parsedAriaLevel !== undefined) {
        level = clampDecoded(parsedAriaLevel);
      } else {
        const marginIndent = readHtmlMarginIndent(element, pluginState);

        if (marginIndent !== undefined) {
          level = clampDecoded(marginIndent);
        } else if (element.tagName === 'LI' && hasListPlugin) {
          let depth = 0;

          // A list inside a block container (quote, table cell, details, etc.)
          // starts its own nesting depth.
          for (
            let parent = element.parentElement;
            parent && !isHtmlContainerBoundary(parent);
            parent = parent.parentElement
          ) {
            if (parent.tagName === 'UL' || parent.tagName === 'OL') {
              depth += 1;
            }
          }

          level = clampDecoded(toIndentLevel(depth));
        }
      }
    }

    if (level !== undefined) {
      decoded.indent = level;
    }
  }

  const dataIndentEnd = element.getAttribute(HTML_INDENT_END_ATTR);

  if (dataIndentEnd !== null) {
    const parsedEnd = Number(dataIndentEnd);

    if (isPositiveIndentPx(parsedEnd)) {
      preserve(HTML_INDENT_END_ATTR);
      decoded.indentEnd = parsedEnd;
    }
  } else if (!isWordPaste) {
    const marginEnd = readHtmlMarginEndPx(element);

    if (marginEnd !== undefined) {
      decoded.indentEnd = marginEnd;
    }
  }

  const dataFirstLine = element.getAttribute(HTML_FIRST_LINE_INDENT_ATTR);

  if (dataFirstLine !== null) {
    const parsedFirstLine = Number(dataFirstLine);

    if (isNonZeroIndentPx(parsedFirstLine)) {
      preserve(HTML_FIRST_LINE_INDENT_ATTR);
      decoded.firstLineIndent = parsedFirstLine;
    }
  } else if (!isWordPaste) {
    const textIndentPx = readHtmlFirstLineIndentPx(element);

    if (textIndentPx !== undefined) {
      decoded.firstLineIndent = textIndentPx;
    }
  }

  return Object.keys(decoded).length > 0 ? decoded : undefined;
};

export const encodeHtmlIndentProps = ({
  pluginState,
  preserve,
  values,
}: Readonly<{
  pluginState: Readonly<{ offset?: number; unit?: string }>;
  preserve: (
    ...keys: ReadonlyArray<
      'firstLineIndent' | 'indent' | 'indentEnd' | 'indentStart'
    >
  ) => void;
  values: Readonly<{
    firstLineIndent?: number;
    indent?: number;
    indentEnd?: number;
    indentStart?: number;
  }>;
}>) => {
  const { offset = 24, unit = 'px' } = pluginState;
  const attributes: Record<string, number | string> = {};
  const style: Record<string, string> = {};

  // Word and Outlook ignore margin-inline-start/end, so copied and
  // serialized HTML keeps physical margins alongside Plate data attributes.
  if (isPositiveIndentPx(values.indentStart)) {
    attributes[HTML_INDENT_START_ATTR] = values.indentStart;
    style.marginLeft = `${values.indentStart}px`;
    preserve('indentStart');
    if (isPositiveSafeInteger(values.indent)) preserve('indent');
  } else if (isPositiveSafeInteger(values.indent)) {
    attributes['data-editor-html-indent'] = values.indent;
    style.marginLeft = values.indent * offset + unit;
    preserve('indent');
  }

  if (isPositiveIndentPx(values.indentEnd)) {
    attributes[HTML_INDENT_END_ATTR] = values.indentEnd;
    style.marginRight = `${values.indentEnd}px`;
    preserve('indentEnd');
  }

  if (isNonZeroIndentPx(values.firstLineIndent)) {
    attributes[HTML_FIRST_LINE_INDENT_ATTR] = values.firstLineIndent;
    style.textIndent = `${values.firstLineIndent}px`;
    preserve('firstLineIndent');
  }

  if (Object.keys(attributes).length === 0 && Object.keys(style).length === 0) {
    return null;
  }

  return {
    ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
    ...(Object.keys(style).length > 0 ? { style } : {}),
  };
};
