import { toIndentLevel } from './indentLevel.internal';

export { toIndentLevel };

type MarginIndentConfig = Readonly<{
  offset?: number;
  unit?: string;
}>;

const readMarginLevel = (
  styleValue: string,
  { offset = 24, unit = 'px' }: MarginIndentConfig
) => {
  if (!styleValue || !offset || (unit && !styleValue.endsWith(unit))) {
    return undefined;
  }

  // A margin from a source that indents on another grid, such as 40px steps,
  // decodes to the nearest level instead of losing its indentation.
  return toIndentLevel(
    Math.round(
      Number(unit ? styleValue.slice(0, -unit.length) : styleValue) / offset
    )
  );
};

export const readHtmlMarginIndent = (
  element: HTMLElement,
  state: MarginIndentConfig
) =>
  readMarginLevel(element.style.marginInlineStart, state) ??
  readMarginLevel(
    element.closest('[dir]')?.getAttribute('dir') === 'rtl'
      ? element.style.marginRight
      : element.style.marginLeft,
    state
  );
