import {
  createEditorView,
  type Editor,
  type EditorDocumentValue,
  type Path,
  SelectionApi,
} from '../../core';
import { getPlateRuntime } from '../../internal/plugin/compilePlateModel';
import { isLiveEditor } from '../../internal/plugin/conversionLaws';
import {
  CROSS_REF_FORMATS,
  formatCrossRefLabel,
  indexPageChromeDocument,
  type InlineCaptionKind,
  isInlineCaptionKind,
  isValidBookmarkSlug,
  PAGE_CHROME_CROSS_REF_TYPE,
  PAGE_CHROME_INLINE_CAPTION_TYPE,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  type PageChromeNodeLike,
} from '../../page-chrome';
import {
  type PageSettings,
  pageSettingsCodec,
  paginationPageField,
  tryDecodePageSettings,
} from '../../pagination';
import {
  type DocxExportOptions,
  type DocxExportResult,
  exportDocx,
} from './lib/exportDocx';

/** Options for `exportPagedDocx`. */
export type PagedDocxExportOptions = Omit<DocxExportOptions, 'projection'> &
  Readonly<{
    /**
     * Fallback `PageSettings` persisted to `layout.page` before export when the
     * document has not written `paginationPageField` yet. Defaults to the
     * installed `pagination` plugin's configured `initialState.page`.
     */
    fallbackPage?: PageSettings;
    plugins?: never;
    /**
     * Visible document projection to export.
     *
     * @default 'accepted'
     */
    projection?: DocxExportOptions['projection'];
    /**
     * Body root (`'main'` or `'tab:*'`) whose captions and cross-references are
     * refreshed before export. Defaults to the active view/selection body root
     * or `'main'`.
     */
    root?: string;
    schema?: never;
  }>;

const isSectionBodyRoot = (root: string): boolean =>
  root === 'main' || root.startsWith('tab:');

const resolveSectionBodyRoot = (
  editor: Editor,
  explicitRoot?: string
): string => {
  const selection = editor.read.selection();
  const candidate =
    explicitRoot ??
    editor.read.view.root() ??
    (selection ? SelectionApi.root(selection) : undefined) ??
    'main';

  return isSectionBodyRoot(candidate) ? candidate : 'main';
};

const readNamedRoot = (
  doc: EditorDocumentValue,
  root: string
): readonly PageChromeNodeLike[] | undefined => {
  if (!doc.roots || !Object.hasOwn(doc.roots, root)) return undefined;

  return doc.roots[root];
};

const readRootChildren = (
  doc: EditorDocumentValue,
  root: string
): readonly PageChromeNodeLike[] =>
  root === 'main' ? doc.children : (readNamedRoot(doc, root) ?? []);

const hasSectionBreak = (nodes: readonly PageChromeNodeLike[]): boolean =>
  nodes.some((node) => node.type === PAGE_CHROME_SECTION_BREAK_TYPE);

const stripSectionsField = (page: PageSettings): PageSettings => {
  const { sections: _sections, ...withoutSections } = page;

  return withoutSections;
};

const targetEditorForRoot = (editor: Editor, root: string): Editor => {
  const current = editor.read.view.root() ?? 'main';

  if (current === root) return editor;

  return root === 'main'
    ? createEditorView(editor, { root: undefined })
    : createEditorView(editor, { root });
};

const getInstalledPaginationPlugin = (editor: Editor) => {
  const plugin = getPlateRuntime(editor).plugins.pagination;

  return plugin && plugin.enabled !== false ? plugin : null;
};

const resolveFallbackPage = (
  editor: Editor,
  explicit?: PageSettings
): PageSettings | undefined => {
  if (explicit !== undefined) return explicit;
  const plugin = getInstalledPaginationPlugin(editor);
  const initialState = plugin?.initialState;
  const rawPage =
    initialState && 'page' in initialState ? initialState.page : undefined;

  return tryDecodePageSettings(rawPage) ?? undefined;
};

type PendingNodePatch = Readonly<{
  at: Path;
  props: Readonly<Record<string, string>>;
}>;

