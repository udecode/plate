import {
  type Editor,
  fieldGet,
  nodesSet,
  type Path,
  selectionGet,
  selectionRoot,
  valueGet,
} from '../../core';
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
  createDocxView,
  getPlateRuntime,
  isLiveEditor,
} from '../internal/plateAdapter.internal';
import {
  type DocxExportOptions,
  type DocxExportResult,
  exportDocx,
} from './lib/exportDocx';

/** Options for exporting a live paginated editor to DOCX. */
export type PagedDocxExportOptions = Omit<DocxExportOptions, 'projection'> &
  Readonly<{
    fallbackPage?: PageSettings;
    plugins?: never;
    projection?: DocxExportOptions['projection'];
    root?: string;
    schema?: never;
  }>;

const stripSections = ({ sections: _s, ...rest }: PageSettings): PageSettings =>
  rest;

const getPaginationPlugin = (editor: Editor) => {
  const p = getPlateRuntime(editor).plugins.pagination;
  return p && p.enabled !== false ? p : null;
};

const refreshPagedDocumentChrome = (
  editor: Editor,
  fallbackPage?: PageSettings,
  explicitRoot?: string
): void => {
  const sel = selectionGet(editor);
  const cand =
    explicitRoot ??
    editor.state.root ??
    (sel ? selectionRoot(sel) : undefined) ??
    'main';
  const targetRoot = cand === 'main' || cand.startsWith('tab:') ? cand : 'main';
  const doc = valueGet(editor);
  const named =
    doc.roots && Object.hasOwn(doc.roots, targetRoot)
      ? doc.roots[targetRoot]
      : undefined;
  if (targetRoot !== 'main' && named === undefined) return;

  const children: readonly PageChromeNodeLike[] =
    targetRoot === 'main' ? doc.children : (named ?? []);
  const index = indexPageChromeDocument(children);
  const taken = new Set<string>();
  const collectBm = (list: readonly PageChromeNodeLike[]) => {
    for (const n of list) {
      if (isValidBookmarkSlug(n.bookmark)) taken.add(n.bookmark);
      if (Array.isArray(n.children)) collectBm(n.children);
    }
  };
  collectBm(children);

  const counters: Record<InlineCaptionKind, number> = {
    equation: 0,
    figure: 0,
    listing: 0,
    table: 0,
  };
  const patches: Array<
    Readonly<{ at: Path; props: Readonly<Record<string, string>> }>
  > = [];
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
        const fmt =
          CROSS_REF_FORMATS.find((e) => e === node.format) ??
          'label-and-number';
        const label = formatCrossRefLabel(
          index.bookmarksById[node.targetId],
          fmt
        );
        if (node.label !== label) patches.push({ at, props: { label } });
      }
      if (Array.isArray(node.children)) walk(node.children, at);
    });
  };
  walk(children, []);

  let nextPage: PageSettings | null = null;
  if (getPaginationPlugin(editor) !== null) {
    const mainHasBreaks = doc.children.some(
      (n) => n.type === PAGE_CHROME_SECTION_BREAK_TYPE
    );
    const current = fieldGet(editor, paginationPageField);
    if (current === null && fallbackPage) {
      nextPage = pageSettingsCodec.decode(
        mainHasBreaks ? stripSections(fallbackPage) : fallbackPage
      );
    } else if (mainHasBreaks && current?.sections?.length) {
      nextPage = pageSettingsCodec.decode(stripSections(current));
    }
  }
  if (patches.length === 0 && nextPage === null) return;

  try {
    const target =
      (editor.state.root ?? 'main') === targetRoot
        ? editor
        : createDocxView(editor, {
            root: targetRoot === 'main' ? undefined : targetRoot,
          });
    target.update({ history: 'skip' }, (tx) => {
      for (const p of patches) nodesSet(tx, p.props, { at: p.at });
      if (nextPage !== null) tx.setField(paginationPageField, nextPage);
    });
  } catch {
    /* ignore read-only editor refresh failure */
  }
};

/** Exports a live paginated editor to a DOCX archive with refreshed page chrome. */
export async function exportPagedDocx(
  editor: Editor,
  options?: PagedDocxExportOptions
): Promise<DocxExportResult> {
  if (!isLiveEditor(editor)) {
    throw new TypeError('Paged DOCX export requires a live editor instance.');
  }
  const { fallbackPage, projection, root, ...docxOptions } = options ?? {};
  const initState = getPaginationPlugin(editor)?.initialState;
  const resolvedFallback =
    fallbackPage ??
    (initState && 'page' in initState
      ? (tryDecodePageSettings(initState.page) ?? undefined)
      : undefined);
  refreshPagedDocumentChrome(editor, resolvedFallback, root);
  return exportDocx(editor, {
    lossPolicy: 'allow',
    ...docxOptions,
    projection: projection ?? 'accepted',
  });
}
