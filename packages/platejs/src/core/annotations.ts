// Which annotations are over the text of a document: at a place, and all of them in a row. None of it needs a page.
import {
  type AnnotationEntry,
  type AnnotationHit,
  CHANNELS,
  type HighlightChannel,
} from './facets';
import type { Light } from './lanes';
import { isInline, span, textOf } from './read';
import { recall } from './recall';
import type { Doc, EditorState, NodeJSON, NodeKey, Point, Span } from './types';

type PlacedNode = ReturnType<Doc['blocks']>[number];
type Channels = readonly HighlightChannel[];
/** What knows the highlights of one view. */
export interface LightReader {
  readonly state: EditorState;
  lights(node: NodeJSON, key: NodeKey, up?: NodeJSON): readonly Light[];
}

/** The same for all places of one annotation, and for no other one. */
export const nameOf = ({ key, source }: AnnotationHit) =>
  JSON.stringify([source, key]);
const widthOf = ({ range: { anchor, focus } }: AnnotationHit) =>
  focus.pos - anchor.pos;
/** The annotations over the text of a block. */
const hitsIn = (
  reader: LightReader,
  root: string | undefined,
  { key: block, node, pos }: Pick<PlacedNode, 'key' | 'node' | 'pos'>,
  up?: NodeJSON,
  channels: Channels = CHANNELS
): readonly AnnotationHit[] =>
  reader
    .lights(node, block, up)
    .flatMap(({ channel, from, key, source, to }) =>
      key === undefined || !channels.includes(channel)
        ? []
        : {
            source,
            key,
            channel,
            range: span(pos + 1 + from, pos + 1 + to, root),
          }
    );

/** The annotations at most `slack` letters from a place, the topmost first. */
export function hitsNear(
  reader: LightReader,
  { pos, root }: Point,
  slack: number,
  channels?: Channels
): readonly AnnotationHit[] {
  const { state } = reader;
  const { doc } = state;
  const chain = doc
    .resolve({ pos, assoc: 1, ...(root !== undefined && { root }) })
    .flatMap(({ key }) => {
      const hit = doc.node(key);
      return hit && !isInline(state, hit.value)
        ? { key, pos: hit.at.pos, node: hit.value }
        : [];
    });
  const block = chain.at(-1);
  if (!block) return [];
  return hitsIn(reader, root, block, chain.at(-2)?.node, channels)
    .filter(
      ({ range: { anchor, focus } }) =>
        anchor.pos - slack <= pos && pos <= focus.pos + slack
    )
    .sort(
      (a, b) =>
        CHANNELS.indexOf(b.channel) - CHANNELS.indexOf(a.channel) ||
        widthOf(a) - widthOf(b)
    );
}
/** All annotations of a root, each one once, in the order of the document. */
export function entriesIn(
  reader: LightReader,
  root: string | undefined,
  channels?: Channels
): readonly AnnotationEntry[] {
  const { state } = reader;
  const found = new Map<string, AnnotationHit & { ranges: Span[] }>();
  const visit = (at: PlacedNode, up?: NodeJSON) => {
    if (isInline(state, at.node)) return;
    const hits = [...hitsIn(reader, root, at, up, channels)];
    for (const hit of hits.sort(
      (a, b) =>
        a.range.anchor.pos - b.range.anchor.pos || widthOf(b) - widthOf(a)
    )) {
      const { ranges } = recall(found, nameOf(hit), () => ({
        ...hit,
        ranges: [],
      }));
      ranges.push(hit.range);
    }
    for (const child of at.inside()) visit(child, at.node);
  };
  const whole = span(0, state.doc.size(root), root);
  for (const block of state.doc.blocks(whole)) visit(block);
  return [...found.values()].map((entry) => ({
    ...entry,
    text: entry.ranges.map((range) => textOf(state, range)).join('\n'),
  }));
}

const WORDS: ReadonlyArray<
  readonly [channels: RegExp, one: string, more: string]
> = [
  [/^comment/, 'comment', 'comments'],
  [/^review/, 'suggestion', 'suggestions'],
  [/^find/, 'match', 'matches'],
  [/error$/, 'error', 'errors'],
  [/warning$/, 'warning', 'warnings'],
  [/info$/, 'note', 'notes'],
];
/** How many there are of each kind, such as `2 comments, 1 error`. */
export const countsOf = (hits: readonly AnnotationHit[]) =>
  WORDS.flatMap(([channels, one, more]) => {
    const { length } = hits.filter(({ channel }) => channels.test(channel));
    return length ? `${length} ${length > 1 ? more : one}` : [];
  }).join(', ');
