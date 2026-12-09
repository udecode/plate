import {
  type Editor,
  type EditorIndex,
  definePluginPoint,
  getPluginContributions,
  getViewPresentation,
} from '../../facade';

type PagedFlowFootnoteCitation = Readonly<{
  definitionKey: string;
  id?: string;
  originTextOffset?: number;
}>;

type PagedFlowBlockHint = Readonly<{
  footnotes?: readonly PagedFlowFootnoteCitation[];
  layoutDependent?: boolean;
  orphans?: number;
  widows?: number;
}>;

export type PagedFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, PagedFlowBlockHint>;
  footnoteDefinitionKeys?: ReadonlySet<string>;
}>;

type PagedFootnoteItem = Readonly<{
  continuedFromPrev: boolean;
  continuedOnNext: boolean;
  height: number;
  id: string;
  lineRange?: readonly [startLine: number, endLine: number];
  originBlockKey: string;
}>;

export type PagedFootnoteRenderContext = Readonly<{
  footnotes: readonly PagedFootnoteItem[];
  pageCount: number;
  pageIndex: number;
  rect: Readonly<{
    height: number;
    left: number;
    top: number;
    width: number;
  }>;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

export type PagedFootnoteRenderer = (
  props: PagedFootnoteRenderContext
) => unknown;

export const paginationFlowSource = definePluginPoint<
  EditorIndex<PagedFlowSnapshot>
>('pagination-flow-source');

export const paginationFootnotesRenderer =
  definePluginPoint<PagedFootnoteRenderer>('pagination-footnotes-renderer');

export const resolveContributedPaginationFlow = (
  editor: Editor
): EditorIndex<PagedFlowSnapshot> | undefined =>
  getPluginContributions(editor, paginationFlowSource).at(-1);

export const resolveContributedFootnotesRenderer = (
  editor: Editor
): PagedFootnoteRenderer | undefined =>
  getPluginContributions(editor, paginationFootnotesRenderer).at(-1);

export type ProjectedFootnoteTarget<E extends Editor = Editor> = Readonly<{
  containerEl: HTMLElement | null;
  lensEditor: E;
}>;

export type PendingPagedFootnoteFocus = Readonly<{
  definitionKey: string;
  readOnly: boolean;
  ref: string;
}>;

type HostFootnoteRegistry = {
  active: boolean;
  pendingFocus: PendingPagedFootnoteFocus | null;
  targets: Map<string, ProjectedFootnoteTarget>;
};

const HOST_REGISTRIES = new WeakMap<object, HostFootnoteRegistry>();
const LENS_TO_HOST = new WeakMap<object, Editor>();

const getHostRegistry = (editor: Editor): HostFootnoteRegistry => {
  const presentation = getViewPresentation(editor);
  let entry = HOST_REGISTRIES.get(presentation);

  if (!entry) {
    entry = {
      active: false,
      pendingFocus: null,
      targets: new Map(),
    };
    HOST_REGISTRIES.set(presentation, entry);
  }

  return entry;
};

export const setPagedFootnoteHostActive = (
  editor: Editor,
  active: boolean
): void => {
  const registry = getHostRegistry(editor);

  registry.active = active;
  if (!active) {
    registry.pendingFocus = null;
  }
};

export const isPagedFootnoteHostActive = (editor: Editor): boolean =>
  HOST_REGISTRIES.get(getViewPresentation(editor))?.active ?? false;

export const registerPagedFootnoteHostLink = (
  lensEditor: Editor,
  hostEditor: Editor
): (() => void) => {
  const lensPresentation = getViewPresentation(lensEditor);

  LENS_TO_HOST.set(lensEditor, hostEditor);
  LENS_TO_HOST.set(lensPresentation, hostEditor);

  return () => {
    if (LENS_TO_HOST.get(lensEditor) === hostEditor) {
      LENS_TO_HOST.delete(lensEditor);
    }
    if (LENS_TO_HOST.get(lensPresentation) === hostEditor) {
      LENS_TO_HOST.delete(lensPresentation);
    }
  };
};

export const getPagedFootnoteHostEditor = <E extends Editor>(editor: E): E =>
  (LENS_TO_HOST.get(editor) ??
    LENS_TO_HOST.get(getViewPresentation(editor)) ??
    editor) as E;

export const registerProjectedFootnoteTargets = (
  hostEditor: Editor,
  lensEditor: Editor,
  definitionKeys: readonly string[],
  containerEl: HTMLElement | null
): (() => void) => {
  const registry = getHostRegistry(hostEditor);
  const target: ProjectedFootnoteTarget = { containerEl, lensEditor };

  for (const key of definitionKeys) {
    registry.targets.set(key, target);
  }

  return () => {
    for (const key of definitionKeys) {
      if (registry.targets.get(key) === target) {
        registry.targets.delete(key);
      }
    }
  };
};

export const getProjectedFootnoteTarget = <E extends Editor = Editor>(
  hostEditor: Editor,
  definitionKey: string
): ProjectedFootnoteTarget<E> | undefined =>
  HOST_REGISTRIES.get(getViewPresentation(hostEditor))?.targets.get(
    definitionKey
  ) as ProjectedFootnoteTarget<E> | undefined;

export const setPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus | null
): void => {
  getHostRegistry(hostEditor).pendingFocus = pending;
};

export const consumePendingPagedFootnoteFocus = (
  hostEditor: Editor,
  definitionKeys: ReadonlySet<string>
): PendingPagedFootnoteFocus | null => {
  const registry = HOST_REGISTRIES.get(getViewPresentation(hostEditor));
  const pending = registry?.pendingFocus;

  if (!pending || !definitionKeys.has(pending.definitionKey)) return null;
  registry.pendingFocus = null;

  return pending;
};
