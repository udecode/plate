import type { Editor } from '../../core';
import { renderInkPassageSvg } from '../export';
import { readPassageSpans } from '../export/inkSvg.internal';
import {
  getInkLayout,
  type InkImagesOptions,
} from '../inkImageRendererPort.internal';
import {
  boundsOf,
  distanceToRect,
  edges,
  type InkRect,
  shifted,
} from '../lib/inkGeometry.internal';
import { isInkHighlighter } from '../lib/inkPen.internal';
import { classifyInkMark } from '../lib/inkReflow.internal';
import { readDigitized } from '../lib/inkStore.internal';
import { inkPassageWords } from '../lib/inkText.internal';
import type { InkPassage, InkPassageMark, InkPassageSvg } from '../types';

/** Strokes this many pixels or milliseconds apart are not of one drawing. */
const FAR = 48;
const LATE = 4000;
type Drawn = Readonly<{ bounds: InkRect; end: number; start: number }>;
const isNear = (a: Drawn, b: Drawn) => {
  const { bottom, left, right, top } = a.bounds;
  const { height, left: x, top: y, width } = b.bounds;
  const around = edges(left - width, top - height, right, bottom);
  const late = Math.max(0, a.start - b.end, b.start - a.end);
  return distanceToRect([x, y], around) / FAR + late / LATE <= 1;
};

/** Groups the indexes of strokes that are near in place and time together (DBSCAN, where one stroke can start a group). */
const clusterInk = (items: readonly Drawn[]) => {
  const left = new Set(items.keys());
  return [...left].flatMap((first) => {
    if (!left.delete(first)) return [];
    const group = [first];
    for (const at of group) {
      const near = [...left].filter((other) => isNear(items[at], items[other]));
      for (const other of near) left.delete(other);
      group.push(...near);
    }
    return [group.sort((a, b) => a - b)];
  });
};
const inOrder = (values: Iterable<number>) =>
  [...new Set(values)].sort((a, b) => a - b);

/** Reads the text around some marks, the words each of them touches, and which of them belong together. */
export const inkPassages = (
  editor: Editor,
  ids: readonly string[]
): readonly InkPassage[] =>
  readPassageSpans(editor.state, ids).map(
    ({ copy, marks: items, start, text }) => {
      const words = inkPassageWords(text, start);
      const marks = items.map((item): InkPassageMark => {
        const { author, brush, id, margin } = item.mark;
        const touched = item.runs.map((run) =>
          [...words.keys()].filter(
            (i) => words[i].start < run.end && words[i].end > run.start
          )
        );
        const gaps = item.runs.flatMap((run, i) => {
          const before = words.filter(({ end }) => end <= run.start);
          return touched[i].length > 0 ? [] : [before.length];
        });
        const roundId = readDigitized(editor, id)?.roundId;
        return {
          author,
          gaps: inOrder(gaps),
          id,
          kind: isInkHighlighter(brush) ? 'highlighter' : 'pen',
          ...(margin && { margin: margin.side }),
          ...(roundId && { roundId }),
          shape: classifyInkMark(item.mark, item.copy, item.block),
          words: inOrder(touched.flat()),
        };
      });
      const groups = clusterInk(
        items.map(({ block, mark: { at, samples } }) => ({
          bounds: shifted(boundsOf([samples]), -block.left, -block.top),
          end: at + (samples.at(-1)?.[3] ?? 0),
          start: at,
        }))
      );
      const clusters = groups.map((group) => {
        const own = group.map((i) => marks[i]);
        const isMargin = own.every(({ margin }) => margin);
        return {
          id: own[0].id,
          markIds: own.map(({ id }) => id),
          position: isMargin ? ('margin' as const) : ('text' as const),
          words: inOrder(own.flatMap((mark) => mark.words)),
        };
      });
      const { block, id } = copy;
      return { block, clusters, copy: id, marks, start, text, words };
    }
  );
const toPng = async (svg: string): Promise<string> => {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = image.ownerDocument.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')?.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
};

/**
 * Draws passages of ink as PNG data URLs, on the lines that the page shows now
 * when the ink of the editor is on a page. It needs a browser. A passage
 * without a mark that can be placed gives `null`.
 */
export const inkImages = (
  editor: Editor,
  passages: readonly InkPassage[],
  options?: Partial<InkImagesOptions>
): Promise<ReadonlyArray<InkPassageSvg | null>> =>
  Promise.all(
    passages.map(async (passage) => {
      const { block } = passage;
      const layout = getInkLayout(editor)?.(block);
      const lineBoxes = layout && { [block]: layout };
      const svg = renderInkPassageSvg(editor, passage, {
        ...options,
        lineBoxes,
      });
      if (!svg) return null;
      const pictures = [svg.inkAlone, svg.inkOnText].map(toPng);
      const [inkAlone, inkOnText] = await Promise.all(pictures);
      return { ...svg, inkAlone, inkOnText };
    })
  );