const refreshPagedDocumentChrome = (
  editor: Editor,
  fallbackPage?: PageSettings,
  root?: string
): void => {
  const targetRoot = resolveSectionBodyRoot(editor, root);
  const docSnapshot = editor.read.value();

  if (
    targetRoot !== 'main' &&
    readNamedRoot(docSnapshot, targetRoot) === undefined
  ) {
    return;
  }

  const children = readRootChildren(docSnapshot, targetRoot);
  const index = indexPageChromeDocument(children);
  const taken = new Set<string>();
  const collectBookmarks = (list: readonly PageChromeNodeLike[]) => {
    for (const node of list) {
      if (isValidBookmarkSlug(node.bookmark)) taken.add(node.bookmark);
      if (Array.isArray(node.children)) collectBookmarks(node.children);
    }
  };

  collectBookmarks(children);

  const counters: Record<InlineCaptionKind, number> = {
    equation: 0,
    figure: 0,
    listing: 0,
    table: 0,
  };
  const patches: PendingNodePatch[] = [];

  const walk = (list: readonly PageChromeNodeLike[], base: Path) => {
    list.forEach((node, offset) => {
      const at = [...base, offset];

      if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
        const kind: InlineCaptionKind = isInlineCaptionKind(node.captionKind)
          ? node.captionKind
          : 'figure';

        counters[kind] += 1;
        if (!isValidBookmarkSlug(node.bookmark)) {
          let slug = `${kind}_${counters[kind]}`;

          for (let n = 2; taken.has(slug) && n < 1000; n += 1) {
            slug = `${kind}_${counters[kind]}_${n}`;
          }
          taken.add(slug);
          patches.push({ at, props: { bookmark: slug } });
        }
      } else if (
        node.type === PAGE_CHROME_CROSS_REF_TYPE &&
        typeof node.targetId === 'string'
      ) {
        const format =
          CROSS_REF_FORMATS.find((entry) => entry === node.format) ??
          'label-and-number';
        const label = formatCrossRefLabel(
          index.bookmarksById[node.targetId],
          format
        );

        if (node.label !== label) {
          patches.push({ at, props: { label } });
        }
      }
      if (Array.isArray(node.children)) walk(node.children, at);
    });
  };

  walk(children, []);

  let nextPage: PageSettings | null = null;

  if (getInstalledPaginationPlugin(editor) !== null) {
    const mainHasBreaks = hasSectionBreak(docSnapshot.children);
    const current = editor.read.getField(paginationPageField);

    if (current === null && fallbackPage) {
      nextPage = pageSettingsCodec.decode(
        mainHasBreaks ? stripSectionsField(fallbackPage) : fallbackPage
      );
    } else if (
      mainHasBreaks &&
      current?.sections &&
      current.sections.length > 0
    ) {
      nextPage = pageSettingsCodec.decode(stripSectionsField(current));
    }
  }

  if (patches.length === 0 && nextPage === null) {
    return;
  }

  try {
    targetEditorForRoot(editor, targetRoot).update(
      { history: 'skip' },
      (tx) => {
        for (const patch of patches) {
          tx.nodes.set(patch.props, { at: patch.at });
        }
        if (nextPage !== null) {
          tx.setField(paginationPageField, nextPage);
        }
      }
    );
  } catch {
    // Read-only or restricted views export the current snapshot without mutating state.
  }
};

/**
 * Refresh paged document chrome (caption bookmarks, cross-reference labels,
 * and persisted `layout.page` settings) on a live editor and export a `.docx`
 * `Blob` via `exportDocx`.
 */
export async function exportPagedDocx(
  editor: Editor,
  options?: PagedDocxExportOptions
): Promise<DocxExportResult> {
  if (!isLiveEditor(editor)) {
    throw new TypeError('Paged DOCX export requires a live editor instance.');
  }

  const { fallbackPage, projection, root, ...docxOptions } = options ?? {};

  refreshPagedDocumentChrome(
    editor,
    resolveFallbackPage(editor, fallbackPage),
    root
  );

  return exportDocx(editor, {
    lossPolicy: 'allow',
    ...docxOptions,
    projection: projection ?? 'accepted',
  });
}
