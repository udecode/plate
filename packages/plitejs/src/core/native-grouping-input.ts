import { defineUpdateAnnotation } from './transaction-values';

export type NativeGroupingInput = Readonly<{
  composition?: number;
  origin: number;
}>;

export const nativeGroupingInput = defineUpdateAnnotation<NativeGroupingInput>({
  combine: (_previous, next) => next,
  key: 'history.native-grouping-input',
});

export type RecordedDeleteGroupingInput = Readonly<{
  blockPath: readonly number[];
  direction: 'backward' | 'forward';
  group: string;
  root: string;
}>;

export type HistoryGroupingIntent =
  | Readonly<{ kind: 'text-insert' }>
  | (RecordedDeleteGroupingInput & Readonly<{ kind: 'recorded-delete' }>);

export const combineHistoryGroupingIntent = (
  previous: HistoryGroupingIntent | null | undefined,
  next: HistoryGroupingIntent | null
): HistoryGroupingIntent | null => {
  if (previous === undefined) return next;
  if (previous?.kind === 'text-insert' && next?.kind === 'text-insert') {
    return previous;
  }

  return null;
};
