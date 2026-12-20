import {
  definePlugin as _defineCorePlugin,
  type ElementNode,
  type Editor,
  type Path,
  isElementNode,
} from '../../core';
import { isSafeStyleValue } from '../../interchange/css-safety';
import {
  type BlockStyleTarget,
  setBlockProps,
  readSelectionBlockValue,
} from './selection';

/** CSS line style applied to a paragraph border side. */
export type ParagraphBorderStyle =
  | 'dashed'
  | 'dotted'
  | 'double'
  | 'none'
  | 'solid';
/** Color, line style, and width settings for one side of a paragraph border. */
export interface ParagraphBorderSide {
  readonly color?: string;
  readonly style?: ParagraphBorderStyle;
  readonly width?: number;
}
/** Boolean toggle or detailed border configuration for a paragraph side. */
export type ParagraphBorderSideValue = ParagraphBorderSide | boolean;
/** Per-side border and padding specification for paragraph blocks. */
export interface ParagraphBorder extends ParagraphBorderSide {
  readonly between?: ParagraphBorderSideValue;
  readonly bottom?: ParagraphBorderSideValue;
  readonly left?: ParagraphBorderSideValue;
  readonly padding?: number;
  readonly right?: ParagraphBorderSideValue;
  readonly top?: ParagraphBorderSideValue;
  readonly [key: string]: unknown;
}

const PARAGRAPH_BORDER_STYLES = ['solid', 'dashed', 'dotted'] as const;
const PARAGRAPH_BORDER_SIDES = ['top', 'bottom', 'left', 'right'] as const;
const PARAGRAPH_BORDER_KEYS = new Set([
  'between',
  'bottom',
  'color',
  'left',
  'padding',
  'right',
  'style',
  'top',
  'width',
]);
const DEFAULT_PARAGRAPH_BORDER_WIDTH = 1;
const DEFAULT_PARAGRAPH_BORDER_STYLE: ParagraphBorderStyle = 'solid';
const DEFAULT_PARAGRAPH_BORDER_COLOR = 'currentColor';
const MAX_PARAGRAPH_BORDER_WIDTH = 24;
const MAX_PARAGRAPH_BORDER_PADDING = 96;

const roundParagraphCssNumber = (value: number): number =>
  Math.round(value * 100) / 100;

const isParagraphBorderStyle = (
  value: unknown
): value is ParagraphBorderStyle =>
  typeof value === 'string' &&
  PARAGRAPH_BORDER_STYLES.some((style) => style === value);

const isValidParagraphBorderWidth = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value > 0 &&
  value <= MAX_PARAGRAPH_BORDER_WIDTH;

const isValidParagraphBorderPadding = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= MAX_PARAGRAPH_BORDER_PADDING;

/** Type guard checking whether a value is a valid paragraph border configuration. */
export const isParagraphBorder = (value: unknown): value is ParagraphBorder => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!PARAGRAPH_BORDER_KEYS.has(key)) return false;
  }
  let hasActiveSide = false;
  for (const side of [...PARAGRAPH_BORDER_SIDES, 'between'] as const) {
    const entry = record[side];
    if (entry !== undefined && typeof entry !== 'boolean') return false;
    if (entry === true) hasActiveSide = true;
  }
  if (!hasActiveSide) return false;
  if (
    record.width !== undefined &&
    !isValidParagraphBorderWidth(record.width)
  ) {
    return false;
  }
  if (record.style !== undefined && !isParagraphBorderStyle(record.style)) {
    return false;
  }
  if (
    record.color !== undefined &&
    (typeof record.color !== 'string' || !isSafeStyleValue(record.color))
  ) {
    return false;
  }
  if (
    record.padding !== undefined &&
    !isValidParagraphBorderPadding(record.padding)
  ) {
    return false;
  }
  return true;
};

