import React, { type CSSProperties, useRef } from 'react';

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

const visuallyHiddenStyle: CSSProperties = {
  border: 0,
  clipPath: 'inset(50%)',
  height: 1,
  margin: -1,
  overflow: 'hidden',
  padding: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
  width: 1,
};

type RegisterRegion = (region: HTMLElement) => () => void;

type AnnouncerRecord = Readonly<{
  register: RegisterRegion;
  speak: (message: string, sourceElement?: HTMLElement | null) => boolean;
}>;

const ANNOUNCERS = new WeakMap<Editor, AnnouncerRecord>();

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

const isAudible = isElementAudible;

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

const buildAncestorDepths = (origin: Element | null): Map<Element, number> => {
  const depths = new Map<Element, number>();
  const path: Element[] = [];

  for (
    let element: Element | null = origin;
    element;
    element = getFlatTreeParentElement(element)
  ) {
    path.push(element);
  }
  path.reverse().forEach((element, depth) => depths.set(element, depth));

  return depths;
};

/**
 * Ranks regions: audible before hidden, focused browsing context before
 * unfocused frames, then by the depth of the deepest flat-tree ancestor shared
 * with the focused element (or explicit `sourceElement`), then by registration order.
 */
const chooseSpeaker = (
  regions: ReadonlySet<HTMLElement>,
  sourceElement?: HTMLElement | null
) => {
  if (sourceElement) {
    const sourceDoc = sourceElement.ownerDocument;
    const sourceDepths = buildAncestorDepths(sourceElement);
    let speaker: HTMLElement | null = null;
    let speakerDepth = -1;

    for (const region of regions) {
      if (!region.isConnected || region.ownerDocument !== sourceDoc) continue;
      if (!isAudible(region)) continue;

      let depth = -1;

      for (
        let element: Element | null = region;
        element && depth === -1;
        element = getFlatTreeParentElement(element)
      ) {
        depth = sourceDepths.get(element) ?? -1;
      }

      if (speaker === null || depth > speakerDepth) {
        speaker = region;
        speakerDepth = depth;
      }
    }

    return speaker;
  }

  const focusDepthsByDocument = new Map<Document, Map<Element, number>>();
  const focusedDocByPage = new Map<Document, Document>();
  const getFocusedDoc = (doc: Document) => {
    const page = pageOf(doc);
    const cached = focusedDocByPage.get(page);

    if (cached) return cached;

    const focusedDoc = focusedDocumentOf(page);
    focusedDocByPage.set(page, focusedDoc);

    return focusedDoc;
  };
  const getFocusDepths = (doc: Document) => {
    const cached = focusDepthsByDocument.get(doc);

    if (cached) return cached;

    const depths = buildAncestorDepths(getActiveElement(doc));

    focusDepthsByDocument.set(doc, depths);

    return depths;
  };

  let speaker: HTMLElement | null = null;
  let speakerAudible = false;
  let speakerInFocusedDoc = false;
  let speakerDepth = -1;

  for (const region of regions) {
    if (!region.isConnected) continue;

    const audible = isAudible(region);
    const inFocusedDoc =
      region.ownerDocument === getFocusedDoc(region.ownerDocument);
    const depths = getFocusDepths(region.ownerDocument);
    let depth = -1;

    for (
      let element: Element | null = region;
      element && depth === -1;
      element = getFlatTreeParentElement(element)
    ) {
      depth = depths.get(element) ?? -1;
    }

    const better =
      audible !== speakerAudible
        ? audible
        : inFocusedDoc !== speakerInFocusedDoc
          ? inFocusedDoc
          : depth > speakerDepth;

    if (speaker === null || better) {
      speaker = region;
      speakerAudible = audible;
      speakerInFocusedDoc = inFocusedDoc;
      speakerDepth = depth;
    }
  }

  return speaker;
};

const createAnnouncer = (owner: Editor): AnnouncerRecord => {
  const regions = new Set<HTMLElement>();
  let lastVersion = getLastDeliveredCommitVersion(owner);
  let speaker: HTMLElement | null = null;

  const speak = (text: string, sourceElement?: HTMLElement | null): boolean => {
    const trimmed = text.trim();

    if (!trimmed) return false;
    if (sourceElement && !isAudible(sourceElement)) return false;

    const next = chooseSpeaker(regions, sourceElement);

    if (!next) return false;
    if (speaker !== next) speaker?.replaceChildren();

    const message = next.ownerDocument.createElement('span');

    message.textContent = trimmed;
    next.replaceChildren(message);
    speaker = next;

    return true;
  };

  const unsubscribe = owner.subscribeCommit((commit) => {
    if (commit.version <= lastVersion) return;
    lastVersion = commit.version;

    const messages = getScreenReaderAnnouncements(commit.effects);

    if (messages.length === 0) return;

    speak(messages.join(' '));
  });

  const register: RegisterRegion = (region) => {
    regions.add(region);

    return () => {
      regions.delete(region);
      if (speaker === region) {
        speaker = null;
        region.replaceChildren();
      }
      if (regions.size === 0) {
        unsubscribe();
        ANNOUNCERS.delete(owner);
      }
    };
  };

  return { register, speak };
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
 * Speak a view-local message through the editor's mounted polite live region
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

const registerAnnouncementRegion = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  editor: Editor<V, TPlugins>,
  region: HTMLElement
) => {
  const owner = getEditorRuntimeOwner(editor);
  let announcer = ANNOUNCERS.get(owner);

  if (!announcer) {
    announcer = createAnnouncer(owner);
    ANNOUNCERS.set(owner, announcer);
  }

  return announcer.register(region);
};

/**
 * One polite live region per Plite React provider. Every region of one editor
 * registers with that editor's announcer, which writes each announcement into
 * one of them.
 */
export const EditorAnnouncementLiveRegion = <
  V extends Value,
  TPlugins extends readonly unknown[],
>({
  editor,
}: {
  editor: Editor<V, TPlugins>;
}) => {
  const regionRef = useRef<HTMLSpanElement>(null);

  useIsomorphicLayoutEffect(() => {
    const region = regionRef.current;

    return region ? registerAnnouncementRegion(editor, region) : undefined;
  }, [editor]);

  // React must render no children here: the announcer replaces them across React roots.
  return (
    <span
      aria-atomic="true"
      aria-live="polite"
      ref={regionRef}
      role="status"
      style={visuallyHiddenStyle}
    />
  );
};
