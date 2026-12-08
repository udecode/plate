import type { Path, RootKey } from '../..';
import { isDOMElement } from '../../dom';
import {
  getFlatTreeParentElement,
  isDOMHTMLElement,
} from '../../dom/utils/dom';
import { getPliteNodePathFromDOMElement } from '../hooks/use-plite-node-ref';
import { MAIN_ROOT_KEY } from '../root-key';
import type { PliteViewBoundaryOwner } from './content-root-navigation';
import { eventTargetToElement } from './root-interaction-resolver';

export const closestFlatTree = (
  element: Element | null | undefined,
  selector: string
): Element | null => {
  let current: Element | null = element ?? null;

  while (current) {
    if (current.matches?.(selector)) return current;
    current = getFlatTreeParentElement(current);
  }

  return null;
};

export const findElementsInFlatSubtree = (
  root: Element,
  selector: string,
  limit = Number.POSITIVE_INFINITY
): Element[] => {
  const matches: Element[] = [];
  const stack: Array<Element | ShadowRoot> = [root];
  const seen = new Set<Element | ShadowRoot>();

  while (stack.length > 0) {
    const current = stack.pop();

    if (!current || seen.has(current)) continue;
    seen.add(current);

    if (
      current !== root &&
      isDOMElement(current) &&
      current.matches(selector)
    ) {
      matches.push(current);
      if (matches.length >= limit) return matches;
    }

    if (
      isDOMElement(current) &&
      current.tagName === 'SLOT' &&
      typeof (current as HTMLSlotElement).assignedElements === 'function'
    ) {
      const assigned = (current as HTMLSlotElement).assignedElements({
        flatten: true,
      });

      if (assigned.length > 0) {
        for (let index = assigned.length - 1; index >= 0; index -= 1) {
          const element = assigned[index];
          if (element) stack.push(element);
        }
        continue;
      }
    }

    if (isDOMElement(current) && current.shadowRoot) {
      stack.push(current.shadowRoot);
      continue;
    }

    const { children } = current;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push(child);
    }
  }

  return matches;
};

export const findElementInFlatSubtree = (
  root: Element,
  selector: string
): Element | null => findElementsInFlatSubtree(root, selector, 1)[0] ?? null;

export const getEditableRootFromTarget = (
  target: EventTarget | null
): RootKey => {
  const element = eventTargetToElement(target);
  const editableRoot = closestFlatTree(element, '[data-editor="true"]');

  return editableRoot?.getAttribute('data-editor-root') ?? MAIN_ROOT_KEY;
};

const parseContentRootOwnerPath = (value: string | null): Path | null => {
  if (!value) {
    return null;
  }

  const path = value.split(',').map((part) => Number.parseInt(part, 10));

  return path.every(Number.isFinite) ? path : null;
};

const readSlotOwnerHop = (
  slotElement: Element,
  childRoot: RootKey
): {
  hop: PliteViewBoundaryOwner;
  nextSearchStart: Element | null;
} | null => {
  const htmlSlotElement = isDOMHTMLElement(slotElement) ? slotElement : null;
  const slotOwnerPath = htmlSlotElement
    ? parseContentRootOwnerPath(
        htmlSlotElement.getAttribute('data-editor-content-root-owner-path')
      )
    : null;
  const slotOwnerRoot = htmlSlotElement
    ? htmlSlotElement.getAttribute('data-editor-content-root-owner-root')
    : null;
  const parentElement = getFlatTreeParentElement(slotElement);
  const ownerElement = closestFlatTree(
    parentElement,
    '[data-editor-node="element"][data-editor-path]'
  );
  const ownerEditorElement = closestFlatTree(
    ownerElement,
    '[data-editor="true"]'
  );
  const ownerPath =
    slotOwnerPath ??
    (isDOMHTMLElement(ownerElement)
      ? getPliteNodePathFromDOMElement(ownerElement)
      : null);
  const ownerRoot =
    slotOwnerRoot ??
    ownerEditorElement?.getAttribute('data-editor-root') ??
    MAIN_ROOT_KEY;

  if (!ownerPath) {
    return null;
  }

  return {
    hop: {
      childRoot,
      ownerPath,
      ownerRoot,
    },
    nextSearchStart: parentElement,
  };
};

export const getContentRootOwnerFromTarget = ({
  childRoot,
  target,
}: {
  childRoot: RootKey;
  target: EventTarget | null;
}): PliteViewBoundaryOwner | null => {
  if (childRoot === MAIN_ROOT_KEY) {
    return null;
  }

  const hops: PliteViewBoundaryOwner[] = [];
  const seenSlots = new Set<Element>();
  let currentElement = eventTargetToElement(target);
  let expectedChildRoot: RootKey = childRoot;

  while (currentElement) {
    const slotElement = closestFlatTree(
      currentElement,
      '[data-editor-content-root-slot]'
    );

    if (!slotElement || seenSlots.has(slotElement)) {
      break;
    }
    seenSlots.add(slotElement);

    if (hops.length > 0) {
      const slotChildRoot =
        findElementInFlatSubtree(
          slotElement,
          '[data-editor="true"]'
        )?.getAttribute('data-editor-root') ?? MAIN_ROOT_KEY;

      if (slotChildRoot !== expectedChildRoot) {
        break;
      }
    }

    const parsed = readSlotOwnerHop(slotElement, expectedChildRoot);

    if (!parsed) {
      break;
    }

    hops.push(parsed.hop);
    if (parsed.hop.ownerRoot === MAIN_ROOT_KEY) {
      break;
    }
    expectedChildRoot = parsed.hop.ownerRoot;
    currentElement = parsed.nextSearchStart;
  }

  let chained: PliteViewBoundaryOwner | null = null;

  for (let index = hops.length - 1; index >= 0; index -= 1) {
    const hop = hops[index];

    chained = chained ? { ...hop, parent: chained } : hop;
  }

  return chained;
};