/** Normalizes a paragraph border object, returning undefined when no side is active. */
export const normalizeParagraphBorder = (
  border: ParagraphBorder | null | undefined
): ParagraphBorder | undefined => {
  if (!border || typeof border !== 'object' || Array.isArray(border)) {
    return undefined;
  }
  const next: {
    between?: boolean;
    bottom?: boolean;
    color?: string;
    left?: boolean;
    padding?: number;
    right?: boolean;
    style?: ParagraphBorderStyle;
    top?: boolean;
    width?: number;
  } = {};
  if (border.top) next.top = true;
  if (border.bottom) next.bottom = true;
  if (border.left) next.left = true;
  if (border.right) next.right = true;
  if (border.between) next.between = true;
  if (!next.top && !next.bottom && !next.left && !next.right && !next.between) {
    return undefined;
  }
  if (isValidParagraphBorderWidth(border.width)) {
    next.width = roundParagraphCssNumber(border.width);
  }
  if (isParagraphBorderStyle(border.style)) {
    next.style = border.style;
  }
  if (typeof border.color === 'string') {
    const trimmed = border.color.trim();
    if (trimmed.length > 0 && isSafeStyleValue(trimmed)) {
      next.color = trimmed;
    }
  }
  if (isValidParagraphBorderPadding(border.padding)) {
    next.padding = roundParagraphCssNumber(border.padding);
  }
  return next;
};

/** Type guard checking whether a value is a non-empty paragraph shading color. */
export const isParagraphShading = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Horizontal alignment mode for a paragraph tab stop. */
export type ParagraphTabStopAlignment = 'center' | 'left' | 'right';
/** Tab stop alignment and horizontal pixel offset on a paragraph. */
export interface ParagraphTabStop {
  readonly alignment: ParagraphTabStopAlignment;
  readonly positionPx: number;
}

const PARAGRAPH_TAB_STOP_MERGE_PX = 2;
const PARAGRAPH_TAB_STOP_MAX = 64;

const isParagraphTabStopAlignment = (
  value: unknown
): value is ParagraphTabStopAlignment =>
  value === 'center' || value === 'left' || value === 'right';

const isParagraphTabStopPosition = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 10_000;

/**
 * Sorts stops by position, drops invalid entries, and merges stops within
 * 2px (the later input wins). Returns an empty array when nothing valid remains.
 */
export function normalizeParagraphTabStops(
  input: unknown
): readonly ParagraphTabStop[] {
  if (!Array.isArray(input)) return [];

  const valid: ParagraphTabStop[] = [];

  for (const entry of input) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { alignment, positionPx } = entry as Record<string, unknown>;

    if (
      !isParagraphTabStopAlignment(alignment) ||
      !isParagraphTabStopPosition(positionPx)
    ) {
      continue;
    }
    valid.push({
      alignment,
      positionPx: Math.round(positionPx * 100) / 100,
    });
  }

  const ordered = valid
    .map((stop, index) => ({ index, stop }))
    .sort(
      (left, right) =>
        left.stop.positionPx - right.stop.positionPx || left.index - right.index
    );
  const merged: Array<{ index: number; stop: ParagraphTabStop }> = [];

  for (const item of ordered) {
    const previous = merged.at(-1);

    if (
      previous &&
      item.stop.positionPx - previous.stop.positionPx <
        PARAGRAPH_TAB_STOP_MERGE_PX
    ) {
      if (item.index > previous.index) merged[merged.length - 1] = item;
      continue;
    }
    merged.push(item);
  }

  return merged.slice(0, PARAGRAPH_TAB_STOP_MAX).map(({ stop }) => stop);
}

