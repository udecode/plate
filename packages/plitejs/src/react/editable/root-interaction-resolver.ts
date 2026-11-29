import type { Range } from '../..';
import { resolveDOMTargetView } from '../../dom/internal';
import {
  closestShadowAware,
  containsShadowAware,
  isDOMElement,
  isDOMHTMLElement,
  isDOMNode,
} from '../../dom/utils/dom';
import { MAIN_ROOT_KEY } from '../root-key';
import { getExternalTextHostOwner } from './interaction-owner';

const INTERACTIVE_CHROME_TARGET = [
  'button',
  'input',
  'label',
  'select',
  'summary',
  'textarea',
  '[role="application"]',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="link"]:not([data-editor-inline="true"])',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="radiogroup"]',
  '[role="scrollbar"]',
  '[role="searchbox"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="tablist"]',
  '[role="textbox"]:not([data-editor="true"])',
  '[role="toolbar"]',
  '[role="treeitem"]',
  '[contenteditable]:not([contenteditable="false" i]):not([contenteditable="inherit" i]):not([data-editor="true"])',
  'a[href]:not([data-editor-inline="true"])',
  '[data-editor-root-chrome-ignore="true"]',
].join(', ');
export const INTERACTIVE_CONTROL_TARGET_SELECTOR = `${INTERACTIVE_CHROME_TARGET}, [data-editor-content-root-slot]`;
const NATIVE_EDITABLE_TARGET =
  '[data-editor-string], [data-editor-zero-width], [data-editor-leaf], [data-editor-node="text"], [data-editor-node="element"]';
const EDITABLE_ROOT_TARGET = '[data-editor="true"]';

export type RootInteractionTarget =
  | { kind: 'external' }
  | { kind: 'interactive-descendant'; target: Element }
  | {
      editableRoot: HTMLElement | null;
      kind: 'native-editable';
      target: Element;
    }
  | { editableRoot: HTMLElement; kind: 'editable-root'; target: HTMLElement }
  | { kind: 'root-chrome'; target: Element };

export type RootInteractionMouseDownAction =
  | { type: 'ignore' }
  | { type: 'place-native-editable' }
  | { preventDefault: true; type: 'activate-root' }
  | { preventDefault: true; type: 'place-editable-root' };

export type RootInteractionFocusSelection = 'end' | 'preserve' | 'restore';

export type RootInteractionMouseUpAction =
  | { type: 'ignore' }
  | { range: Range; type: 'set-selection' }
  | {
      fallbackSelection?: RootInteractionFocusSelection;
      selection: RootInteractionFocusSelection;
      type: 'focus-root';
    };

export type RootInteractionSelectionMode = 'end' | 'restore';

export const eventTargetToElement = (
  target: EventTarget | null
): Element | null => {
  if (isDOMElement(target)) {
    return target;
  }
  if (
    isDOMNode(target) &&
    (target.nodeType === target.TEXT_NODE ||
      target.nodeType === target.CDATA_SECTION_NODE)
  ) {
    if (target.parentElement) return target.parentElement;

    const parent = target.parentNode;

    return parent && 'host' in parent ? (parent as ShadowRoot).host : null;
  }

  return null;
};

const hasClosestWithin = (
  currentTarget: HTMLElement,
  target: Element,
  selector: string
) => {
  const match = closestShadowAware(target, selector);

  return isDOMElement(match) && containsShadowAware(currentTarget, match);
};

const findEditableRootTarget = (
  currentTarget: HTMLElement,
  target: Element
): HTMLElement | null => {
  const match = closestShadowAware(target, EDITABLE_ROOT_TARGET);

  if (isDOMHTMLElement(match) && containsShadowAware(currentTarget, match)) {
    return match;
  }

  return null;
};

const isCurrentTargetEditableRoot = (currentTarget: HTMLElement) =>
  currentTarget.matches(EDITABLE_ROOT_TARGET);

const isSameRootChromeEditableSurface = ({
  control,
  currentTarget,
  editableRoot,
  target,
}: {
  control?: object;
  currentTarget: HTMLElement;
  editableRoot: HTMLElement;
  target: Element;
}) => {
  const chromeRoot = currentTarget.getAttribute('data-editor-root-chrome');
  const editableRootKey =
    editableRoot.getAttribute('data-editor-root') ?? MAIN_ROOT_KEY;

  return (
    target === editableRoot &&
    chromeRoot === editableRootKey &&
    (!control || !!resolveDOMTargetView(control, editableRoot))
  );
};

