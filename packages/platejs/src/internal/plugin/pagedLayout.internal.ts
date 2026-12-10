import { type Editor, getViewPresentation } from '../../facade';

type BlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

type IntrospectorLike = Readonly<{
  getPageOfBlock: (key: string) => BlockLocation | null;
}>;

type Entry = {
  byHost: Map<HTMLElement, IntrospectorLike>;
  listeners: Set<() => void>;
};

const ENTRIES = new WeakMap<object, Entry>();

const getEntry = (editor: Editor): Entry => {
  const key = getViewPresentation(editor);
  let entry = ENTRIES.get(key);

  if (!entry) {
    entry = { byHost: new Map(), listeners: new Set() };
    ENTRIES.set(key, entry);
  }

  return entry;
};

export const setPagedLayoutIntrospector = (
  editor: Editor,
  host: HTMLElement | null,
  introspector: IntrospectorLike | null
): void => {
  if (!host) return;
  const entry = getEntry(editor);
  const prev = entry.byHost.get(host) ?? null;

  if (prev === introspector) return;
  if (introspector) {
    entry.byHost.delete(host);
    entry.byHost.set(host, introspector);
  } else {
    entry.byHost.delete(host);
  }
  entry.listeners.forEach((listener) => listener());
};

export const getPagedBlockLocation = (
  editor: Editor,
  blockKey: string,
  editableRef?: Readonly<{ current: HTMLElement | null }>
): BlockLocation | null => {
  const entry = ENTRIES.get(getViewPresentation(editor));

  if (!entry || entry.byHost.size === 0) return null;
  if (editableRef) {
    const host = editableRef.current;

    return host
      ? (entry.byHost.get(host)?.getPageOfBlock(blockKey) ?? null)
      : null;
  }

  let latest: IntrospectorLike | null = null;

  for (const intro of entry.byHost.values()) latest = intro;

  return latest?.getPageOfBlock(blockKey) ?? null;
};

export const subscribePagedBlockLocation = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const entry = getEntry(editor);

  entry.listeners.add(listener);

  return () => {
    entry.listeners.delete(listener);
  };
};
