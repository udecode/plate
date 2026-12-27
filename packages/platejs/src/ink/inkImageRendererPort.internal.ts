import type { Editor, PortToken, Transaction } from '../core';
import type {
  InkCopy,
  InkDigitizedMeta,
  InkMark,
  InkPassage,
  InkPassageSvg,
  InkPassageSvgOptions,
  InkRoundRecord,
} from './index';

/** Options for rendering ink passage images. */
export type InkImagesOptions = Readonly<{
  maxSide: number;
  priorMarkIds?: readonly string[];
}>;

/**
 * Two PNG data URLs for one passage (`inkAlone` and `inkOnText`), each mark's
 * bounding box in picture pixels (`[left, top, right, bottom]`), and each
 * inline void's visible text keyed by its character offset in the saved copy.
 */
export type InkPassageImages = Readonly<{
  boxes: Readonly<
    Record<
      string,
      readonly [left: number, top: number, right: number, bottom: number]
    >
  >;
  inkAlone: string;
  inkOnText: string;
  voids: Readonly<Record<number, string>>;
}>;

export type InkImageRenderer = (
  passages: readonly InkPassage[],
  options: InkImagesOptions
) => Promise<ReadonlyArray<InkPassageImages | null>>;

export const INK_IMAGE_RENDERER_PORT: PortToken<InkImageRenderer> =
  /*#__PURE__*/
  Object.freeze({
    description: 'ink.imageRenderer',
    id:
      /*#__PURE__*/
      Symbol.for('platejs.port.ink.imageRenderer'),
  });

export interface InkAgentRuntime {
  readonly copy: (editor: Editor, id: string) => InkCopy | undefined;
  readonly digitized: (
    editor: Editor,
    markId: string
  ) => boolean | InkDigitizedMeta | undefined;
  readonly mark: (editor: Editor, id: string) => InkMark | undefined;
  readonly marks: (editor: Editor) => readonly InkMark[];
  readonly passages: (
    editor: Editor,
    markIds: readonly string[]
  ) => readonly InkPassage[];
  readonly renderPassageSvg: (
    editor: Editor,
    passage: InkPassage,
    options?: InkPassageSvgOptions
  ) => InkPassageSvg | null;
  readonly round: (editor: Editor, id: string) => InkRoundRecord | undefined;
  readonly setDigitized: (
    tx: Transaction,
    markIds: readonly string[],
    value: boolean | InkDigitizedMeta
  ) => void;
  readonly shownMarks: (editor: Editor) => readonly InkMark[];
}

export const INK_AGENT_PORT: PortToken<InkAgentRuntime> =
  /*#__PURE__*/
  Object.freeze({
    description: 'ink.agentRuntime',
    id:
      /*#__PURE__*/
      Symbol.for('platejs.port.ink.agentRuntime'),
  });
