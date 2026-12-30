import type { ContentMatch } from './content';
import type { Pos } from './doc';
import type { Edit } from './edit';
import { must } from './loom-helpers';
import { type Child, type Schema, advance, repair } from './schema';
import {
  type ElementJSON,
  type Tree,
  childBy,
  contentOf,
  eachChild,
  isContainer,
  sizeOf,
  toArray,
  typeOf,
} from './tree';

export type Ranges = ReadonlyArray<readonly [Pos, Pos]>;
const SMALL_LIST = 64;
export interface Past {
  was(start: Pos): ElementJSON | null;
  isKept(start: Pos): boolean;
  isRevived(start: Pos): boolean;
}
export function neededEdits(
  schema: Schema,
  tree: Tree,
  ranges: Ranges,
  past: Past
): readonly Edit[] {
  const isSpare = ({ node, start }: Child): boolean =>
    schema.isSpare(node) && !past.isKept(start);
  const edits: Edit[] = [];
  const corrections: Edit[] = [];
  const visit = (
    node: ElementJSON | null,
    content: Tree,
    start: Pos,
    first: number
  ): void => {
    const before = edits.length + corrections.length;
    let low = Infinity;
    let high = -1;
    let spare = false;
    let entered = -1;
    const end = start + content.size;
    for (
      let i = first;
      i < ranges.length && must(ranges[i])[0] <= end;
      i += 1
    ) {
      const [from, to] = must(ranges[i]);
      if (to < start) continue;
      eachChild(
        content,
        from - start,
        to - start,
        (child, at, index, close) => {
          const open = start + at;
          spare ||= isSpare({ node: child, start: open });
          low = Math.min(low, index);
          high = Math.max(high, index);
          if (index <= entered || !isContainer(child)) return;
          if (to <= open || from >= start + close) return;
          entered = index;
          visit(child, contentOf(child), open + 1, i);
        }
      );
    }
    if (edits.length + corrections.length > before) return;
    const isSmall = content.count <= SMALL_LIST;
    if (
      isSmall &&
      schema.canHoldSpares(content) &&
      toArray(content).some((child) => schema.isSpare(child))
    ) {
      eachChild(content, 0, content.size, (child, at) => {
        spare ||= isSpare({ node: child, start: start + at });
      });
    }
    const isLegal = !spare && advance(content, schema.matchOf(node))?.validEnd;
    const windowed = !isSmall && high >= 0;
    const fixes = isLegal
      ? []
      : (windowed && repairRange(node, content, start, low, high + 1)) ||
        repairRange(node, content, start, 0, content.count);
    if (!fixes && !node) {
      throw new RangeError('The top content cannot be repaired');
    }
    if (!fixes) {
      edits.push({ from: start - 1, to: start }, { from: end, to: end + 1 });
    } else if (fixes.length) edits.push(...fixes);
    else {
      for (const { type, check } of schema.corrections) {
        if (type === node?.type) {
          corrections.push(
            ...check(node, start - 1, {
              schema,
              previous: past.was(start - 1),
              isRevived: (at) => past.isRevived(at),
            })
          );
        }
      }
    }
  };
  const repairRange = (
    node: ElementJSON | null,
    content: Tree,
    start: Pos,
    low: number,
    high: number
  ): readonly Edit[] | null => {
    const children: Child[] = [];
    const first =
      low < content.count ? childBy(content, low).start : content.size;
    let end = first;
    for (let i = low; i < high; i += 1) {
      const child = childBy(content, i);
      children.push({ node: child.node, start: start + child.start });
      end = child.start + sizeOf(child.node);
    }
    const state = advanceRange(content, schema.matchOf(node), 0, first);
    if (!state) return null;
    const rest = (from: ContentMatch): boolean =>
      advanceRange(content, from, end, content.size)?.validEnd === true;
    const whole = node !== null && low === 0 && high === content.count;
    return repair(schema, children, state, start + end, rest, whole, isSpare);
  };
  visit(null, tree, 0, 0);
  return edits.length ? edits : corrections;
}
function advanceRange(
  content: Tree,
  match: ContentMatch,
  from: number,
  to: number
): ContentMatch | null {
  if (from === 0 && to === content.size) return advance(content, match);
  let state: ContentMatch | null = match;
  if (state.loop && !(content.types & ~state.loop)) return state;
  eachChild(content, from, to, (node, start) => {
    if (start < from || start >= to || !state) return;
    state = state.next.get(typeOf(node)) ?? null;
  });
  return state;
}
export function mergeRanges(ranges: Ranges): Ranges {
  const out: Array<[Pos, Pos]> = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
