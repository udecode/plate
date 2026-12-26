import { traverseHtmlElements } from '../../html/html-dom.internal';
import { isSafeStyleValue, splitCssDeclarations } from '../../interchange';
import {
  parseCssDeclaration,
  splitCssTopLevel,
} from '../../interchange/css-safety';

const TABLE_STYLE_TAG_NAMES = new Set(['COL', 'TABLE', 'TD', 'TH', 'TR']);
const CSS_LENGTH_TO_PX: Record<string, number> = {
  cm: 96 / 2.54,
  in: 96,
  mm: 96 / 25.4,
  pt: 96 / 72,
  px: 1,
};
const CSS_LENGTH_PATTERN = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(cm|in|mm|pt|px)$/i;
const BORDER_SIDES = ['top', 'right', 'bottom', 'left'] as const;
type BorderField = 'color' | 'style' | 'width';
type BorderSide = (typeof BORDER_SIDES)[number];
type TrackedCssValue = { important: boolean; value?: string };

const CSS_BORDER_STYLES = new Set([
  'dashed',
  'dotted',
  'double',
  'groove',
  'hidden',
  'inset',
  'none',
  'outset',
  'ridge',
  'solid',
]);
const BORDER_WIDTH_KEYWORDS: Readonly<Record<string, number>> = {
  medium: 2,
  thick: 3,
  thin: 1,
};
const CSS_BORDER_PROP_PATTERN =
  /^border(?:-(top|right|bottom|left))?(?:-(color|style|width))?$/;

const convertCssLengthToPx = (raw: string): number | undefined => {
  const trimmed = raw.trim();

  if (trimmed === '0') return 0;

  const match = CSS_LENGTH_PATTERN.exec(trimmed);

  if (!match) return undefined;

  const amount = Number.parseFloat(match[1]);
  const scale = CSS_LENGTH_TO_PX[match[2].toLowerCase()];

  if (!Number.isFinite(amount) || scale === undefined) return undefined;

  return Math.round(amount * scale * 100) / 100;
};

const splitCssValueTokens = (value: string): string[] =>
  splitCssTopLevel(value.replaceAll(/\s+/g, ' '), ' ').filter(Boolean);

const expandBoxTokens = (tokens: readonly string[]) =>
  tokens.length >= 1 && tokens.length <= 4
    ? ([
        tokens[0],
        tokens[1] ?? tokens[0],
        tokens[2] ?? tokens[0],
        tokens[3] ?? tokens[1] ?? tokens[0],
      ] as const)
    : null;

const parseBorderShorthandValue = (
  rawValue: string
): Partial<Record<BorderField, string>> => {
  let color: string | undefined;
  let style: string | undefined;
  let width: string | undefined;

  for (const token of splitCssValueTokens(rawValue)) {
    const lower = token.toLowerCase();

    if (CSS_BORDER_STYLES.has(lower)) {
      style = lower;
    } else if (
      Object.hasOwn(BORDER_WIDTH_KEYWORDS, lower) ||
      convertCssLengthToPx(token) !== undefined
    ) {
      width = token;
    } else {
      color = token;
    }
  }

  return { color, style, width };
};

const normalizeWordBorderColor = (
  rawColor: string | undefined
): string | undefined => {
  if (!rawColor) return undefined;
  const trimmed = rawColor.trim();
  const lower = trimmed.toLowerCase();

  if (!trimmed || lower === '-moz-use-text-color' || lower === 'auto') {
    return undefined;
  }
  if (lower === 'windowtext') return '#000000';

  return isSafeStyleValue(trimmed) ? trimmed : undefined;
};

const normalizeWordBorderWidthPx = (
  rawWidth: string | undefined,
  rawColor: string | undefined
): number | undefined => {
  if (rawWidth === undefined) return 1;
  const lower = rawWidth.trim().toLowerCase();

  if (
    lower === 'medium' &&
    rawColor?.trim().toLowerCase() === '-moz-use-text-color'
  ) {
    return undefined;
  }
  if (Object.hasOwn(BORDER_WIDTH_KEYWORDS, lower)) {
    return BORDER_WIDTH_KEYWORDS[lower];
  }

  const px = convertCssLengthToPx(rawWidth);

  return px !== undefined && px > 0 ? px : undefined;
};

const createBorderEdge = (): Record<BorderField, TrackedCssValue> => ({
  color: { important: false },
  style: { important: false },
  width: { important: false },
});

