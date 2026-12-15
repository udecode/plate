import { dispatchCommand } from '../core/command-dispatch';
import { getCurrentSelection } from '../core/draft-selection';
import { editorCommands } from '../core/editor-commands';
import {
  after as editorAfter,
  before as editorBefore,
} from '../core/editor-static-api';
import type { Point } from '../interfaces/point';
import { RangeApi } from '../interfaces/range';
import type { SelectionMutationMethods } from '../interfaces/transforms/selection';
import { setSelection } from './set-selection';

export const applyMove: SelectionMutationMethods['move'] = (
  editor,
  options = {}
) => {
  const selection = getCurrentSelection(editor);
  const { distance = 1, unit = 'character', reverse = false } = options;
  let { edge = null } = options;

  if (!selection || !RangeApi.isRange(selection)) {
    return;
  }

  if (edge === 'start') {
    edge = RangeApi.isBackward(selection) ? 'focus' : 'anchor';
  }

  if (edge === 'end') {
    edge = RangeApi.isBackward(selection) ? 'anchor' : 'focus';
  }

  const { anchor, focus } = selection;
  const opts = { distance, unit };
  const props: { anchor?: Point; focus?: Point } = {};

  if (edge == null || edge === 'anchor') {
    const point = reverse
      ? editorBefore(editor, anchor, opts)
      : editorAfter(editor, anchor, opts);

    if (point) {
      props.anchor = point;
    }
  }

  if (edge == null || edge === 'focus') {
    const point = reverse
      ? editorBefore(editor, focus, opts)
      : editorAfter(editor, focus, opts);

    if (point) {
      props.focus = point;
    }
  }

  setSelection(editor, props);
};

export const move: SelectionMutationMethods['move'] = (
  editor,
  options = {}
) => {
  dispatchCommand(editor, editorCommands.move, {
    options,
  });
};
