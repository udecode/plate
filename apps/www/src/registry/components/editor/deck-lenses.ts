import {
  type DeckSlide,
  type DeckSlideLensTarget,
  type ProjectDeckOptions,
  getDeckSlideKey,
  selectDeckSlideRootIndices,
} from 'platejs/labs/deck';
import { type EditorLens, defineLens } from 'platejs/labs/lens';

export { type DeckSlideLensTarget, getDeckSlideKey };

export type DeckSlideLensOptions = ProjectDeckOptions &
  Readonly<{
    name?: string;
    readOnly?: boolean;
  }>;

/**
 * Create a Plate `#4` writable bidirectional `EditorLens` for one projected
 * slide. Mounting `<EditorRoot editor={editor} lens={lens}>` projects the live
 * canonical blocks of that slide while physically excluding speaker notes,
 * `[draft]`/`[hidden]` sections, other slides, and off-frame board scratchpads.
 */
export function createDeckSlideLens(
  slide: DeckSlide | DeckSlideLensTarget,
  options: DeckSlideLensOptions = {}
): EditorLens {
  const lensName = options.name ?? `deck:${getDeckSlideKey(slide)}`;

  return defineLens({
    blocks: {
      ...(slide.kind === 'document'
        ? {
            canInsert: (block, { root }) =>
              block.locked !== true &&
              selectDeckSlideRootIndices(
                [block],
                root,
                { kind: 'document' },
                options
              ).includes(0),
          }
        : {}),
      writable: (block) => block.locked !== true,
      select: (children, ctx) =>
        selectDeckSlideRootIndices(children, ctx?.root, slide, options),
    },
    name: lensName,
    ...(options.readOnly ? { readOnly: true } : {}),
  });
}
