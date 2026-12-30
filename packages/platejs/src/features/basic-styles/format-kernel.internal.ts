import {
  blocksIn,
  contributionFacet,
  covered,
  type Editor,
  ends,
  facet,
  isCollapsed,
  type Json,
  marksAt,
  rangeOf,
  runsIn,
  schemaFacet,
  select,
  selectionOf,
  setMark,
  setProps,
  type Span,
  span,
  type Transaction,
} from '../../core';
import { isBlockWritable } from './selection';

const CLEARABLE_BLOCK_FORMAT_KEYS = [
  'align',
  'backgroundColor',
  'borderBottom',
  'borderLeft',
  'borderRight',
  'borderTop',
  'firstLineIndent',
  'indentEnd',
  'indentStart',
  'keepWithNext',
  'lineHeight',
  'paragraphBorder',
  'paragraphShading',
  'shading',
  'spaceAfter',
  'spaceBefore',
  'textAlign',
] as const;

function isClearableTextMarkKey(key: string): boolean {
  return (
    key !== 'text' &&
    key !== 'comment' &&
    !key.startsWith('comment_') &&
    key !== 'authored' &&
    !key.startsWith('authored_')
  );
}

export type FormatOptions = {
  readonly at?: Span;
};

type FormatValues = Readonly<Record<string, Json>>;

/** Opaque captured formatting snapshot applied by formatting and format painter. */
export type CapturedFormat = {
  readonly block?: FormatValues;
  readonly text: FormatValues;
};

export type ApplyFormattingOptions = FormatOptions & {
  readonly keepSelection?: 'collapsed-caret' | 'none' | 'preserve-range';
};

function formattingPolicy(editor: Editor) {
  const schema = facet(editor, schemaFacet);
  const blockKeys = new Set<string>(CLEARABLE_BLOCK_FORMAT_KEYS);
  for (const contribution of facet(editor, contributionFacet)) {
    if (contribution.id === 'formatting') {
      const keys = (
        contribution.value as { readonly block?: readonly string[] }
      )?.block;
      for (const key of keys ?? []) blockKeys.add(key);
    }
  }
  return {
    blockKeys,
    content: (key: string) => isClearableTextMarkKey(key),
    schema,
  };
}

export function captureFormattingSnapshot(
  editor: Editor,
  opts?: FormatOptions & { readonly allowCollapsed?: boolean }
): CapturedFormat | undefined {
  const { state } = editor;
  const range = opts?.at ?? rangeOf(selectionOf(editor));
  if (!range) return undefined;
  const policy = formattingPolicy(editor);

  if (isCollapsed(range)) {
    if (!opts?.allowCollapsed) return undefined;
    const rawMarks =
      Object.keys(state.storedMarks).length > 0
        ? state.storedMarks
        : marksAt(state, range.anchor);
    const text: Record<string, Json> = {};
    for (const [key, value] of Object.entries(rawMarks)) {
      if (value !== null && value !== false && policy.content(key)) {
        text[key] = value;
      }
    }
    return { text };
  }

  const { from, to } = ends(range);
  let textMarks: Record<string, Json> | null = null;
  for (const run of runsIn(state.doc, range)) {
    if (run.text.length === 0) continue;
    textMarks = {};
    for (const [key, value] of Object.entries(run.marks)) {
      if (value !== null && value !== false && policy.content(key)) {
        textMarks[key] = value;
      }
    }
    break;
  }
  if (!textMarks) return undefined;

  const blocks = blocksIn(state, range);
  const firstBlock = blocks[0];
  if (firstBlock && from <= firstBlock.start && to >= firstBlock.end) {
    const settings: Record<string, Json> = {};
    for (const key of policy.blockKeys) {
      const val = firstBlock.node[key];
      if (val !== undefined) settings[key] = val;
    }
    if (!firstBlock.node.listType && !firstBlock.node.listStyleType) {
      if (firstBlock.node.indent !== undefined) {
        settings.indent = firstBlock.node.indent;
      }
      if (
        firstBlock.node.type === 'heading' ||
        firstBlock.node.type === 'paragraph'
      ) {
        settings.type = firstBlock.node.type;
        if (firstBlock.node.level !== undefined) {
          settings.level = firstBlock.node.level;
        }
      }
    }
    return { block: settings, text: textMarks };
  }

  return { text: textMarks };
}

export function applyFormattingSnapshot(
  tx: Transaction,
  editor: Editor,
  format?: CapturedFormat,
  opts?: ApplyFormattingOptions
): boolean {
  const policy = formattingPolicy(editor);
  const sel = tx.state.selection;
  const targetRange = opts?.at ?? rangeOf(sel);
  const ranges: readonly Span[] = opts?.at ? [opts.at] : covered(tx.state);

  if (!ranges.length) return false;

  if (targetRange && isCollapsed(targetRange) && !opts?.at) {
    if (format) return false;
    const active = {
      ...marksAt(tx.state, targetRange.anchor),
      ...tx.state.storedMarks,
    };
    const nextStored: Record<string, Json> = {};
    for (const [key, value] of Object.entries(active)) {
      nextStored[key] = policy.content(key) ? null : value;
    }
    tx.marks(nextStored);
    return true;
  }

  let changed = false;
  for (const range of [...ranges].reverse()) {
    const { from, to, root } = ends(range);
    const blocks = blocksIn(tx, range);
    for (const block of blocks) {
      if (!isBlockWritable(block, editor)) continue;
      if (from <= block.start && to >= block.end) {
        const patch: Record<string, Json> = {};
        const isList = Boolean(block.node.listType || block.node.listStyleType);
        const nextType = format?.block?.type;
        if (
          !isList &&
          (block.node.type === 'paragraph' || block.node.type === 'heading') &&
          typeof nextType === 'string' &&
          nextType !== block.node.type
        ) {
          patch.type = nextType;
          patch.level = format?.block?.level ?? null;
        }
        for (const key of [...policy.blockKeys, 'indent']) {
          if (key === 'indent' && isList) continue;
          const val = format?.block?.[key] ?? null;
          if ((block.node[key] ?? null) !== val) {
            patch[key] = val;
          }
        }
        if (Object.keys(patch).length > 0) {
          const invalid = policy.schema.invalid(
            policy.schema,
            { ...block.node, ...patch },
            Object.keys(patch)
          );
          for (const bad of invalid) delete patch[bad];
          if (Object.keys(patch).length > 0) {
            setProps(tx, block.key, patch);
            changed = true;
          }
        }
      }
    }

    const markNames = new Set<string>();
    for (const run of runsIn(tx.state.doc, range)) {
      for (const k of Object.keys(run.marks)) {
        if (policy.content(k)) markNames.add(k);
      }
    }
    for (const k of Object.keys(format?.text ?? {})) {
      if (policy.content(k)) markNames.add(k);
    }
    for (const name of markNames) {
      const desired = format?.text?.[name] ?? null;
      setMark(tx, name, desired, span(from, to, root));
      changed = true;
    }
  }

  if (opts?.keepSelection === 'collapsed-caret' && targetRange) {
    select(tx, targetRange.anchor);
  } else if (opts?.keepSelection === 'preserve-range' && targetRange) {
    select(tx, targetRange);
    if (!format) tx.marks({});
  } else if (targetRange && opts?.keepSelection !== 'none') {
    const { from, to, root } = ends(targetRange);
    select(tx, span(from, to, root));
  }
  return changed;
}
