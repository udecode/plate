import type { DocxExportStyles } from 'platejs/docx/export';

const MONOSPACE_FONT = "'Courier New', Consolas, monospace";
const EMOJI_FONT =
  '"Apple Color Emoji", "Segoe UI Emoji", NotoColorEmoji, "Noto Color Emoji", "Segoe UI Symbol", "Android Emoji", EmojiSymbols';

const NOTE_CALLOUT_VARIANT = {
  backgroundColor: '#eff6ff',
  borderColor: '#3b82f6',
};
const TIP_CALLOUT_VARIANT = {
  backgroundColor: '#f0fdf4',
  borderColor: '#22c55e',
};
const CAUTION_CALLOUT_VARIANT = {
  backgroundColor: '#fef2f2',
  borderColor: '#ef4444',
};

export const DOCX_EXPORT_STYLES: DocxExportStyles = {
  blockquote: {
    borderColor: '#cccccc',
    marginBottomPt: 8,
    run: {
      color: '#666666',
    },
  },
  body: {
    lineHeight: 1.5,
    marginBottomPt: 8,
    run: {
      fontFamily: "'Calibri', 'Arial', sans-serif",
      fontSizePt: 11,
    },
  },
  callout: {
    backgroundColor: '#f4f4f5',
    iconFontFamily: EMOJI_FONT,
    iconFontSizePt: 13.5,
    variants: {
      caution: CAUTION_CALLOUT_VARIANT,
      error: CAUTION_CALLOUT_VARIANT,
      important: {
        backgroundColor: '#f5f3ff',
        borderColor: '#8b5cf6',
      },
      info: NOTE_CALLOUT_VARIANT,
      note: NOTE_CALLOUT_VARIANT,
      success: TIP_CALLOUT_VARIANT,
      tip: TIP_CALLOUT_VARIANT,
      warning: {
        backgroundColor: '#fffbeb',
        borderColor: '#f59e0b',
      },
    },
  },
  code: {
    backgroundColor: '#f5f5f5',
    fontFamily: MONOSPACE_FONT,
  },
  codeBlock: {
    backgroundColor: '#f5f5f5',
    marginBottomPt: 8,
    run: {
      fontFamily: MONOSPACE_FONT,
      fontSizePt: 10,
    },
    syntax: {
      addition: { backgroundColor: '#f0fff4', color: '#1b8136' },
      attr: { color: '#005cc5' },
      attribute: { color: '#005cc5' },
      built_in: { color: '#bc4f01' },
      bullet: { color: '#735c0f' },
      code: { color: '#68717b' },
      comment: { color: '#68717b' },
      deletion: { backgroundColor: '#ffeef0', color: '#b31d28' },
      doctag: { color: '#d13344' },
      emphasis: { italic: true },
      formula: { color: '#68717b' },
      keyword: { color: '#d13344' },
      literal: { color: '#005cc5' },
      meta: { color: '#005cc5' },
      'meta.string': { color: '#032f62' },
      name: { color: '#1b8136' },
      number: { color: '#005cc5' },
      operator: { color: '#005cc5' },
      quote: { color: '#1b8136' },
      regexp: { color: '#032f62' },
      section: { bold: true, color: '#005cc5' },
      'selector-attr': { color: '#005cc5' },
      'selector-class': { color: '#005cc5' },
      'selector-id': { color: '#005cc5' },
      'selector-pseudo': { color: '#1b8136' },
      'selector-tag': { color: '#1b8136' },
      string: { color: '#032f62' },
      strong: { bold: true },
      symbol: { color: '#bc4f01' },
      'template-tag': { color: '#d13344' },
      'template-variable': { color: '#d13344' },
      title: { color: '#6f42c1' },
      'title.class_': { color: '#6f42c1' },
      'title.class_.inherited__': { color: '#6f42c1' },
      'title.function_': { color: '#6f42c1' },
      type: { color: '#d13344' },
      variable: { color: '#005cc5' },
      'variable.language_': { color: '#d13344' },
    },
  },
  headings: {
    1: {
      marginBottomPt: 12,
      marginTopPt: 24,
      run: { bold: true, fontSizePt: 24 },
    },
    2: {
      marginBottomPt: 10,
      marginTopPt: 18,
      run: { bold: true, fontSizePt: 18 },
    },
    3: {
      marginBottomPt: 8,
      marginTopPt: 14,
      run: { bold: true, fontSizePt: 14 },
    },
    4: {
      marginBottomPt: 6,
      marginTopPt: 12,
      run: { bold: true, fontSizePt: 12 },
    },
    5: {
      marginBottomPt: 6,
      marginTopPt: 11,
      run: { bold: true, fontSizePt: 11 },
    },
    6: {
      marginBottomPt: 6,
      marginTopPt: 10,
      run: { bold: true, fontSizePt: 10 },
    },
  },
  highlight: {
    backgroundColor: '#ffff00',
  },
  hr: {
    borderColor: '#cccccc',
    marginBottomPt: 12,
    marginTopPt: 12,
  },
  link: {
    color: '#0066cc',
    underline: true,
  },
  placeholder: {
    color: '#888888',
    equation: { color: '#888888' },
    toc: { color: '#666666', fontSizePt: 10 },
  },
  script: {
    fontSizePt: 8,
  },
  table: {
    borderColor: '#cccccc',
    cell: {
      align: 'left',
    },
    cellPaddingPt: 6,
    header: {
      backgroundColor: '#f5f5f5',
      bold: true,
    },
  },
};
