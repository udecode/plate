import { createEditor, type Editor } from 'platejs';
import {
  type DeckSlide,
  type DeckSlideLensTarget,
  type ProjectDeckOptions,
  getDeckSlideKey,
  selectDeckSlideRootIndices,
} from 'platejs/labs/deck';
import { type EditorLens, defineLens } from 'platejs/labs/lens';
import {
  type DocId,
  type DocUrl,
  type Workspace,
  type CreateMultiBufferOptions,
  type ExcerptInput,
  type MultiBuffer,
  createMultiBuffer,
} from 'platejs/labs/workspace';

export { type DeckSlideLensTarget, getDeckSlideKey };

export type DeckSlideLensOptions = ProjectDeckOptions &
  Readonly<{
    name?: string;
    readOnly?: boolean;
  }>;

export type DeckSlideExcerptOptions = DeckSlideLensOptions &
  Readonly<{
    authored?: ExcerptInput['authored'];
    id?: string;
    meta?: ExcerptInput['meta'];
    root?: ExcerptInput['root'];
  }>;

export type DeckMultiBufferSource = Readonly<{
  authored?: ExcerptInput['authored'];
  doc: DocId | DocUrl;
  id?: string;
  meta?: ExcerptInput['meta'];
  options?: DeckSlideLensOptions;
  readOnly?: boolean;
  slide: DeckSlide | DeckSlideLensTarget;
}>;

function isFullDeckSlide(
  value: DeckSlide | DeckSlideLensTarget
): value is DeckSlide {
  return 'document' in value && 'source' in value;
}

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

/**
 * Build a `#16` `MultiBuffer` `ExcerptInput` wrapping a slide's `#4`
 * bidirectional `EditorLens` so slides from one or more workspace documents
 * compose into a single live editable deck buffer.
 */
export function createDeckSlideExcerpt(
  doc: DocId | DocUrl,
  slide: DeckSlide | DeckSlideLensTarget,
  options: DeckSlideExcerptOptions = {}
): ExcerptInput {
  const { authored, id, meta, root, ...lensOptions } = options;
  const slideMeta: Record<string, number | string> = isFullDeckSlide(slide)
    ? {
        slideId: slide.id,
        slideKind: slide.kind,
        slideNumber: slide.slideNumber,
        slideTitle: slide.title,
      }
    : {
        ...(slide.id ? { slideId: slide.id } : {}),
        slideKind: slide.kind,
      };

  return {
    ...(authored ? { authored } : {}),
    doc,
    id:
      id ??
      (isFullDeckSlide(slide)
        ? slide.id
        : (slide.id ?? getDeckSlideKey(slide))),
    lens: createDeckSlideLens(slide, lensOptions),
    meta: { ...slideMeta, ...meta },
    ...(lensOptions.readOnly ? { readOnly: true } : {}),
    ...(root ? { root } : {}),
  };
}

/**
 * Create a live bidirectional `#16` `MultiBuffer` over projected slides drawn
 * from one or more documents in a `Workspace`.
 */
export function createDeckMultiBuffer<
  TSourceEditor extends Editor = Editor,
  TCompositeEditor extends Editor = Editor,
>(
  workspace: Workspace<TSourceEditor>,
  sources: readonly DeckMultiBufferSource[],
  options: Omit<
    CreateMultiBufferOptions<TSourceEditor, TCompositeEditor>,
    'excerpts'
  > = {}
): MultiBuffer<TCompositeEditor> {
  const excerpts = sources.map((source) =>
    createDeckSlideExcerpt(source.doc, source.slide, {
      ...source.options,
      ...(source.authored ? { authored: source.authored } : {}),
      ...(source.id ? { id: source.id } : {}),
      ...(source.meta ? { meta: source.meta } : {}),
      ...(source.readOnly ? { readOnly: true } : {}),
    })
  );

  const defaultCreateEditor = (() => {
    if (options.createEditor) return undefined;
    for (const source of sources) {
      const ed = workspace.doc(source.doc).editor();
      if (ed) {
        const plugins = ed.plugins.input;
        return () =>
          createEditor({
            initialValue: {
              children: [{ children: [{ text: '' }], type: 'paragraph' }],
            },
            plugins,
          }) as unknown as TCompositeEditor;
      }
    }
    return undefined;
  })();

  return createMultiBuffer(workspace, {
    ...(defaultCreateEditor ? { createEditor: defaultCreateEditor } : {}),
    ...options,
    excerpts,
  });
}
