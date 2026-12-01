import { toIndentLevel } from './indentLevel.internal';

export { toIndentLevel };

type MarginIndentConfig = Readonly<{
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

export const readHtmlMarginIndent = (
  element: HTMLElement,
  state: MarginIndentConfig
) =>
  readMarginLevel(element.style.marginInlineStart, state) ??
  readMarginLevel(
    element.closest('[dir]')?.getAttribute('dir')?.trim().toLowerCase() ===
      'rtl'
      ? element.style.marginRight
      : element.style.marginLeft,
    state
  );
