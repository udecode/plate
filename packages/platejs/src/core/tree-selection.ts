import type { Span } from './types';

/** The root of a range. A range over two roots is an error, since no edit can cover it. */
export function selectionRoot({
  anchor: { root },
  focus,
}: Span): string | undefined {
  if (focus.root !== root) throw new Error('Range crosses roots');
  return root;
}
