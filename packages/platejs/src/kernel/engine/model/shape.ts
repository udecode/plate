import { isInt } from './doc';
import type { Props } from './tree';

export const CAMEL = { colspan: 'colSpan', rowspan: 'rowSpan' } as const;
export type SpanName = keyof typeof CAMEL;
const MAX_SPAN = 1000;
export const spanOf = (cell: Props, name: SpanName): number => {
  const span = cell[name] ?? cell[CAMEL[name]];
  return isInt(span, 1) ? Math.min(span as number, MAX_SPAN) : 1;
};