export const resolveRootInteractionTarget = ({
  control,
  currentTarget,
  target,
}: {
  control?: object;
  currentTarget: HTMLElement;
  target: EventTarget | null;
}): RootInteractionTarget => {
  const element = eventTargetToElement(target);

  if (!element || !containsShadowAware(currentTarget, element)) {
    return { kind: 'external' };
  }

  const external = getExternalTextHostOwner(target);

  if (external && containsShadowAware(currentTarget, external.host)) {
    return { kind: 'interactive-descendant', target: element };
  }

  const editableRoot = findEditableRootTarget(currentTarget, element);

  if (
    !isCurrentTargetEditableRoot(currentTarget) &&
    editableRoot &&
    editableRoot !== currentTarget
  ) {
    if (
      isSameRootChromeEditableSurface({
        control,
        currentTarget,
        editableRoot,
        target: element,
      })
    ) {
      return {
        editableRoot,
        kind: 'editable-root',
        target: editableRoot,
      };
    }

    return { kind: 'interactive-descendant', target: element };
  }

  if (
    isCurrentTargetEditableRoot(currentTarget) &&
    editableRoot &&
    editableRoot !== currentTarget
  ) {
    return { kind: 'interactive-descendant', target: element };
  }

  if (hasClosestWithin(currentTarget, element, INTERACTIVE_CHROME_TARGET)) {
    return { kind: 'interactive-descendant', target: element };
  }

  if (isCurrentTargetEditableRoot(currentTarget)) {
    if (
      hasClosestWithin(
        currentTarget,
        element,
        '[data-editor-content-root-slot]'
      )
    ) {
      return { kind: 'interactive-descendant', target: element };
    }

    const nonEditableHost = closestShadowAware(element, '[contenteditable]');

    if (
      nonEditableHost &&
      nonEditableHost !== currentTarget &&
      containsShadowAware(currentTarget, nonEditableHost) &&
      nonEditableHost.getAttribute('contenteditable')?.toLowerCase() ===
        'false' &&
      !closestShadowAware(element, '[data-editor-void="true"]') &&
      !nonEditableHost.hasAttribute('data-editor-node')
    ) {
      return { kind: 'interactive-descendant', target: element };
    }
  }

  if (hasClosestWithin(currentTarget, element, NATIVE_EDITABLE_TARGET)) {
    return {
      editableRoot,
      kind: 'native-editable',
      target: element,
    };
  }

  if (isDOMHTMLElement(element) && element.matches(EDITABLE_ROOT_TARGET)) {
    return {
      editableRoot: element,
      kind: 'editable-root',
      target: element,
    };
  }

  return { kind: 'root-chrome', target: element };
};

export const resolveRootInteractionMouseDown = ({
  editableRootFocused,
  target,
}: {
  editableRootFocused?: boolean;
  target: RootInteractionTarget;
}): RootInteractionMouseDownAction => {
  if (target.kind === 'external' || target.kind === 'interactive-descendant') {
    return { type: 'ignore' };
  }

  if (target.kind === 'native-editable') {
    if (target.editableRoot) {
      return { type: 'place-native-editable' };
    }

    return { type: 'ignore' };
  }

  if (target.kind === 'editable-root') {
    if (editableRootFocused) {
      return { type: 'ignore' };
    }

    return {
      preventDefault: true,
      type: 'place-editable-root',
    };
  }

  return {
    preventDefault: true,
    type: 'activate-root',
  };
};

export const resolveRootInteractionMouseUp = ({
  eventRange,
  pendingAction,
  selection,
}: {
  eventRange: Range | null;
  pendingAction: RootInteractionMouseDownAction;
  selection: RootInteractionSelectionMode;
}): RootInteractionMouseUpAction => {
  if (pendingAction.type === 'ignore') {
    return { type: 'ignore' };
  }

  if (pendingAction.type === 'place-editable-root') {
    return {
      fallbackSelection: 'end',
      selection,
      type: 'focus-root',
    };
  }

  if (pendingAction.type === 'place-native-editable' && eventRange) {
    return {
      range: eventRange,
      type: 'set-selection',
    };
  }

  if (pendingAction.type === 'activate-root') {
    return {
      fallbackSelection: 'end',
      selection,
      type: 'focus-root',
    };
  }

  if (eventRange) {
    return {
      range: eventRange,
      type: 'set-selection',
    };
  }

  return {
    fallbackSelection: 'end',
    selection,
    type: 'focus-root',
  };
};
