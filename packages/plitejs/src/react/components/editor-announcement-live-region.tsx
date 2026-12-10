import type { Editor, Value } from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { getLastDeliveredCommitVersion } from '../../core/public-state';
import { getScreenReaderAnnouncements } from '../../core/screen-reader-announcement';
import {
  closestShadowAware,
  containsShadowAware,
  getActiveElement,
  getFlatTreeParentElement,
  pageOf,
} from '../../dom/utils/dom';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';

const VISUALLY_HIDDEN_CSS =
  'border:0;clip-path:inset(50%);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px;';

type SharedDocumentLiveRegion = {
  count: number;
  element: HTMLSpanElement;
};

type AnnouncerRecord = {
  addDocument: (doc: Document) => () => void;
  documents: Map<Document, number>;
  speak: (message: string, sourceElement?: HTMLElement | null) => boolean;
};

const DOCUMENT_LIVE_REGIONS = new WeakMap<Document, SharedDocumentLiveRegion>();
const ANNOUNCERS = new WeakMap<Editor, AnnouncerRecord>();

const getDefaultDocument = (): Document | null =>
  typeof document === 'undefined' ? null : document;

const ensureDocumentLiveRegionElement = (
  doc: Document,
  entry: SharedDocumentLiveRegion
): HTMLSpanElement => {
  if (!entry.element.isConnected && doc.body) {
    doc.body.append(entry.element);
  }

  return entry.element;
};

const acquireDocumentLiveRegion = (doc: Document): (() => void) => {
  let entry = DOCUMENT_LIVE_REGIONS.get(doc);

  if (!entry) {
    const element = doc.createElement('span');

    element.setAttribute('aria-atomic', 'true');
    element.setAttribute('aria-live', 'polite');
    element.setAttribute('data-editor-live-region', 'true');
    element.setAttribute('role', 'status');
    element.setAttribute('style', VISUALLY_HIDDEN_CSS);
    doc.body?.append(element);
    entry = { count: 0, element };
    DOCUMENT_LIVE_REGIONS.set(doc, entry);
  }
  entry.count += 1;

  let released = false;

  return () => {
    if (released) return;
    released = true;

    const current = DOCUMENT_LIVE_REGIONS.get(doc);

    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) {
      current.element.replaceChildren();
      current.element.remove();
      DOCUMENT_LIVE_REGIONS.delete(doc);
    }
  };
};

const isElementAudible = (region: HTMLElement) => {
  if (!region.isConnected) return false;
  if (
    typeof region.checkVisibility === 'function' &&
    !region.checkVisibility({ visibilityProperty: true })
  ) {
    return false;
  }

  for (
    let element: Element | null = region;
    element;
    element = getFlatTreeParentElement(element)
  ) {
    if (
      element.hasAttribute('hidden') ||
      element.hasAttribute('inert') ||
      element.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true'
    ) {
      return false;
    }
  }

  return true;
};

const focusedDocumentOf = (page: Document): Document => {
  let current = page;

  while (true) {
    const active = getActiveElement(current);
    const nextDoc =
      active && 'contentDocument' in active
        ? (active as HTMLIFrameElement).contentDocument
        : null;

    if (!nextDoc || nextDoc === current) return current;
    current = nextDoc;
  }
};

const chooseDocumentSpeaker = (
  documents: ReadonlyMap<Document, number>,
  sourceElement?: HTMLElement | null
): HTMLSpanElement | null => {
  if (sourceElement) {
    const entry = DOCUMENT_LIVE_REGIONS.get(sourceElement.ownerDocument);

    if (!entry) return null;

    return ensureDocumentLiveRegionElement(sourceElement.ownerDocument, entry);
  }

  let fallback: HTMLSpanElement | null = null;

  for (const doc of documents.keys()) {
    const entry = DOCUMENT_LIVE_REGIONS.get(doc);

    if (!entry) continue;

    const element = ensureDocumentLiveRegionElement(doc, entry);

    if (!element.isConnected) continue;
    if (doc === focusedDocumentOf(pageOf(doc))) return element;
    fallback ??= element;
  }

  return fallback;
};