export const normalizeWordTableStyles = (body: HTMLElement): void => {
  traverseHtmlElements(body, (element) => {
    if (!TABLE_STYLE_TAG_NAMES.has(element.tagName)) return true;

    const rawStyle = element.getAttribute('style');

    if (!rawStyle) return true;

    const isCell = element.tagName === 'TD' || element.tagName === 'TH';
    const isTable = element.tagName === 'TABLE';
    const kept: string[] = [];
    const tracked: Record<'height' | 'margin-left' | 'width', TrackedCssValue> =
      {
        height: { important: false },
        'margin-left': { important: false },
        width: { important: false },
      };
    const borders: Record<BorderSide, Record<BorderField, TrackedCssValue>> = {
      bottom: createBorderEdge(),
      left: createBorderEdge(),
      right: createBorderEdge(),
      top: createBorderEdge(),
    };

    const setTrackedLength = (
      prop: 'height' | 'margin-left' | 'width',
      value: string,
      important: boolean
    ) => {
      if (tracked[prop].important && !important) return;
      const px = convertCssLengthToPx(value);

      tracked[prop] = {
        important,
        value: px !== undefined ? (px > 0 ? `${px}px` : undefined) : value,
      };
    };

    const applyBorderField = (
      side: BorderSide,
      field: BorderField,
      value: string | undefined,
      important: boolean
    ) => {
      if (borders[side][field].important && !important) return;
      borders[side][field] = { important, value };
    };

    const applyParsedBorder = (
      prop: string,
      value: string,
      important: boolean
    ): boolean => {
      const match = CSS_BORDER_PROP_PATTERN.exec(prop);

      if (!match) return false;

      const side = match[1] as BorderSide | undefined;
      const field = match[2] as BorderField | undefined;

      if (!field) {
        const parsed = parseBorderShorthandValue(value);

        for (const target of side ? [side] : BORDER_SIDES) {
          applyBorderField(target, 'style', parsed.style, important);
          applyBorderField(target, 'width', parsed.width, important);
          applyBorderField(target, 'color', parsed.color, important);
        }

        return true;
      }

      if (side) {
        applyBorderField(side, field, value, important);

        return true;
      }

      const expanded = expandBoxTokens(splitCssValueTokens(value));

      if (!expanded) return false;

      BORDER_SIDES.forEach((target, index) => {
        applyBorderField(target, field, expanded[index], important);
      });

      return true;
    };

    for (const declaration of splitCssDeclarations(rawStyle, {
      stripComments: true,
    })) {
      const parsedDeclaration = parseCssDeclaration(declaration);

      if (!parsedDeclaration) continue;

      const { important, property: prop, value } = parsedDeclaration;

      if (
        prop === 'width' ||
        prop === 'height' ||
        (prop === 'margin-left' && isTable)
      ) {
        setTrackedLength(prop, value, important);
        continue;
      }

      if (isCell && (prop === 'background' || prop === 'background-color')) {
        const lower = value.toLowerCase();

        if (lower === 'auto' || lower === 'none' || lower === 'transparent') {
          continue;
        }
        if (lower === 'windowtext') {
          kept.push(`${prop}: #000000`);
          continue;
        }
        if (isSafeStyleValue(value)) kept.push(`${prop}: ${value}`);
        continue;
      }

      if (isCell && applyParsedBorder(prop, value, important)) continue;

      if (isSafeStyleValue(value)) kept.push(`${prop}: ${value}`);
    }

    for (const prop of ['width', 'height', 'margin-left'] as const) {
      if (tracked[prop].value !== undefined) {
        kept.push(`${prop}: ${tracked[prop].value}`);
      }
    }

    if (isCell) {
      for (const side of BORDER_SIDES) {
        const edge = borders[side];
        const style = edge.style.value?.toLowerCase();

        if (!style || style === 'none' || style === 'hidden') continue;

        const widthPx = normalizeWordBorderWidthPx(
          edge.width.value,
          edge.color.value
        );

        if (widthPx === undefined || widthPx <= 0) continue;

        const color = normalizeWordBorderColor(edge.color.value);

        kept.push(
          `border-${side}-width: ${widthPx}px`,
          `border-${side}-style: ${style}`
        );
        if (color) kept.push(`border-${side}-color: ${color}`);
      }
    }

    if (kept.length > 0) {
      element.setAttribute('style', kept.join('; '));
    } else {
      element.removeAttribute('style');
    }

    return true;
  });
};
