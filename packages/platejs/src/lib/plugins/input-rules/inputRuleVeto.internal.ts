import {
  definePluginPoint,
  type Editor,
  type EditorStateView,
  type EditorTransactionSpecBuilder,
  getPluginContributions,
  NodeApi,
  PathApi,
  PointApi,
  type Range,
  RangeApi,
  TextApi,
} from '../../../facade';
import {
  getCompiledPlateModel,
  getPlateRuntime,
} from '../../../internal/plugin/compilePlateModel';
import { NON_WHITESPACE, resolveMarkKeys } from './inputRules.internal';
import { inputRuleVeto } from './inputRuleVeto';
import type { InputRuleEditor, InsertTextInputRuleReadContext } from './types';

type InputRuleVetos = Readonly<{
  elements: readonly string[];
  marks: readonly string[];
}>;

type CachedInputRuleVetos = Readonly<{
  modelRevision: object;
  pluginVetos: readonly unknown[];
  rawVetos: readonly unknown[];
  vetos: InputRuleVetos;
}>;

const vetosByEditor = new WeakMap<Editor, CachedInputRuleVetos>();
const readEditorOwners = new WeakMap<object, Editor>();

export const registerInputRuleReadEditor = (
  readEditor: InputRuleEditor,
  editor: Editor
) => {
  readEditorOwners.set(readEditor, editor);
};

export const resolveInputRuleEditor = (
  readEditor: InputRuleEditor
): Editor | undefined => readEditorOwners.get(readEditor);

export const inputRulePluginVeto = definePluginPoint<
  Readonly<{ elementPlugin: string } | { markPlugin: string }>
>('input-rules.plugin-veto');

export const getInputRuleVetos = (editor: Editor): InputRuleVetos => {
  const rawVetos = getPluginContributions(editor, inputRuleVeto);
  const pluginVetos = getPluginContributions(editor, inputRulePluginVeto);
  const model = getCompiledPlateModel(editor);
  const cached = vetosByEditor.get(editor);

  if (
    cached &&
    cached.rawVetos === rawVetos &&
    cached.pluginVetos === pluginVetos &&
    cached.modelRevision === model.revision
  ) {
    return cached.vetos;
  }

  const elements = new Set<string>();
  const marks = new Set<string>();

  for (const contribution of rawVetos) {
    if ('element' in contribution) {
      elements.add(contribution.element);
    } else {
      marks.add(contribution.mark);
    }
  }

  if (pluginVetos.length > 0) {
    for (const contribution of pluginVetos) {
      if ('elementPlugin' in contribution) {
        const type = model.byName[contribution.elementPlugin]?.elementType;

        if (type) elements.add(type);
      } else {
        const key = model.byName[contribution.markPlugin]?.propertyKey;

        if (key) marks.add(key);
      }
    }
  }

  const vetos: InputRuleVetos = {
    elements: [...elements],
    marks: [...marks],
  };

  vetosByEditor.set(editor, {
    modelRevision: model.revision,
    pluginVetos,
    rawVetos,
    vetos,
  });

  return vetos;
};

export const isInputRuleVetoed = (
  editor: Editor,
  state: Editor['read'] | EditorStateView | EditorTransactionSpecBuilder,
  options?: Readonly<{ includeMarks?: boolean }>
) => {
  const { elements, marks } = getInputRuleVetos(editor);

  if (elements.length > 0 && state.nodes.some({ type: elements })) {
    return true;
  }
  if (
    options?.includeMarks !== false &&
    marks.length > 0 &&
    state.selection.isCollapsed()
  ) {
    const activeMarks = state.marks();

    if (activeMarks && marks.some((key) => Boolean(activeMarks[key]))) {
      return true;
    }
  }

  return false;
};

const leafHasVetoedMark = (leaf: object, vetoedMarks: readonly string[]) =>
  vetoedMarks.some((key) => Boolean(Reflect.get(leaf, key)));

export const hasInputRuleVetoAt = (
  editor: Editor,
  state: Editor['read'] | EditorStateView | EditorTransactionSpecBuilder,
  range: Range
): boolean => {
  const { elements, marks } = getInputRuleVetos(editor);

  if (elements.length === 0 && marks.length === 0) return false;
  if (elements.length > 0 && state.nodes.some({ at: range, type: elements })) {
    return true;
  }
  if (marks.length === 0) return false;

  if (state.selection.isCollapsed()) {
    const activeMarks = state.marks();

    if (activeMarks && marks.some((key) => Boolean(activeMarks[key]))) {
      return true;
    }
  }

  const [start, end] = RangeApi.edges(range);

  if (PointApi.equals(start, end)) return false;

  for (const [leaf, path] of state.nodes.entries({
    at: { anchor: start, focus: end },
    match: TextApi.isText,
  })) {
    const sliceStart = PathApi.equals(path, start.path) ? start.offset : 0;
    const sliceEnd = PathApi.equals(path, end.path)
      ? end.offset
      : leaf.text.length;

    if (sliceEnd > sliceStart && leafHasVetoedMark(leaf, marks)) return true;
  }

  return false;
};

