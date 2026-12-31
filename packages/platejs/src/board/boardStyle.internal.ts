const BOARD_DASHES = ['dashed', 'dotted', 'solid'] as const;
const BOARD_STYLE_SIZES = ['l', 'm', 's', 'xl'] as const;

/** A named line dash style for a board shape or arrow. */
export type BoardDash = (typeof BOARD_DASHES)[number];

/** A named size for a board outline width or a shape's text. */
export type BoardStyleSize = (typeof BOARD_STYLE_SIZES)[number];

/** The styles a board shape can store, each with its value. */
export type BoardStyles = Readonly<{
  /** The outline's line: `solid`, `dashed` or `dotted`. */
  dash: BoardDash;
  /** `none`, a color name or any CSS color. */
  fill: string;
  /** From 0.1 to 1. */
  opacity: number;
  /** A color name or any CSS color. */
  strokeColor: string;
  strokeWidth: BoardStyleSize;
  textSize: BoardStyleSize;
}>;

type BoardStyleKey = keyof BoardStyles;

export type BoardPropertyDescriptor = Readonly<{
  default?: unknown;
  kind: 'boolean' | 'enum' | 'json' | 'number' | 'string';
  required?: boolean;
  validate?: (value: unknown) => boolean;
  validationVersion?: number;
  values?: readonly string[];
}>;

export type BoardStyleProperties<TStyles> = {
  readonly [K in keyof TStyles]: BoardPropertyDescriptor;
};

const isOpacity = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0.1 && value <= 1;

const stringValue = (value: unknown) =>
  typeof value === 'string' ? value : undefined;
const size = (value: unknown) =>
  BOARD_STYLE_SIZES.find((item) => item === value);
const parsers: {
  [K in BoardStyleKey]: (value: unknown) => BoardStyles[K] | undefined;
} = {
  dash: (value) => BOARD_DASHES.find((item) => item === value),
  fill: stringValue,
  opacity: (raw) => {
    const value = typeof raw === 'string' ? Number(raw) : raw;
    return isOpacity(value) ? value : undefined;
  },
  strokeColor: stringValue,
  strokeWidth: size,
  textSize: size,
};
export const parseBoardStyle = <K extends BoardStyleKey>(
  key: K,
  value: unknown
) => parsers[key](value);
export const isBoardStyleKey = (key: string): key is BoardStyleKey =>
  Object.hasOwn(parsers, key);
export const BOARD_STYLE_KEYS = Object.keys(parsers).filter(isBoardStyleKey);

export const BOARD_NOTE_STYLES = {
  fill: 'yellow',
  opacity: 1,
  textSize: 'm',
} as const;

export const BOARD_TEXT_STYLES = {
  opacity: 1,
  textSize: 'm',
} as const;

export const BOARD_GEO_STYLES = {
  dash: 'solid',
  fill: 'none',
  opacity: 1,
  strokeColor: 'currentColor',
  strokeWidth: 'm',
  textSize: 'm',
} as const;

export const BOARD_ARROW_STYLES = {
  dash: 'solid',
  opacity: 1,
  strokeColor: 'currentColor',
  strokeWidth: 'm',
  textSize: 's',
} as const;

export const BOARD_STROKE_STYLES = {
  opacity: 1,
  strokeColor: 'currentColor',
  strokeWidth: 'm',
} as const;

function property(key: BoardStyleKey): BoardPropertyDescriptor {
  switch (key) {
    case 'opacity': {
      return { kind: 'number', validate: isOpacity, validationVersion: 1 };
    }
    case 'dash': {
      return { kind: 'enum', values: BOARD_DASHES };
    }
    case 'strokeWidth':
    case 'textSize': {
      return { kind: 'enum', values: BOARD_STYLE_SIZES };
    }
    default: {
      return { kind: 'string' };
    }
  }
}
export function boardStyleProperties<const T extends Partial<BoardStyles>>(
  styles: T
): BoardStyleProperties<T>;
export function boardStyleProperties(styles: Partial<BoardStyles>): unknown {
  return Object.fromEntries(
    Object.entries(styles).map(([key, value]) => {
      if (!isBoardStyleKey(key)) throw new Error(`"${key}" is no board style.`);
      if (value === undefined) {
        throw new Error(`The board style "${key}" has no default.`);
      }
      return [key, { default: value, ...property(key) }];
    })
  );
}