/** Core plugin for paragraph line height and before/after spacing. */
export const BaseLineHeightPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: (opts?: BlockStyleTarget) =>
        setBlockProps(editor, { lineHeight: undefined }, opts),
      clearSpacing: (opts?: BlockStyleTarget) =>
        setBlockProps(
          editor,
          {
            spaceAfter: undefined,
            spaceBefore: undefined,
          },
          opts
        ),
      set: (lineHeight: number | string | undefined, opts?: BlockStyleTarget) =>
        setBlockProps(editor, { lineHeight }, opts),
      setLineHeight: (lineHeight: number | string | undefined) =>
        setBlockProps(editor, { lineHeight }),
      setSpacing: (
        spacing: {
          readonly after?: number | null;
          readonly before?: number | null;
        },
        opts?: BlockStyleTarget
      ) =>
        setBlockProps(
          editor,
          {
            ...('after' in spacing
              ? {
                  spaceAfter:
                    typeof spacing.after === 'number' &&
                    Number.isFinite(spacing.after)
                      ? spacing.after
                      : undefined,
                }
              : {}),
            ...('before' in spacing
              ? {
                  spaceBefore:
                    typeof spacing.before === 'number' &&
                    Number.isFinite(spacing.before)
                      ? spacing.before
                      : undefined,
                }
              : {}),
          },
          opts
        ),
    }),
    schema: {
      properties: {
        lineHeight: { placement: 'element', value: { kind: 'number' } },
        spaceBefore: { kind: 'number' },
        spaceAfter: { kind: 'number' },
      },
    },
    targetPlugins: ['paragraph', 'heading'],
    inject: {
      isBlock: true,
      nodeProps: { nodeKey: 'lineHeight', styleKey: 'lineHeight' },
    },
    nodeProps: {
      transformProps: ({ element }: { readonly element?: ElementNode }) => {
        if (!element) return undefined;
        const style: Record<string, string> = {};
        if (
          typeof element.lineHeight === 'number' ||
          typeof element.lineHeight === 'string'
        ) {
          style.lineHeight = String(element.lineHeight);
        }
        if (
          typeof element.spaceBefore === 'number' &&
          Number.isFinite(element.spaceBefore)
        ) {
          style.marginTop = `${element.spaceBefore}px`;
        }
        if (
          typeof element.spaceAfter === 'number' &&
          Number.isFinite(element.spaceAfter)
        ) {
          style.marginBottom = `${element.spaceAfter}px`;
        }
        return Object.keys(style).length > 0 ? { style } : undefined;
      },
    },
    key: 'lineHeight',
    options: { defaultLineHeight: 1.5 },
    read: ({ editor }) => ({
      value: () =>
        readSelectionBlockValue<number | string>(editor, 'lineHeight'),
    }),
  });

/** Core plugin for setting and clearing paragraph border properties. */
export const BaseParagraphBorderPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: (opts?: BlockStyleTarget) =>
        setBlockProps(
          editor,
          {
            border: undefined,
            paragraphBorder: undefined,
          },
          opts
        ),
      clearBorder: () =>
        setBlockProps(editor, {
          border: undefined,
          paragraphBorder: undefined,
        }),
      set: (
        border: ParagraphBorder | null | undefined,
        opts?: BlockStyleTarget
      ) =>
        setBlockProps(
          editor,
          {
            paragraphBorder:
              border == null ? undefined : normalizeParagraphBorder(border),
          },
          opts
        ),
      setBorder: (border: ParagraphBorder) =>
        setBlockProps(editor, {
          paragraphBorder: normalizeParagraphBorder(border),
        }),
    }),
    inject: {
      nodeProps: {
        dependsOnPath: true,
        dependsOnSiblings: true,
        transformProps: ({
          editor,
          element,
          path,
        }: {
          readonly editor?: Editor;
          readonly element?: ElementNode;
          readonly path?: Path;
        }) => {
          if (!element) return undefined;
          const b = normalizeParagraphBorder(
            (element.paragraphBorder ?? element.border) as
              | ParagraphBorder
              | null
              | undefined
          );
          if (!b) return undefined;
          const width = roundParagraphCssNumber(
            b.width ?? DEFAULT_PARAGRAPH_BORDER_WIDTH
          );
          const borderStyle = b.style ?? DEFAULT_PARAGRAPH_BORDER_STYLE;
          const color = b.color?.trim() || DEFAULT_PARAGRAPH_BORDER_COLOR;
          const stroke = `${width}px ${borderStyle} ${color}`;
          const style: Record<string, string> = {};
          const matches = (offset: number) => {
            if (!editor || !path?.length) return false;
            const index = (path.at(-1) ?? 0) + offset;
            if (index < 0) return false;
            const other = editor.read.node([...path.slice(0, -1), index]);
            if (
              !other ||
              !isElementNode(other) ||
              other.type !== element.type ||
              (other.paragraphShading ?? other.shading) !==
                (element.paragraphShading ?? element.shading)
            ) {
              return false;
            }
            const border = normalizeParagraphBorder(
              (other.paragraphBorder ?? other.border) as
                | ParagraphBorder
                | undefined
            );
            return border && JSON.stringify(border) === JSON.stringify(b);
          };
          if (matches(-1)) {
            style.marginTop = '0px';
            if (b.between) style.borderTop = stroke;
          } else if (b.top) style.borderTop = stroke;
          if (matches(1)) style.marginBottom = '0px';
          else if (b.bottom) style.borderBottom = stroke;
          if (b.left) style.borderLeft = stroke;
          if (b.right) style.borderRight = stroke;
          if (b.padding !== undefined) {
            style.padding = `${roundParagraphCssNumber(b.padding)}px`;
          }
          return {
            'data-editor-paragraph-border': 'true',
            ...(b.between
              ? { 'data-editor-paragraph-border-between': 'true' }
              : {}),
            ...(Object.keys(style).length > 0 ? { style } : {}),
          };
        },
      },
    },
    key: 'paragraphBorder',
  });

