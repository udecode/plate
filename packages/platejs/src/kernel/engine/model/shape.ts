import type { Props } from './tree';

const SPANS = ['colspan', 'rowspan'] as const;
export type SpanName = (typeof SPANS)[number];
const MAX_SPAN = 1000;
export const spanOf = (cell: Props, name: SpanName): number => {
  const span = cell[name] ?? cell[name === 'colspan' ? 'colSpan' : 'rowSpan'];
  return Number.isSafeInteger(span) && (span as number) > 0
    ? Math.min(span as number, MAX_SPAN)
    : 1;
};