export const rangeHasVetoedMark = (
  readEditor: InputRuleEditor,
  range: Range
): boolean => {
  const editor = resolveInputRuleEditor(readEditor);

  if (!editor) return false;

  const { marks } = getInputRuleVetos(editor);

  if (marks.length === 0) return false;

  const [start, end] = RangeApi.edges(range);

  if (PointApi.equals(start, end)) return false;

  for (const [leaf, path] of readEditor.read.nodes.entries({
    at: { anchor: start, focus: end },
    match: TextApi.isText,
  })) {
    const sliceStart = PathApi.equals(path, start.path) ? start.offset : 0;
    const sliceEnd = PathApi.equals(path, end.path)
      ? end.offset
      : leaf.text.length;

    if (sliceEnd <= sliceStart) continue;
    if (leafHasVetoedMark(leaf, marks)) return true;
  }

  return false;
};

const hasNearestOpenLiteralDelimiter = (
  context: InsertTextInputRuleReadContext,
  opener: string,
  trim: 'allow' | 'reject' | undefined,
  vetoedMarks: readonly string[]
) => {
  const blockText = context.getBlockStartText();

  if (!blockText || !blockText.includes(opener)) return false;

  const selection = context.editor.read.selection();
  const blockEntry = context.getBlockEntry();

  if (!selection || !blockEntry) return false;

  const [block, blockPath] = blockEntry;
  const relCaretPath = selection.anchor.path.slice(blockPath.length);
  const slices: Array<{
    end: number;
    start: number;
    vetoed: boolean;
  }> = [];
  let combined = '';

  for (const [leaf, relPath] of NodeApi.texts(block)) {
    const atCaret = PathApi.equals(relPath, relCaretPath);
    const text = atCaret
      ? leaf.text.slice(0, selection.anchor.offset)
      : leaf.text;
    const start = combined.length;

    combined += text;
    if (text.length > 0) {
      slices.push({
        end: combined.length,
        start,
        vetoed: leafHasVetoedMark(leaf, vetoedMarks),
      });
    }

    if (atCaret) break;
  }

  const index = combined.lastIndexOf(opener);

  if (index === -1) return false;

  const openerEnd = index + opener.length;
  let firstSliceStart = -1;

  for (const slice of slices) {
    if (slice.end <= index) continue;
    if (slice.start >= openerEnd) break;
    if (slice.vetoed) return false;
    if (firstSliceStart === -1) firstSliceStart = slice.start;
  }

  const previousChar = index === firstSliceStart ? '' : combined[index - 1];

  if (NON_WHITESPACE.test(previousChar)) return false;

  const nextChar = combined[openerEnd] ?? '';

  if (!nextChar) return false;
  if (trim !== 'allow' && !NON_WHITESPACE.test(nextChar)) {
    return false;
  }

  return true;
};

export const hasUnclosedLiteralMarkOpener = (
  context: InsertTextInputRuleReadContext,
  currentStart: string
): boolean => {
  const editor = resolveInputRuleEditor(context.editor);

  if (!editor) return false;

  const { marks: vetoedMarks } = getInputRuleVetos(editor);

  if (vetoedMarks.length === 0) return false;

  const vetoedSet = new Set(vetoedMarks);
  const runtime = getPlateRuntime(editor);
  const { all } = runtime.inputRules.insertText;

  for (const rule of all) {
    const { markMeta } = rule;

    if (!markMeta || markMeta.start === currentStart) continue;

    const livePlugin = runtime.plugins[rule.plugin.name] ?? rule.plugin;
    const markKeys = resolveMarkKeys(context.editor, markMeta, livePlugin);

    if (!markKeys?.some((key) => vetoedSet.has(key))) continue;

    if (
      typeof rule.enabled === 'function' &&
      !rule.enabled({
        ...context,
        plugin: livePlugin,
        text: markMeta.trigger,
      })
    ) {
      continue;
    }

    if (
      hasNearestOpenLiteralDelimiter(
        context,
        markMeta.start,
        markMeta.trim,
        vetoedMarks
      )
    ) {
      return true;
    }
  }

  return false;
};
