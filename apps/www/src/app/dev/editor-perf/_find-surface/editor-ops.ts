import {
  Delete,
  type Editor,
  InsertNodes,
  InsertText,
  RemoveNodes,
  childrenGet,
  getPluginStore,
  nodeText,
  nodesPath,
  selectionSet,
} from 'platejs';
import { BaseFindPlugin, findGetMatches, findSearch } from 'platejs/find';

import {
  type FindAction,
  type FindReadBack,
  type FindRendering,
  type FindStep,
  findStep,
} from '../find-workload';
import {
  type BurstState,
  EXPECTED_ACTIVE_MATCH,
  type EditedBlock,
  type Highlight,
  PRESENTATION_LIMIT_MS,
  firstMismatch,
  nextPresentation,
  paintedHighlights,
  probe,
  scanText,
} from './probe';

const getFirstTextLength = (editor: Editor) => {
  const [first] = childrenGet(editor);

  return first ? nodeText(first).length : 0;
};

const createBlockPoint = (editor: Editor, at: 'end' | 'start') => ({
  offset: at === 'start' ? 0 : getFirstTextLength(editor),
  path: [0, 0],
});

const describeNodeKey = (editor: Editor, key: string) =>
  `${key}@${nodesPath(editor, key)?.join('.') ?? 'gone'}`;

export const getBlockTextKeys = (editor: Editor, index: number) => {
  const block = childrenGet(editor)[index];

  return block && 'children' in block && Array.isArray(block.children)
    ? block.children.flatMap((_child, child) => {
        const key = editor.key([index, child]);

        return key ? [key] : [];
      })
    : [];
};

export const getEditedBlock = (editor: Editor): EditedBlock => {
  const active = getPluginStore(editor, BaseFindPlugin).get('activeMatch');

  return {
    activeId: active?.id ?? null,
    activeKey: active ? editor.key(active.range.anchor.path) : null,
    keys: getBlockTextKeys(editor, 0),
  };
};

const collectFreshHighlights = (editor: Editor): Highlight[] => {
  const query = getPluginStore(editor, BaseFindPlugin).get('query');
  const fresh: Highlight[] = [];

  childrenGet(editor).forEach((block, index) => {
    const text = nodeText(block);

    for (const offset of scanText(text, query)) {
      fresh.push({
        active: fresh.length === EXPECTED_ACTIVE_MATCH,
        block: index,
        offset,
        text: text.slice(offset, offset + query.length),
      });
    }
  });

  return fresh;
};

export const checkPaintedHighlights = (
  editor: Editor,
  editable: HTMLElement,
  rendering: FindRendering
) => {
  const painted = paintedHighlights(editable);
  const fresh = collectFreshHighlights(editor);

  return {
    fresh,
    mismatch: rendering === 'complete' ? firstMismatch(painted, fresh) : null,
    painted,
  };
};

export const runFindStep = (editor: Editor, step: FindStep) => {
  const children = childrenGet(editor);
  const query = getPluginStore(editor, BaseFindPlugin).get('query');

  switch (step.kind) {
    case 'delete-backward': {
      const end =
        step.at === 'start'
          ? { offset: 1, path: [0, 0] }
          : createBlockPoint(editor, 'end');

      editor.update((tx) => {
        tx.run(Delete, {
          at: { anchor: { ...end, offset: end.offset - 1 }, focus: end },
        });
      });
      break;
    }
    case 'insert-block': {
      editor.update((tx) => {
        tx.run(InsertNodes, {
          nodes: { children: [{ text: '' }], type: 'paragraph' },
          options: { at: [0] },
        });
      });
      break;
    }
    case 'insert-text': {
      editor.update((tx) => {
        tx.run(InsertText, {
          at: createBlockPoint(editor, step.at),
          text: step.text,
        });
      });
      break;
    }
    case 'remove-block': {
      editor.update((tx) => {
        tx.run(RemoveNodes, { options: { at: [0] } });
      });
      break;
    }
    case 'search': {
      findSearch(editor, step.query);
      break;
    }
  }

  return childrenGet(editor) !== children ||
    getPluginStore(editor, BaseFindPlugin).get('query') !== query
    ? 1
    : 0;
};

export const judgeRefreshedKeys = (editor: Editor, state: BurstState) => {
  const { refreshedKeys } = probe;
  const before = state.edited;

  if (!refreshedKeys || !before) {
    return {
      refreshExtra: [],
      refreshExtraCount: 0,
    };
  }

  const after = getEditedBlock(editor);
  const permitted = new Set([...before.keys, ...after.keys]);

  if (before.activeId !== after.activeId) {
    for (const key of [before.activeKey, after.activeKey]) {
      if (key) permitted.add(key);
    }
  }

  const extra = [...refreshedKeys].filter((key) => !permitted.has(key));

  return {
    refreshExtra: extra.slice(0, 5).map((key) => describeNodeKey(editor, key)),
    refreshExtraCount: extra.length,
  };
};

export const prepareTrustedStep = async (
  editor: Editor,
  getEditable: () => HTMLElement,
  action: FindAction,
  index: number
) => {
  const step = findStep(action, index);

  if (step.kind !== 'insert-text' && step.kind !== 'delete-backward') {
    throw new Error(`Trusted input has no key for ${step.kind}`);
  }

  const caret =
    step.at === 'start'
      ? { offset: step.kind === 'insert-text' ? 0 : 1, path: [0, 0] }
      : createBlockPoint(editor, 'end');

  getEditable().focus();
  editor.update((tx) => {
    selectionSet(tx, { anchor: caret, focus: caret });
  });
  await nextPresentation(PRESENTATION_LIMIT_MS);
};

export const readFindSurfaceState = (
  editor: Editor,
  root: HTMLElement,
  rendering: FindRendering
): FindReadBack => {
  const matches = findGetMatches(editor);
  const { fresh, mismatch, painted } = checkPaintedHighlights(
    editor,
    root,
    rendering
  );

  return {
    blocks: childrenGet(editor).length,
    freshMatches: fresh.length,
    matchedBlocks: new Set(matches.map((match) => match.range.anchor.path[0]))
      .size,
    matches: matches.length,
    paintedMatches: painted.length,
    paintMismatch: mismatch,
    query: getPluginStore(editor, BaseFindPlugin).get('query'),
    renderedBlocks: root.childElementCount,
  };
};