const createAnnouncer = (owner: Editor): AnnouncerRecord => {
  const documents = new Map<Document, number>();
  let totalRefs = 0;
  let lastVersion = getLastDeliveredCommitVersion(owner);
  let lastSpeaker: HTMLSpanElement | null = null;

  const speak = (text: string, sourceElement?: HTMLElement | null): boolean => {
    const trimmed = text.trim();

    if (!trimmed) return false;
    if (sourceElement && !isElementAudible(sourceElement)) return false;

    const next = chooseDocumentSpeaker(documents, sourceElement);

    if (!next) return false;
    if (lastSpeaker && lastSpeaker !== next) lastSpeaker.replaceChildren();

    const message = next.ownerDocument.createElement('span');

    message.textContent = trimmed;
    next.replaceChildren(message);
    lastSpeaker = next;

    return true;
  };

  const unsubscribe = owner.subscribeCommit((commit) => {
    if (commit.version <= lastVersion) return;
    lastVersion = commit.version;

    const messages = getScreenReaderAnnouncements(commit.effects);

    if (messages.length === 0) return;

    speak(messages.join(' '));
  });

  const addDocument = (doc: Document) => {
    const releaseRegion = acquireDocumentLiveRegion(doc);

    documents.set(doc, (documents.get(doc) ?? 0) + 1);
    totalRefs += 1;

    let released = false;

    return () => {
      if (released) return;
      released = true;

      const nextDocCount = (documents.get(doc) ?? 1) - 1;

      if (nextDocCount <= 0) {
        documents.delete(doc);
        if (lastSpeaker?.ownerDocument === doc) {
          lastSpeaker.replaceChildren();
          lastSpeaker = null;
        }
      } else {
        documents.set(doc, nextDocCount);
      }

      totalRefs -= 1;
      releaseRegion();

      if (totalRefs <= 0) {
        if (lastSpeaker) {
          lastSpeaker.replaceChildren();
          lastSpeaker = null;
        }
        unsubscribe();
        ANNOUNCERS.delete(owner);
      }
    };
  };

  return { addDocument, documents, speak };
};

const isWithinAny = (
  target: Node | null,
  containers: ReadonlyArray<HTMLElement | null | undefined>
): boolean => {
  if (!target) return false;
  for (const container of containers) {
    if (container && containsShadowAware(container, target)) {
      return true;
    }
  }

  return false;
};

export const canDeliverViewportJump = ({
  reason,
  scrollElements,
  sourceElement,
}: Readonly<{
  reason: 'jump' | 'scroll';
  scrollElements: ReadonlyArray<HTMLElement | null | undefined>;
  sourceElement: HTMLElement | null;
}>): boolean => {
  if (sourceElement) {
    if (!isElementAudible(sourceElement)) return false;

    const active = getActiveElement(sourceElement.ownerDocument);

    if (reason === 'scroll') {
      return isWithinAny(active, [sourceElement, ...scrollElements]);
    }
    if (!active) return true;
    if (isWithinAny(active, [sourceElement, ...scrollElements])) return true;

    const activeEditorHost = closestShadowAware(active, '[data-editor="true"]');

    // Explicit jump from external chrome (outline/TOC/Find) is allowed, but
    // never hijack speech while focus lives inside a different editor view.
    return (
      activeEditorHost === null ||
      containsShadowAware(sourceElement, activeEditorHost) ||
      containsShadowAware(activeEditorHost, sourceElement)
    );
  }

  // Standalone grid without `tableRef`: allow explicit jumps and focused scroll containers.
  if (reason === 'jump') return true;

  const connectedScrollers = scrollElements.filter(
    (el): el is HTMLElement => el != null && el.isConnected
  );

  if (connectedScrollers.length === 0) return true;

  return connectedScrollers.some((scroller) => {
    const active = getActiveElement(scroller.ownerDocument);

    return active !== null && containsShadowAware(scroller, active);
  });
};

/**
 * Speak a view-local message through the document's shared polite live region
 * without mutating document state or bumping commit versions.
 */
export const announceToEditorLiveRegion = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  message: string,
  sourceElement?: HTMLElement | null
): boolean => {
  const announcer = ANNOUNCERS.get(getEditorRuntimeOwner(editor));

  if (!announcer) return false;

  return announcer.speak(message, sourceElement);
};

const registerEditorAnnouncementDocument = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  doc: Document | null
): (() => void) => {
  if (!doc) return () => {};

  const owner = getEditorRuntimeOwner(editor);
  let announcer = ANNOUNCERS.get(owner);

  if (!announcer) {
    announcer = createAnnouncer(owner);
    ANNOUNCERS.set(owner, announcer);
  }

  return announcer.addDocument(doc);
};

export const useEditorAnnouncementLiveRegion = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>
) => {
  useIsomorphicLayoutEffect(() => {
    const rootDoc =
      (
        editor as { api?: { dom?: { root?: () => HTMLElement | null } } }
      ).api?.dom?.root?.()?.ownerDocument ?? getDefaultDocument();

    return registerEditorAnnouncementDocument(editor, rootDoc);
  }, [editor]);
};
