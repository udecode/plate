import React, { useRef } from 'react';

import type { Editor, Value } from '../..';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { getLastDeliveredCommitVersion } from '../../core/public-state';
import { getScreenReaderAnnouncements } from '../../core/screen-reader-announcement';
import { subscribeEditorDOMScope } from '../../dom/plugin/dom-editor';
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
  currentOwner: Editor | null;
  element: HTMLSpanElement;
};

type AnchorReg = { doc: Document; release: () => void };

type AnnouncerRecord = {
  registerAnchor: (anchor: HTMLElement) => () => void;
  speak: (message: string, sourceElement?: HTMLElement | null) => boolean;
};

const DOCUMENT_LIVE_REGIONS = new WeakMap<Document, SharedDocumentLiveRegion>();
const ANNOUNCERS = new WeakMap<Editor, AnnouncerRecord>();

const isElementAudible = (region: HTMLElement) => {
  if (
    !region.isConnected ||
    (typeof region.checkVisibility === 'function' &&
      !region.checkVisibility({ visibilityProperty: true }))
  ) {
    return false;
  }

  for (let el: Element | null = region; el; el = getFlatTreeParentElement(el)) {
    if (
      el.hasAttribute('hidden') ||
      el.hasAttribute('inert') ||
      el.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true'
    ) {
      return false;
    }
  }

  return true;
};

const isAnchorAudible = (anchor: HTMLElement) =>
  anchor.isConnected &&
  !!anchor.parentElement &&
  isElementAudible(anchor.parentElement);

const clearHidingAttrs = (el: HTMLElement) => {
  el.removeAttribute('aria-hidden');
  el.removeAttribute('inert');
  el.removeAttribute('hidden');
};

const clearIfOwned = (doc: Document, owner: Editor) => {
  const entry = DOCUMENT_LIVE_REGIONS.get(doc);

  if (entry?.currentOwner === owner) {
    entry.element.replaceChildren();
    entry.currentOwner = null;
  }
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
    entry = { count: 0, currentOwner: null, element };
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
    if (current.count > 0) return;
    current.currentOwner = null;
    current.element.replaceChildren();
    current.element.remove();
    DOCUMENT_LIVE_REGIONS.delete(doc);
  };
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

const ancestorDepths = (origin: Element | null) => {
  const path: Element[] = [];

  for (let el = origin; el; el = getFlatTreeParentElement(el)) path.push(el);
  return new Map(path.reverse().map((el, i) => [el, i]));
};

const sharedDepth = (
  start: Element | null,
  depths: ReadonlyMap<Element, number>
) => {
  for (let el = start; el; el = getFlatTreeParentElement(el)) {
    const depth = depths.get(el);

    if (depth !== undefined) return depth;
  }
  return -1;
};

const chooseSpeakerAnchor = (
  anchors: ReadonlyMap<HTMLElement, AnchorReg>,
  sourceElement?: HTMLElement | null
) => {
  const focusDepths = new Map<Document, Map<Element, number>>();
  const focusedDocs = new Map<Document, Document>();
  const sourceDepths = sourceElement ? ancestorDepths(sourceElement) : null;

  let best: HTMLElement | null = null;
  let bestAudible = false;
  let bestFocused = false;
  let bestDepth = -1;

  for (const anchor of anchors.keys()) {
    if (!anchor.isConnected) continue;
    const doc = anchor.ownerDocument;
    const audible = isAnchorAudible(anchor);

    if (sourceElement && sourceDepths) {
      if (doc !== sourceElement.ownerDocument || !audible) continue;
      const depth = sharedDepth(anchor.parentElement, sourceDepths);

      if (!best || depth > bestDepth) {
        best = anchor;
        bestDepth = depth;
      }
      continue;
    }

    const page = pageOf(doc);
    let focusedDoc = focusedDocs.get(page);

    if (!focusedDoc) {
      focusedDocs.set(page, (focusedDoc = focusedDocumentOf(page)));
    }
    let depths = focusDepths.get(doc);

    if (!depths) {
      focusDepths.set(doc, (depths = ancestorDepths(getActiveElement(doc))));
    }
    const inFocusedDoc = doc === focusedDoc;
    const depth = sharedDepth(anchor.parentElement, depths);

    if (
      !best ||
      (audible && !bestAudible) ||
      (audible === bestAudible &&
        ((inFocusedDoc && !bestFocused) ||
          (inFocusedDoc === bestFocused && depth > bestDepth)))
    ) {
      best = anchor;
      bestAudible = audible;
      bestFocused = inFocusedDoc;
      bestDepth = depth;
    }
  }

  return best;
};

