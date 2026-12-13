import {
  point as editorPoint,
  positions as editorPositions,
} from '../core/editor-static-api';
import type { EditorStaticApi } from '../interfaces/editor';
import { type Point, PointApi } from '../interfaces/point';
import {
  canUseAdjacentCharacterFastPath,
  getAdjacentCharacterPoint,
} from './adjacent-character-point';
import { type Reach, skipsPoint } from './reach';

const stepAfter =
  (reach: Reach): EditorStaticApi['after'] =>
  (editor, at, options = {}) => {
    const anchor = editorPoint(editor, at, { edge: 'end' });
    const { distance = 1, unit = 'offset', voids = false } = options;

    if (
      unit === 'character' &&
      canUseAdjacentCharacterFastPath(editor, anchor)
    ) {
      return getAdjacentCharacterPoint(editor, anchor, {
        direction: 'forward',
        distance,
        reach,
        voids,
      });
    }

    const focus = editorPoint(editor, [], { edge: 'end' });
    const range = { anchor, focus };
    let d = 0;
    let target: Point | undefined;

    for (const p of editorPositions(editor, {
      ...options,
      at: range,
    })) {
      if (skipsPoint(editor, p, reach, anchor)) {
        if (d === 0 && PointApi.equals(p, anchor)) {
          d = 1;
        }
        continue;
      }

      if (d > distance) {
        break;
      }

      if (d !== 0) {
        target = p;
      }

      d += 1;
    }

    return target;
  };

export const after: EditorStaticApi['after'] = stepAfter('caret');

export const contentAfter: EditorStaticApi['after'] = stepAfter('content');
