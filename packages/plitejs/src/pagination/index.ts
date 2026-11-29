import type { EditorJsonValue, EditorStateField } from '..';

/** Supported standard paper page sizes. */
export type PagePreset = 'a4' | 'letter';

/** Uniform or per-side page margins in CSS pixels. */
export type PageMargins =
  | number
  | Readonly<{
      bottom: number;
      left: number;
      right: number;
      top: number;
    }>;

/** Page preset and margin configuration persisted for a paginated document. */
export type PageSettings = Readonly<{
  margins: PageMargins;
  preset: PagePreset;
}>;

/** JSON-serializable wire shape produced by `pageSettingsCodec.encode`. */
export type PageSettingsJson = Readonly<{
  [key: string]: EditorJsonValue;
  margins:
    | number
    | Readonly<{
        bottom: number;
        left: number;
        right: number;
        top: number;
      }>;
  preset: PagePreset;
}>;

/** Either a static `PageSettings` value or an editor `EditorStateField` holding it. */
export type PageSettingsSource<TSettings extends PageSettings = PageSettings> =
  | EditorStateField<TSettings>
  | TSettings;

/** Axis-aligned rectangle in CSS pixels relative to a page's top-left corner. */
export type PageRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/** Geometry of one rendered page sheet inside a paginated surface. */
export type PageLayoutPage = Readonly<{
  contentRect: PageRect;
  height: number;
  index: number;
  top: number;
  width: number;
}>;

/** Immutable snapshot of the current committed page layout for a mounted editable. */
export type PageLayoutSnapshot = Readonly<{
  pageCount: number;
  pageGap: number;
  pages: readonly PageLayoutPage[];
  settings: PageSettings;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decodePageMargins = (value: unknown): PageMargins => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (!isRecord(value)) throw new Error('Invalid page margins.');

  const { bottom, left, right, top } = value;

  if (
    ![bottom, left, right, top].every(
      (margin) =>
        typeof margin === 'number' && Number.isFinite(margin) && margin >= 0
    )
  ) {
    throw new Error('Invalid page margins.');
  }

  return {
    bottom: bottom as number,
    left: left as number,
    right: right as number,
    top: top as number,
  };
};

const decodePageSettings = (value: unknown): PageSettings => {
  if (
    !isRecord(value) ||
    (value.preset !== 'a4' && value.preset !== 'letter')
  ) {
    throw new Error('Invalid page settings.');
  }

  return {
    margins: decodePageMargins(value.margins),
    preset: value.preset,
  };
};

/** Validating JSON codec for persisting `PageSettings` in an editor state field. */
export const pageSettingsCodec = Object.freeze({
  decode: decodePageSettings,
  encode: (value: PageSettings) =>
    decodePageSettings(value) as PageSettingsJson,
});
