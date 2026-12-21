import {
  type Editor,
  type LegacyEditorMethods,
  type NodeBatchUpdate,
  type Operation,
  OperationApi,
  PathApi,
  type TRange,
} from '../interfaces/index';
import {
  applySetNodeBatchOperations,
  buildSetNodeBatchOperations,
} from '../internal/transforms/setNodesBatch';
import { rebaseHistory } from '../internal/history/rebaseHistory';
import { syncLegacyMethods } from '../utils/assignLegacyTransforms';

const cloneRange = (range: TRange | null | undefined) =>
  range
    ? {
        anchor: { ...range.anchor },
        focus: { ...range.focus },
      }
    : null;

/**
 * The `withHistory` plugin keeps track of the operation history of a Slate
 * editor as operations are applied to it, using undo and redo stacks.
 */
export type WithHistoryOptions = {
  keepRemoteContent?: boolean;
};

export const withHistory = <T extends Editor>(
  editor: T,
  { keepRemoteContent = false }: WithHistoryOptions = {}
) => {
  const e = editor as Editor & LegacyEditorMethods;
  const { apply, setChildren } = e;
  const normalizing = e as unknown as Pick<Editor['tf'], 'normalize'>;
  const { normalize } = normalizing;
  let isSettled = true;
  let isReplaying = false;
  let isNormalizingReplay = false;
  e.history = { redos: [], undos: [] };

  e.redo = () => {
    const { history } = e;
    const { redos } = history;

    if (redos.length > 0) {
      const batch = redos.at(-1)!;

      try {
        e.tf.withoutSaving(() => {
          e.tf.withoutNormalizing(() => {
            isReplaying = true;

            try {
              for (const op of batch.operations) {
                e.apply(op);
              }
            } finally {
              isReplaying = false;
            }

            history.redos.pop();
            e.writeHistory('undos', batch);
            isNormalizingReplay = true;
          });
        });
      } finally {
        isNormalizingReplay = false;
      }

      const selectionAfter = batch.selectionAfter ?? batch.selectionBefore;

      if (selectionAfter) {
        e.tf.select(selectionAfter);
      }
    }
  };

  e.undo = () => {
    const { history } = e;
    const { undos } = history;

    if (undos.length > 0) {
      const batch = undos.at(-1)!;
      const selectionAfter = cloneRange(e.selection);

      try {
        e.tf.withoutSaving(() => {
          e.tf.withoutNormalizing(() => {
            isReplaying = true;

            try {
              const inverseOps = batch.operations
                .map(OperationApi.inverse)
                .reverse();

              for (const op of inverseOps) {
                e.apply(op);
              }

              if (batch.selectionBefore) {
                e.tf.select(batch.selectionBefore);
              }
            } finally {
              isReplaying = false;
            }

            e.writeHistory('redos', {
              ...batch,
              selectionAfter,
            });
            history.undos.pop();
            isNormalizingReplay = true;
          });
        });
      } finally {
        isNormalizingReplay = false;
      }
    }
  };

  e.apply = (op: Operation) => {
    const { history, operations } = e;
    const { undos } = history;
    const lastBatch = undos.at(-1);
    const lastOp = lastBatch?.operations.at(-1);
    let save = e.api.isSaving();
    let merge = e.api.isMerging();

    if (save == null) {
      save = shouldSave(op, lastOp);
    }
    if (save) {
      if (merge == null) {
        if (lastBatch == null) {
          merge = false;
        } else if (lastOp && operations.includes(lastOp)) {
          merge = true;
        } else {
          merge = shouldMerge(op, lastOp);
        }
      }
      if (
        !merge &&
        !isSettled &&
        lastBatch &&
        lastOp &&
        operations.includes(lastOp)
      ) {
        merge = true;
      }
      if (e.api.isSplittingOnce()) {
        merge = false;
        e.tf.setSplittingOnce(undefined);
      }
      if (lastBatch && merge) {
        lastBatch.operations.push(op);
      } else {
        const batch = {
          operations: [op],
          selectionBefore: e.selection,
        };
        e.writeHistory('undos', batch);
      }

      while (undos.length > 100) {
        undos.shift();
      }

      history.redos = [];
    } else if (!isReplaying && op.type !== 'set_selection') {
      rebaseHistory(
        history as any,
        op as any,
        isNormalizingReplay ? 'before' : 'after',
        keepRemoteContent
      );
    }

    isSettled = false;
    apply(op);
  };

  normalizing.normalize = (options) => {
    normalize(options);

    if (e.api.isNormalizing()) {
      isSettled = true;
    }
  };

  e.setNodesBatch = (updates: NodeBatchUpdate[]) => {
    const ops = buildSetNodeBatchOperations(e, updates as any);

    applySetNodeBatchOperations(e, ops as any);
  };

  if (setChildren) {
    e.setChildren = (children) => {
      const previous = e.history.undos.at(-1);
      const count = previous?.operations.length;

      e.tf.withNewBatch(() => setChildren(children));

      const current = e.history.undos.at(-1);

      if (current !== previous || current?.operations.length !== count) {
        e.tf.setSplittingOnce(true);
      }
    };
  }

  e.writeHistory = (stack: 'redos' | 'undos', batch: any) => {
    e.history[stack].push(batch);
  };

  syncLegacyMethods(e);

  return e as T;
};

/** Check whether to merge an operation into the previous operation. */

const shouldMerge = (op: Operation, prev: Operation | undefined): boolean => {
  if (
    prev &&
    op.type === 'insert_text' &&
    prev.type === 'insert_text' &&
    op.offset === prev.offset + prev.text.length &&
    PathApi.equals(op.path, prev.path)
  ) {
    return true;
  }
  if (
    prev &&
    op.type === 'remove_text' &&
    prev.type === 'remove_text' &&
    op.offset + op.text.length === prev.offset &&
    PathApi.equals(op.path, prev.path)
  ) {
    return true;
  }

  return false;
};

/** Check whether an operation needs to be saved to the history. */

const shouldSave = (op: Operation, _: Operation | undefined): boolean => {
  if (op.type === 'set_selection') {
    return false;
  }

  return true;
};
