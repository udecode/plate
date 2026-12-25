export type EditorComparisonLocale = 'cn' | 'en';

export type EditorComparisonTone = 'no' | 'paid' | 'partial' | 'yes';

export type EditorId =
  | 'blocknote'
  | 'ckeditor'
  | 'lexical'
  | 'plate'
  | 'quill'
  | 'slate'
  | 'superdoc'
  | 'tinymce'
  | 'tiptap';

export type EditorComparisonFilterId = 'all' | 'commercial-docx' | 'react-oss';

export type LocalizedText = { cn: string; en: string };

export type EditorComparisonCell = {
  label: string;
  tone: EditorComparisonTone;
  note?: LocalizedText;
  subline?: LocalizedText;
};

type EditorCells = readonly [
  plate: EditorComparisonCell,
  tiptap: EditorComparisonCell,
  blocknote: EditorComparisonCell,
  lexical: EditorComparisonCell,
  slate: EditorComparisonCell,
  tinymce: EditorComparisonCell,
  ckeditor: EditorComparisonCell,
  quill: EditorComparisonCell,
  superdoc: EditorComparisonCell,
];

export type EditorComparisonRow = {
  cells: Record<EditorId, EditorComparisonCell>;
  id: string;
  label: LocalizedText;
  href?: string;
};

export type EditorComparisonGroup = {
  id: string;
  label: LocalizedText;
  rows: readonly EditorComparisonRow[];
};

export type EditorPricingRow = {
  editor: EditorId;
  hosting: EditorComparisonCell;
  license: EditorComparisonCell;
  metering: EditorComparisonCell;
  paidEntry: EditorComparisonCell;
};

export type EditorMyth = {
  claim: LocalizedText;
  fact: LocalizedText;
  href: string;
  linkLabel: LocalizedText;
};

export const EDITORS: ReadonlyArray<{ id: EditorId; name: string }> = [
  { id: 'plate', name: 'Plate' },
  { id: 'tiptap', name: 'Tiptap' },
  { id: 'blocknote', name: 'BlockNote' },
  { id: 'lexical', name: 'Lexical' },
  { id: 'slate', name: 'Slate' },
  { id: 'tinymce', name: 'TinyMCE' },
  { id: 'ckeditor', name: 'CKEditor 5' },
  { id: 'quill', name: 'Quill' },
  { id: 'superdoc', name: 'SuperDoc' },
];

export const EDITOR_COMPARISON_FILTERS: ReadonlyArray<{
  editors: readonly EditorId[];
  id: EditorComparisonFilterId;
  label: LocalizedText;
}> = [
  {
    editors: [
      'tiptap',
      'lexical',
      'tinymce',
      'ckeditor',
      'blocknote',
      'slate',
      'quill',
      'superdoc',
    ],
    id: 'all',
    label: { cn: '全部 8 款', en: 'All 8' },
  },
  {
    editors: ['lexical', 'blocknote', 'tiptap', 'slate', 'quill'],
    id: 'react-oss',
    label: { cn: 'React 与开源', en: 'React & OSS' },
  },
  {
    editors: ['tinymce', 'ckeditor', 'superdoc', 'tiptap', 'blocknote'],
    id: 'commercial-docx',
    label: { cn: '商业与 DOCX', en: 'Commercial & DOCX' },
  },
];

export const EDITOR_COMPARISON_TONES: ReadonlyArray<{
  label: LocalizedText;
  markdown: LocalizedText;
  tone: EditorComparisonTone;
}> = [
  {
    label: { cn: 'MIT / 已包含', en: 'MIT / included' },
    markdown: { cn: '支持', en: 'yes' },
    tone: 'yes',
  },
  {
    label: { cn: '部分 / 自建', en: 'Partial / DIY' },
    markdown: { cn: '部分', en: 'partial' },
    tone: 'partial',
  },
  {
    label: { cn: '付费 / Copyleft', en: 'Paid / copyleft' },
    markdown: { cn: '付费', en: 'paid' },
    tone: 'paid',
  },
  {
    label: { cn: '不包含', en: 'Not included' },
    markdown: { cn: '无', en: 'no' },
    tone: 'no',
  },
];

export function cell(
  tone: EditorComparisonTone,
  label: string,
  note?: LocalizedText
): EditorComparisonCell {
  return note ? { label, note, tone } : { label, tone };
}

export const no = cell('no', '');

export function row(
  id: string,
  label: LocalizedText,
  cells: EditorCells,
  href?: string
): EditorComparisonRow {
  const [
    plate,
    tiptap,
    blocknote,
    lexical,
    slate,
    tinymce,
    ckeditor,
    quill,
    superdoc,
  ] = cells;

  return {
    cells: {
      blocknote,
      ckeditor,
      lexical,
      plate,
      quill,
      slate,
      superdoc,
      tinymce,
      tiptap,
    },
    ...(href ? { href } : {}),
    id,
    label,
  };
}
