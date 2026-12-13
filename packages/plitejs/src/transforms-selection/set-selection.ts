import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  setCurrentSelection,
  syncImplicitTargetToCurrentSelection,
} from '../core/draft-selection';
import { getEditorUpdateRoot } from '../core/owner-store';
import { placeSelection } from '../core/transaction-spec';
import type { AnyEditor as Editor, Value } from '../interfaces/editor';
import { PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import type { Selection } from '../interfaces/selection';
import { SelectionApi } from '../interfaces/selection';
import type { SelectionMutationMethods } from '../interfaces/transforms/selection';
import {
  MAIN_ROOT_KEY,
  stripLocationRoots,
  withImplicitPointRoot,
} from '../internal/root-location';

const NON_SETTABLE_SELECTION_PROPERTIES = Object.getOwnPropertyNames(
  Object.prototype
);

type MutableRangeProperties = {
  -readonly [K in keyof Range]?: Range[K];
};

export const writeSelection = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  selection: Selection,
  root = getEditorUpdateRoot(editor)
) => {
  placeSelection(editor, () => {
    setCurrentSelection(editor, selection, root);
    syncImplicitTargetToCurrentSelection(editor);
  });
};

export const setSelection: SelectionMutationMethods['setSelection'] = (
  editor,
  props
) => {
  placeSelection(editor, () => setSelectionProps(editor, props));
};

const setSelectionProps: SelectionMutationMethods['setSelection'] = (
  editor,
  props
) => {
  const selection = getCurrentSelection(editor);
  const oldProps: MutableRangeProperties = {};
  const newProps: MutableRangeProperties = {};
  const selectionRoot = getCurrentSelectionRoot(editor);
  const updateRoot = getEditorUpdateRoot(editor);

  if (!selection || !RangeApi.isRange(selection)) {
    return;
  }

  for (const key in props) {
    if (NON_SETTABLE_SELECTION_PROPERTIES.includes(key)) {
      continue;
    }

    const value = Object.hasOwn(selection, key)
      ? selection[key as keyof Range]
      : undefined;
    const newValue = props[key as keyof Range];

    if (
      compareSelectionProps(
        key as keyof Range,
        value,
        newValue,
        selectionRoot,
        updateRoot
      )
    ) {
      oldProps[key as keyof Range] = selection[key as keyof Range];
      newProps[key as keyof Range] = props[key as keyof Range];
    }
  }

  if (Object.keys(oldProps).length === 0) {
    syncImplicitTargetToCurrentSelection(editor);
    return;
  }

  let nextSelection = { ...selection, ...newProps };
  const anchorRoot = newProps.anchor
    ? (newProps.anchor.root ?? updateRoot)
    : (selection.anchor.root ?? selectionRoot);
  const focusRoot = newProps.focus
    ? (newProps.focus.root ?? updateRoot)
    : (selection.focus.root ?? selectionRoot);

  if (
    anchorRoot === focusRoot &&
    nextSelection.anchor.root !== nextSelection.focus.root
  ) {
    nextSelection = {
      ...nextSelection,
      anchor:
        anchorRoot === MAIN_ROOT_KEY
          ? stripLocationRoots(nextSelection.anchor)
          : { ...nextSelection.anchor, root: anchorRoot },
      focus:
        focusRoot === MAIN_ROOT_KEY
          ? stripLocationRoots(nextSelection.focus)
          : { ...nextSelection.focus, root: focusRoot },
    };
  }

  if (
    SelectionApi.isText(selection) &&
    selection.marks !== undefined &&
    !Object.hasOwn(newProps, 'marks') &&
    ((newProps.anchor && !PointApi.equals(selection.anchor, newProps.anchor)) ||
      (newProps.focus && !PointApi.equals(selection.focus, newProps.focus)))
  ) {
    const { marks: _marks, ...selectionWithoutMarks } = nextSelection;

    nextSelection = selectionWithoutMarks;
  }

  writeSelection(editor, nextSelection, updateRoot);
};

const compareSelectionProps = (
  key: keyof Range,
  value: unknown,
  newValue: unknown,
  valueRoot: string,
  newValueRoot: string
) => {
  if (
    (key === 'anchor' || key === 'focus') &&
    PointApi.isPoint(value) &&
    PointApi.isPoint(newValue)
  ) {
    return !PointApi.equals(
      withImplicitPointRoot(value, valueRoot),
      withImplicitPointRoot(newValue, newValueRoot)
    );
  }

  return value !== newValue;
};