/** Core plugin for setting and clearing paragraph background shading. */
export const BaseParagraphShadingPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: (opts?: BlockStyleTarget) =>
        setBlockProps(
          editor,
          {
            paragraphShading: undefined,
            shading: undefined,
          },
          opts
        ),
      clearShading: () =>
        setBlockProps(editor, {
          paragraphShading: undefined,
          shading: undefined,
        }),
      set: (shading: string | null | undefined) =>
        setBlockProps(editor, {
          paragraphShading: isParagraphShading(shading) ? shading : undefined,
        }),
      setShading: (shading: string) =>
        setBlockProps(editor, {
          paragraphShading: isParagraphShading(shading) ? shading : undefined,
        }),
    }),
    inject: {
      nodeProps: {
        transformProps: ({ element }: { readonly element?: ElementNode }) => {
          if (!element) return undefined;
          const shading = element.paragraphShading ?? element.shading;
          return isParagraphShading(shading)
            ? { style: { backgroundColor: shading } }
            : undefined;
        },
      },
    },
    key: 'paragraphShading',
  });

/** Core plugin for block horizontal text alignment. */
export const BaseTextAlignPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: (opts?: BlockStyleTarget) =>
        setBlockProps(editor, { align: undefined, textAlign: undefined }, opts),
      set: (align: string | undefined, opts?: BlockStyleTarget) =>
        setBlockProps(editor, { textAlign: align }, opts),
      setAlign: (align: string | undefined) =>
        setBlockProps(editor, { textAlign: align }),
    }),
    schema: ({
      targetElementTypes,
    }: {
      targetElementTypes: readonly string[];
    }) => ({
      properties: {
        textAlign: {
          placement: 'element',
          target: {
            kind: 'types',
            types: targetElementTypes,
          },
          typeChange: 'preserve-if-allowed',
          value: {
            kind: 'enum',
            values: ['left', 'center', 'right', 'justify', 'start', 'end'],
          },
        },
      },
    }),
    targetPlugins: ['paragraph', 'heading'],
    inject: {
      isBlock: true,
      nodeProps: {
        nodeKey: 'textAlign',
        styleKey: 'textAlign',
        transformProps: ({ element }: { readonly element?: ElementNode }) => {
          if (!element) return undefined;
          const align =
            typeof element.textAlign === 'string'
              ? element.textAlign
              : typeof element.align === 'string'
                ? element.align
                : undefined;
          return align ? { style: { textAlign: align } } : undefined;
        },
      },
    },
    key: 'textAlign',
    options: { defaultAlign: 'left' },
    read: ({ editor }) => ({
      value: () =>
        readSelectionBlockValue<string>(editor, 'textAlign') ??
        readSelectionBlockValue<string>(editor, 'align'),
    }),
  });