const createAnnouncer = (owner: Editor): AnnouncerRecord => {
  const anchors = new Map<HTMLElement, AnchorReg>();
  let lastVersion = getLastDeliveredCommitVersion(owner);
  let lastSpeakerDoc: Document | null = null;

  const hasAnchorInDoc = (doc: Document) => {
    for (const reg of anchors.values()) {
      if (reg.doc === doc) return true;
    }
    return false;
  };

  const syncAnchorDocs = () => {
    for (const [anchor, reg] of anchors) {
      const currentDoc = anchor.ownerDocument;

      if (currentDoc === reg.doc) continue;
      const prevDoc = reg.doc;

      reg.doc = currentDoc;
      reg.release();
      reg.release = acquireDocumentLiveRegion(currentDoc);
      if (!hasAnchorInDoc(prevDoc)) {
        clearIfOwned(prevDoc, owner);
        if (lastSpeakerDoc === prevDoc) lastSpeakerDoc = null;
      }
    }
  };

  const speak = (text: string, sourceElement?: HTMLElement | null): boolean => {
    const trimmed = text.trim();

    if (!trimmed || (sourceElement && !isElementAudible(sourceElement))) {
      return false;
    }

    syncAnchorDocs();
    const winning = chooseSpeakerAnchor(anchors, sourceElement);
    const targetDoc =
      winning?.ownerDocument ?? sourceElement?.ownerDocument ?? null;
    const entry = targetDoc ? DOCUMENT_LIVE_REGIONS.get(targetDoc) : undefined;

    if (!targetDoc || !entry) return false;

    const { element } = entry;

    if (!isElementAudible(element)) {
      clearHidingAttrs(element);
      const host =
        (winning &&
        winning.ownerDocument === targetDoc &&
        isAnchorAudible(winning)
          ? winning.parentElement
          : null) ??
        (sourceElement &&
        sourceElement.ownerDocument === targetDoc &&
        isElementAudible(sourceElement)
          ? sourceElement.parentElement
          : null) ??
        targetDoc.body;

      if (host && element.parentElement !== host) host.append(element);
    }

    if (lastSpeakerDoc && lastSpeakerDoc !== targetDoc) {
      clearIfOwned(lastSpeakerDoc, owner);
    }

    const message = element.ownerDocument.createElement('span');

    message.textContent = trimmed;
    element.replaceChildren(message);
    entry.currentOwner = owner;
    lastSpeakerDoc = targetDoc;

    return true;
  };

  const unsubscribe = owner.subscribeCommit((commit) => {
    if (commit.version <= lastVersion) return;
    lastVersion = commit.version;
    const messages = getScreenReaderAnnouncements(commit.effects);

    if (messages.length > 0) speak(messages.join(' '));
  });
  const stopDomScope = subscribeEditorDOMScope(owner, syncAnchorDocs);

  const registerAnchor = (anchor: HTMLElement) => {
    const doc = anchor.ownerDocument;
    const reg: AnchorReg = { doc, release: acquireDocumentLiveRegion(doc) };

    anchors.set(anchor, reg);

    let released = false;

    return () => {
      if (released) return;
      released = true;

      const currentDoc = reg.doc;
      const entry = DOCUMENT_LIVE_REGIONS.get(currentDoc);

      if (
        entry &&
        entry.count > 1 &&
        currentDoc.body &&
        (entry.element.parentElement === anchor.parentElement ||
          !entry.element.isConnected)
      ) {
        clearHidingAttrs(entry.element);
        currentDoc.body.append(entry.element);
      }

      anchors.delete(anchor);
      if (!hasAnchorInDoc(currentDoc)) {
        clearIfOwned(currentDoc, owner);
        if (lastSpeakerDoc === currentDoc) lastSpeakerDoc = null;
      }
      reg.release();

      if (anchors.size === 0) {
        if (lastSpeakerDoc) {
          clearIfOwned(lastSpeakerDoc, owner);
          lastSpeakerDoc = null;
        }
        stopDomScope();
        unsubscribe();
        ANNOUNCERS.delete(owner);
      }
    };
  };

  return { registerAnchor, speak };
};

const isWithinAny = (
  target: Node | null,
  containers: ReadonlyArray<HTMLElement | null | undefined>
) => !!target && containers.some((c) => !!c && containsShadowAware(c, target));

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
    if (!active || isWithinAny(active, [sourceElement, ...scrollElements])) {
      return true;
    }

    const activeEditorHost = closestShadowAware(active, '[data-editor="true"]');

    return (
      activeEditorHost === null ||
      containsShadowAware(sourceElement, activeEditorHost) ||
      containsShadowAware(activeEditorHost, sourceElement)
    );
  }

  if (reason === 'jump') return true;

  const connectedScrollers = scrollElements.filter(
    (el): el is HTMLElement => el != null && el.isConnected
  );

  return (
    connectedScrollers.length === 0 ||
    connectedScrollers.some((scroller) => {
      const active = getActiveElement(scroller.ownerDocument);

      return active !== null && containsShadowAware(scroller, active);
    })
  );
};

export const announceToEditorLiveRegion = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  message: string,
  sourceElement?: HTMLElement | null
): boolean =>
  ANNOUNCERS.get(getEditorRuntimeOwner(editor))?.speak(
    message,
    sourceElement
  ) ?? false;

export const EditorAnnouncementLiveRegion = <
  V extends Value,
  TPlugins extends readonly unknown[],
>({
  editor,
}: {
  editor: Editor<V, TPlugins>;
}) => {
  const anchorRef = useRef<HTMLSpanElement>(null);

  useIsomorphicLayoutEffect(() => {
    const anchor = anchorRef.current;

    if (!anchor) return undefined;
    const owner = getEditorRuntimeOwner(editor);
    let announcer = ANNOUNCERS.get(owner);

    if (!announcer) {
      announcer = createAnnouncer(owner);
      ANNOUNCERS.set(owner, announcer);
    }

    return announcer.registerAnchor(anchor);
  }, [editor]);

  return <span data-editor-live-region-anchor="" hidden ref={anchorRef} />;
};
