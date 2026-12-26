import { type Descendant, isElementNode } from '../../../core';
import type {
  DocxFormatDiagnosticInput,
  DocxImportBlockProps,
  DocxImportInline,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import type { StoryRevisionHelper } from './importDocxRevisionHelper.internal';
import type { DocxStoryTargetContext } from './importDocxTypes.internal';
import type { WordInlineNode } from './readWordTypes';

const MARK_FEATURE_NAME = (
  mark: keyof DocxRunMarks,
  value: unknown
): string => {
  if (mark === 'color') return 'text-color';
  if (mark === 'backgroundColor') return 'background-color';
  if (mark === 'script') return value === 'sub' ? 'subscript' : 'superscript';

  return mark;
};

const VISIBLE_ON_WHITESPACE_MARKS = new Set<keyof DocxRunMarks>([
  'backgroundColor',
  'highlight',
  'strikethrough',
  'underline',
]);

export const decodeDocxRunMarks = (
  target: DocxStoryTargetContext,
  makeReport: () => (input: DocxFormatDiagnosticInput) => void,
  recordDroppedProp: (feature: string, message?: string) => void,
  marks: DocxRunMarks,
  whitespaceOnly = false,
  silent = false
): Record<string, unknown> => {
  const textProps: Record<string, unknown> = {};
  const report = silent ? () => {} : makeReport();

  for (const [rawKey, val] of Object.entries(marks)) {
    if (val === undefined) continue;
    const markKey = rawKey as keyof DocxRunMarks;
    const decoders = target.markDecoders.get(markKey);
    let claimed = false;

    if (decoders) {
      for (const decoder of decoders) {
        const decoded = decoder.decode({
          ...target.readFormatContext(decoder.owner),
          marks,
          report,
          value: val,
        });

        if (decoded !== undefined) {
          textProps[decoder.key] = decoded;
          claimed = true;
        }
      }
    }
    if (
      !silent &&
      !claimed &&
      (!whitespaceOnly || VISIBLE_ON_WHITESPACE_MARKS.has(markKey))
    ) {
      recordDroppedProp(MARK_FEATURE_NAME(markKey, val));
    }
  }

  return textProps;
};

const LIST_PROPERTY_KEYS = new Set([
  'checked',
  'listId',
  'listLevels',
  'listRestart',
  'listStyle',
  'listType',
]);

type BlockPropSpec = Readonly<{
  feature: string;
  matches: (
    key: string,
    decoded: unknown,
    props: DocxImportBlockProps
  ) => boolean;
  present: (props: DocxImportBlockProps) => boolean;
}>;

const BLOCK_PROP_SPECS: readonly BlockPropSpec[] = [
  {
    feature: 'alignment',
    matches: (_key, decoded, props) => decoded === props.align,
    present: (props) => props.align !== undefined,
  },
  {
    feature: 'indent',
    matches: (key) => key === 'indent' || key === 'indentStart',
    present: (props) => props.indentPx !== undefined,
  },
  {
    feature: 'indent',
    matches: (key) => key === 'indentEnd',
    present: (props) => props.indentEndPx !== undefined,
  },
  {
    feature: 'indent',
    matches: (key) => key === 'firstLineIndent',
    present: (props) => props.firstLineIndentPx !== undefined,
  },
  {
    feature: 'line-height',
    matches: (key) => key === 'lineHeight',
    present: (props) => props.lineHeight !== undefined,
  },
  {
    feature: 'paragraph-spacing',
    matches: (key) => key === 'spaceBefore',
    present: (props) => props.spaceBeforePx !== undefined,
  },
  {
    feature: 'paragraph-spacing',
    matches: (key) => key === 'spaceAfter',
    present: (props) => props.spaceAfterPx !== undefined,
  },
  {
    feature: 'tab-stops',
    matches: (key) => key === 'tabStops',
    present: (props) =>
      props.tabStops !== undefined && props.tabStops.length > 0,
  },
  {
    feature: 'listType',
    matches: (key) => LIST_PROPERTY_KEYS.has(key),
    present: (props) => props.list !== undefined,
  },
];

export const applyDocxBlockProps = (
  target: DocxStoryTargetContext,
  makeReport: () => (input: DocxFormatDiagnosticInput) => void,
  recordDroppedProp: (feature: string, message?: string) => void,
  node: Descendant,
  props: DocxImportBlockProps | undefined
): Descendant => {
  if (!props || !isElementNode(node)) return node;
  const next: Record<string, unknown> = { ...node };
  const report = makeReport();
  const claimedSpecs = new Set<BlockPropSpec>();
  const allowedProps = target.compiled.properties.elementAllowedByType.get(
    node.type
  );

  for (const decoder of target.propertyDecoders) {
    const decoded = decoder.decode({
      ...target.readFormatContext(decoder.owner),
      key: decoder.key,
      props,
      report,
    });

    if (decoded === undefined) continue;
    const propIds = target.compiled.properties.lookup.element.exact.get(
      decoder.key
    );

    if (allowedProps && propIds?.some((id) => allowedProps.has(id))) {
      next[decoder.key] = decoded;
      for (const spec of BLOCK_PROP_SPECS) {
        if (spec.present(props) && spec.matches(decoder.key, decoded, props)) {
          claimedSpecs.add(spec);
        }
      }
    }
  }

  const droppedFeatures = new Set<string>();

  for (const spec of BLOCK_PROP_SPECS) {
    if (spec.present(props) && !claimedSpecs.has(spec)) {
      droppedFeatures.add(spec.feature);
    }
  }
  for (const feature of droppedFeatures) {
    recordDroppedProp(feature);
  }

  return next as Descendant;
};

export const toDocxImportInlines = (
  isVisible: StoryRevisionHelper['isVisible'],
  inlines: readonly WordInlineNode[]
): DocxImportInline[] => {
  const out: DocxImportInline[] = [];

  for (const inline of inlines) {
    if (
      inline.kind === 'commentStart' ||
      inline.kind === 'commentEnd' ||
      inline.kind === 'commentRef' ||
      inline.kind === 'inlineImageBlock' ||
      inline.kind === 'pageBreak' ||
      !isVisible(inline.revisions)
    ) {
      continue;
    }
    if (inline.kind === 'text') {
      out.push({ kind: 'text', marks: inline.marks, text: inline.text });
    } else if (inline.kind === 'link') {
      out.push({
        children: toDocxImportInlines(isVisible, inline.children),
        kind: 'link',
        url: inline.url,
      });
    } else if (inline.kind === 'inlineEquation') {
      out.push({ kind: 'inlineEquation', latex: inline.latex });
    } else if (inline.kind === 'footnoteReference') {
      out.push({ kind: 'footnoteReference', ref: inline.ref });
    } else if (inline.kind === 'checkbox') {
      out.push({ checked: inline.checked, kind: 'checkbox' });
    } else if (inline.kind === 'wordField') {
      out.push({
        instruction: inline.instruction,
        kind: 'wordField',
        text: inline.text,
      });
    } else if (inline.kind === 'mention') {
      out.push({
        kind: 'mention',
        ...(inline.label !== undefined ? { label: inline.label } : {}),
        ref: inline.ref,
      });
    }
  }

  return out;
};
