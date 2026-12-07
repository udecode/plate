import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { Editor, RootKey } from '../..';
import { getEditorRuntime } from '../../core/editor-runtime';
import {
  isLatestPresentedContentView,
  markRootViewUsed,
  readRootContentTarget,
  readRootViewContentUse,
} from '../../core/root-target';
import { getSelection, isDOMElement, isDOMNode } from '../../dom';
import {
  findDOMRootRuntime,
  getEventTargetInRoot,
  isNodeSelectionFocusTarget,
  readEditableDOMSelectionPoints,
} from '../../dom/plugin/dom-root-runtime';
import {
  CHROME_INTERACTIVE_CONTROL_SELECTOR,
  CHROME_LINK_SELECTOR,
  closestShadowAware,
  containsShadowAware,
  FOREIGN_CONTENTEDITABLE_SELECTOR,
  isDOMHTMLElement,
  NATIVE_INTERACTIVE_CONTROL_SELECTOR,
} from '../../dom/utils/dom';
import { getViewPresentation } from '../../editor-runtime-view';
import type {
  EditableHandlerContext,
  EditableKeyDownHandler,
} from '../components/editable';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import {
  type EditableDOMRuntime,
  findMountedEditableDOMRuntime,
} from './editable-dom-runtime';
import { applyUserKeyDownHandler } from './keyboard-input-strategy';
import { getEditorRuntimeOwner, toInternalRoot } from './runtime-editor-api';

type ExternalHostOwner = Readonly<{
  root: () => HTMLElement | null;
  focus: () => void;
  blur: () => void;
  keyDown: (
    event: Readonly<{ nativeEvent: KeyboardEvent }>,
    deliver: () => void
  ) => void;
}>;

const EXTERNAL_HOSTS = new WeakMap<HTMLElement, ExternalHostOwner>();

export const registerExternalTextHost = (
  host: HTMLElement,
  owner: ExternalHostOwner
) => {
  if (EXTERNAL_HOSTS.has(host)) {
    throw new Error('The external text host already has an owner.');
  }
  EXTERNAL_HOSTS.set(host, owner);
  return () => {
    if (EXTERNAL_HOSTS.get(host) === owner) EXTERNAL_HOSTS.delete(host);
  };
};

export const getExternalTextHostOwner = (target: EventTarget | null) => {
  let node = target && 'nodeType' in target ? (target as Node) : null;
  while (node) {
    if (node.nodeType === 1) {
      const host = node as HTMLElement;
      const owner = EXTERNAL_HOSTS.get(host);
      const ownerRoot = owner?.root();
      if (owner && ownerRoot && containsShadowAware(ownerRoot, host)) {
        return { host, owner };
      }
    }
    node =
      node.parentNode ??
      (node.nodeType === 11 && 'host' in node
        ? (node as ShadowRoot).host
        : null);
  }
  return null;
};

export type NestedEditable =
  | Readonly<{
      element: HTMLElement;
      kind: 'view';
      root: RootKey;
      view: ReactRuntimeEditor;
    }>
  | Readonly<{ element: HTMLElement; kind: 'foreign' }>;

const parentAcrossShadow = (element: Element): Element | null =>
  element.parentElement ??
  (element.parentNode?.nodeType === 11 && 'host' in element.parentNode
    ? (element.parentNode as ShadowRoot).host
    : null);

const findInteractiveMatch = (
  start: Element,
  selector: string,
  withinElement: (owner: Element | null | undefined) => owner is Element
): Element | null => {
  let match = closestShadowAware(start, selector);
  while (match && !isDOMHTMLElement(match) && !match.hasAttribute('role')) {
    const parent = parentAcrossShadow(match);
    match = parent ? closestShadowAware(parent, selector) : null;
  }

  return withinElement(match) ? match : null;
};

const nodeToElement = (target: EventTarget | null): Element | null => {
  if (!target || !('nodeType' in target)) return null;
  const node = target as Node;

  if (isDOMElement(node)) return node;
  if (node.parentElement) return node.parentElement;

  const parent = node.parentNode;

  return parent && parent.nodeType === 11 && 'host' in parent
    ? (parent as ShadowRoot).host
    : null;
};

export const isEditableEventHandled = <
  TEvent extends { isDefaultPrevented: () => boolean },
>({
  event,
  handler,
}: {
  event: TEvent;
  handler?: (event: TEvent) => boolean | void;
}): boolean => {
  if (!handler) {
    return false;
  }

  const shouldTreatEventAsHandled = handler(event);

  if (shouldTreatEventAsHandled != null) {
    return shouldTreatEventAsHandled;
  }

  return event.isDefaultPrevented();
};

export const isForeignEditableTarget = (
  target: EventTarget | null,
  root: Element | null | undefined
) => {
  const element = nodeToElement(target);
  const foreignEditable = element
    ? closestShadowAware(element, FOREIGN_CONTENTEDITABLE_SELECTOR)
    : null;

  return (
    foreignEditable !== null &&
    foreignEditable !== root &&
    (!root || containsShadowAware(root, foreignEditable))
  );
};

export const findNestedEditable = (
  editorElement: Element,
  target: EventTarget | null
): NestedEditable | null => {
  const element = nodeToElement(target);
  const nested = element
    ? closestShadowAware(element, '[data-editor="true"]')
    : null;

  if (
    !isDOMHTMLElement(nested) ||
    nested === editorElement ||
    !containsShadowAware(editorElement, nested)
  ) {
    return null;
  }

  const runtime = findDOMRootRuntime(nested);
  const own = findDOMRootRuntime(editorElement);

  if (
    runtime?.rootRef.current !== nested ||
    !own ||
    getEditorRuntimeOwner(runtime.editor) !== getEditorRuntimeOwner(own.editor)
  ) {
    return { element: nested, kind: 'foreign' };
  }

  const view = runtime.editor as ReactRuntimeEditor;

  return {
    element: nested,
    kind: 'view',
    root: toInternalRoot(view.read((state) => state.view.root())),
    view,
  };
};

export const findSelectionNestedEditable = (editorElement: HTMLElement) => {
  const tree = editorElement.getRootNode() as Document | ShadowRoot;
  const selection = getSelection(tree);
  const points =
    tree.nodeType === tree.DOCUMENT_FRAGMENT_NODE
      ? readEditableDOMSelectionPoints(editorElement, selection)
      : null;
  const anchorNode = points
    ? points.anchor[0]
    : (selection?.anchorNode ?? null);
  const focusNode = points ? points.focus[0] : (selection?.focusNode ?? null);
  const anchor = findNestedEditable(editorElement, anchorNode);

  return anchor &&
    anchor.element === findNestedEditable(editorElement, focusNode)?.element
    ? anchor
    : null;
};

export type EditableTarget =
  | Readonly<{ kind: 'outside' }>
  | Readonly<{
      host: HTMLElement;
      kind: 'external-text';
      owner: ExternalHostOwner;
    }>
  | Readonly<{ kind: 'nested-editor'; nested: NestedEditable }>
  | Readonly<{ element: Element; kind: 'control' }>
  | Readonly<{ element: Element; kind: 'chrome-ignore' }>
  | Readonly<{ element: Element; kind: 'chrome'; selectable?: boolean }>
  | Readonly<{ element: Element; kind: 'editor'; selectable?: boolean }>;

export type ClassifyEditableTargetOptions = Readonly<{
  surface?: 'chrome' | 'editable';
}>;

const findNonNodeFocusChromeControl = (
  root: Element,
  element: Element,
  withinElement: (owner: Element | null | undefined) => owner is Element,
  { requireChromeAncestor = false } = {}
): Element | null => {
  const control = findInteractiveMatch(
    element,
    CHROME_INTERACTIVE_CONTROL_SELECTOR,
    withinElement
  );

  if (!control) return null;

  if (requireChromeAncestor) {
    const controlChrome = closestShadowAware(
      control,
      '[contenteditable="false" i]'
    );

    if (!withinElement(controlChrome)) return null;
  }

  if (isNodeSelectionFocusTarget(root, control)) {
    return null;
  }

  return control;
};

/** Registration, not a spoofable DOM attribute, grants foreign input ownership. */
export const classifyEditableTarget = (
  root: Element | null,
  target: EventTarget | null,
  options?: ClassifyEditableTargetOptions
): EditableTarget => {
  if (!root || !target || !('nodeType' in target)) {
    return { kind: 'outside' };
  }

  const surface = options?.surface ?? 'editable';
  const external = getExternalTextHostOwner(target);

  if (
    external &&
    (surface === 'chrome'
      ? containsShadowAware(root, external.host)
      : external.owner.root() === root)
  ) {
    return {
      host: external.host,
      kind: 'external-text',
      owner: external.owner,
    };
  }

  const node = target as Node;

  if (!containsShadowAware(root, node)) {
    return { kind: 'outside' };
  }

  const nested = findNestedEditable(root, node);

  if (nested) {
    return { kind: 'nested-editor', nested };
  }

  const element = nodeToElement(node);

  if (!element) {
    return { kind: 'outside' };
  }

  const withinElement = (owner: Element | null | undefined): owner is Element =>
    isDOMElement(owner) && owner !== root && containsShadowAware(root, owner);

  const within = (owner: Element | null | undefined): owner is HTMLElement =>
    isDOMHTMLElement(owner) &&
    owner !== root &&
    containsShadowAware(root, owner);

  const nativeControl = findInteractiveMatch(
    element,
    NATIVE_INTERACTIVE_CONTROL_SELECTOR,
    withinElement
  );
  if (nativeControl) {
    return { element: nativeControl, kind: 'control' };
  }

  const isNonEditableSurface =
    surface === 'chrome' ||
    root.getAttribute('contenteditable')?.toLowerCase() === 'false';

  const foreignEditable = closestShadowAware(
    element,
    FOREIGN_CONTENTEDITABLE_SELECTOR
  );
  if (withinElement(foreignEditable)) {
    const enclosingChrome = closestShadowAware(
      foreignEditable,
      '[contenteditable="false" i]'
    );
    if (isNonEditableSurface || within(enclosingChrome)) {
      return { element: foreignEditable, kind: 'control' };
    }

    return { element: foreignEditable, kind: 'editor', selectable: false };
  }

  const chromeIgnore = closestShadowAware(
    element,
    '[data-editor-root-chrome-ignore="true"]'
  );
  if (within(chromeIgnore)) {
    const isDecorationHost =
      chromeIgnore.hasAttribute('data-editor-decoration-widget') ||
      chromeIgnore.hasAttribute('data-editor-decoration-replace');

    if (isDecorationHost) {
      const chromeControl = findNonNodeFocusChromeControl(
        root,
        element,
        withinElement
      );

      if (chromeControl) {
        return { element: chromeControl, kind: 'control' };
      }
      // Passive clicks on non-interactive inline replace chips route through
      // normal chrome snapping so caret moves to the nearest chip edge.
      if (
        chromeIgnore.hasAttribute('data-editor-decoration-replace') &&
        !chromeIgnore.hasAttribute('data-editor-decoration-block')
      ) {
        return { element: chromeIgnore, kind: 'chrome' };
      }
    }

    return { element: chromeIgnore, kind: 'chrome-ignore' };
  }

  if (surface === 'editable') {
    const contentRootSlot = closestShadowAware(
      element,
      '[data-editor-content-root-slot]'
    );
    if (withinElement(contentRootSlot)) {
      return { element: contentRootSlot, kind: 'chrome-ignore' };
    }
  }

  if (isNonEditableSurface) {
    const chromeControl = findNonNodeFocusChromeControl(
      root,
      element,
      withinElement
    );
    if (chromeControl) {
      return { element: chromeControl, kind: 'control' };
    }

    const chromeLink = findInteractiveMatch(
      element,
      CHROME_LINK_SELECTOR,
      withinElement
    );
    if (chromeLink) {
      return { element: chromeLink, kind: 'chrome', selectable: false };
    }
  }

  const chrome = closestShadowAware(element, '[contenteditable="false" i]');
  if (within(chrome)) {
    const chromeControl = findNonNodeFocusChromeControl(
      root,
      element,
      withinElement,
      { requireChromeAncestor: true }
    );
    if (chromeControl) {
      return { element: chromeControl, kind: 'control' };
    }

    const chromeLink = findInteractiveMatch(
      element,
      CHROME_LINK_SELECTOR,
      withinElement
    );
    if (chromeLink) {
      const linkChrome = closestShadowAware(
        chromeLink,
        '[contenteditable="false" i]'
      );
      if (withinElement(linkChrome)) {
        return { element: chromeLink, kind: 'chrome', selectable: false };
      }
    }

    return { element: chrome, kind: 'chrome' };
  }

  return { element, kind: 'editor' };
};

export const resolveEditableEventTarget = (
  event: Readonly<{
    composedPath?: () => EventTarget[];
    currentTarget?: EventTarget | null;
    nativeEvent?: Event;
    target: EventTarget | null;
  }>,
  explicitRoot?: Element | null
): { root: Element | null; target: EventTarget | null } => {
  const root =
    explicitRoot ??
    (isDOMElement(event.currentTarget) ? event.currentTarget : null);
  const nativeEvent =
    event.nativeEvent ??
    (typeof event.composedPath === 'function' ? (event as Event) : undefined);
  const nativeTarget =
    root && nativeEvent
      ? getEventTargetInRoot(root, nativeEvent)
      : event.target;
  const target =
    root &&
    event.target === root &&
    nativeEvent &&
    (!nativeTarget ||
      !('nodeType' in nativeTarget) ||
      !containsShadowAware(root, nativeTarget as Node))
      ? root
      : nativeTarget;

  return { root, target };
};

const matchesStrictRuntimeEditor = (
  runtimeEditor: unknown,
  editor: ReactRuntimeEditor
) => {
  if (runtimeEditor === editor) return true;
  if (!runtimeEditor) return false;
  const candidate = runtimeEditor as ReactRuntimeEditor;
  return editor.api !== undefined && candidate.api === editor.api;
};

const findEditorRootForTarget = (
  editor: ReactRuntimeEditor,
  target: EventTarget | null
): HTMLElement | null => {
  let cursor = nodeToElement(target);
  let ownerMatch: HTMLElement | null = null;
  const owner = getEditorRuntimeOwner(editor);

  while (cursor) {
    const runtime = findDOMRootRuntime(cursor);
    const root = runtime?.rootRef.current ?? null;

    if (!root) {
      break;
    }

    if (matchesStrictRuntimeEditor(runtime?.editor, editor)) {
      return root;
    }

    if (
      !ownerMatch &&
      editor === owner &&
      runtime?.editor &&
      getEditorRuntimeOwner(runtime.editor as ReactRuntimeEditor) === owner
    ) {
      ownerMatch = root;
    }

    const parent = root.parentElement;
    if (parent) {
      cursor = parent;
    } else {
      const rootNode = root.getRootNode();
      cursor =
        rootNode.nodeType === 11 && 'host' in rootNode
          ? (rootNode.host as Element)
          : null;
    }
  }

  return ownerMatch;
};

export const classifyEditorEditableTarget = (
  editor: ReactRuntimeEditor,
  target: EventTarget | null,
  root?: Element | null
): EditableTarget => {
  const resolvedRoot = root ?? findEditorRootForTarget(editor, target);

  return resolvedRoot
    ? classifyEditableTarget(resolvedRoot, target)
    : { kind: 'outside' };
};

export const isInteractiveEditableTarget = (
  editor: ReactRuntimeEditor,
  target: EventTarget | null,
  root?: Element | null
) => {
  const { kind } = classifyEditorEditableTarget(editor, target, root);

  return (
    kind === 'external-text' ||
    kind === 'nested-editor' ||
    kind === 'control' ||
    kind === 'chrome-ignore'
  );
};

export const isOwnEditableTarget = (
  root: Element | null,
  target: EventTarget | null
) => {
  const { kind } = classifyEditableTarget(root, target);

  return (
    kind !== 'outside' && kind !== 'nested-editor' && kind !== 'external-text'
  );
};

const ENCLOSING_EDITABLE_RUNTIMES = new WeakMap<
  EditableDOMRuntime,
  EditableDOMRuntime | null
>();

export const registerEnclosingEditableRuntime = (
  runtime: EditableDOMRuntime,
  enclosingRuntime: EditableDOMRuntime | null
) => {
  const parent =
    enclosingRuntime &&
    enclosingRuntime !== runtime &&
    getEditorRuntimeOwner(enclosingRuntime.editor) ===
      getEditorRuntimeOwner(runtime.editor) &&
    getViewPresentation(enclosingRuntime.editor) ===
      getViewPresentation(runtime.editor)
      ? enclosingRuntime
      : null;

  ENCLOSING_EDITABLE_RUNTIMES.set(runtime, parent);

  return () => {
    if (ENCLOSING_EDITABLE_RUNTIMES.get(runtime) === parent) {
      ENCLOSING_EDITABLE_RUNTIMES.delete(runtime);
    }
  };
};

const collectCopyChain = (
  editor: Editor,
  editableElement?: HTMLElement | null
): Editor[] => {
  const views: Editor[] = [];
  const seen = new Set<object>();
  const push = (view: Editor) => {
    const runtime = getEditorRuntime(view);

    if (seen.has(runtime)) return;
    seen.add(runtime);
    views.push(view);
  };

  push(editor);

  let current = editableElement
    ? findMountedEditableDOMRuntime(editableElement)
    : null;

  while (current) {
    const parent = ENCLOSING_EDITABLE_RUNTIMES.get(current) ?? null;

    if (!parent || !parent.rootElement) break;
    push(parent.editor);
    current = parent;
  }

  return views;
};

export const isCopyChainContentCurrent = (
  editor: Editor,
  editableElement?: HTMLElement | null
): boolean => {
  if (!isLatestPresentedContentView(editor)) return false;

  const owner = getEditorRuntimeOwner(editor);
  const presentation = getViewPresentation(editor);
  const views = collectCopyChain(editor, editableElement);
  let previousUse = Number.POSITIVE_INFINITY;

  for (const view of views) {
    const usedAt = readRootViewContentUse(view);
    const root = toInternalRoot(view.read((state) => state.view.root()));

    if (
      usedAt <= 0 ||
      usedAt >= previousUse ||
      readRootContentTarget(owner, presentation, root)?.view !== view
    ) {
      return false;
    }
    previousUse = usedAt;
  }

  return true;
};

export const markCopyChainUsed = (
  editor: Editor,
  editableElement?: HTMLElement | null
) => {
  const views = collectCopyChain(editor, editableElement);

  // Mark outermost first so the innermost copy remains newest for
  // readLatestShownWritableView and the history gate.
  for (let index = views.length - 1; index >= 0; index -= 1) {
    const view = views[index];

    if (view) markRootViewUsed(view);
  }
};

export const isDOMHandler = (name: string, value: unknown) =>
  /^on[A-Z]/.test(name) && typeof value === 'function';

type ViewHandler = (
  event: Readonly<{
    currentTarget: EventTarget | null;
    target: EventTarget | null;
  }>,
  context?: EditableHandlerContext
) => unknown;

type ViewHandlers<T> = {
  [K in keyof T]: K extends `on${string}`
    ? NonNullable<T[K]> extends (event: infer E, context: infer C) => infer R
      ? (event: E, context?: C) => R
      : T[K]
    : T[K];
};

export const createViewHandlerBinder = (context: EditableHandlerContext) => {
  const bound = new WeakMap<ViewHandler, ViewHandler>();

  return <T extends object>(props: T): ViewHandlers<T> =>
    Object.fromEntries(
      Object.entries(props).map(([name, value]) => {
        if (!isDOMHandler(name, value)) return [name, value];
        const handler = value as ViewHandler;
        let viewHandler = bound.get(handler);

        if (!viewHandler) {
          viewHandler = (event, handlerContext) => {
            const { root, target } = resolveEditableEventTarget(event);

            return root &&
              classifyEditableTarget(root, target).kind === 'nested-editor'
              ? undefined
              : handler(event, handlerContext ?? context);
          };
          bound.set(handler, viewHandler);
        }
        return [name, viewHandler];
      })
    ) as ViewHandlers<T>;
};

type GuardedEvent = Readonly<{
  composedPath?: () => EventTarget[];
  currentTarget: HTMLElement;
  defaultPrevented: boolean;
  nativeEvent?: Event;
  relatedTarget?: EventTarget | null;
  target: EventTarget | null;
}>;

const routeExternalEvent = (
  event: GuardedEvent
): ExternalHostOwner | 'drop' | 'outer' => {
  const { target } = resolveEditableEventTarget(event);

  // React bubbles a portal's events through its React parents, so a
  // popover an element renders reaches here from outside the editor.
  if (isDOMNode(target) && !containsShadowAware(event.currentTarget, target)) {
    return 'drop';
  }
  const external = getExternalTextHostOwner(target);
  if (!external || !containsShadowAware(event.currentTarget, external.host)) {
    return 'outer';
  }
  return external.owner.root() === event.currentTarget
    ? external.owner
    : 'drop';
};

/** Keep every React event family outside the outer editing pipeline. */
export const guardExternalTextEvents = <T extends object>(
  handlers: T,
  activate: () => void,
  yielded?: Readonly<{
    editor: EditableHandlerContext['editor'];
    onKeyDown?: EditableKeyDownHandler;
  }>
): T =>
  Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => {
      if (!/^on[A-Z]/.test(name) || typeof handler !== 'function') {
        return [name, handler];
      }
      if (name === 'onKeyDown') {
        return [
          name,
          (event: ReactKeyboardEvent<HTMLDivElement>) => {
            const route = routeExternalEvent(event);
            if (route === 'outer') return handler(event);
            if (route !== 'drop') {
              route.keyDown(event, () => {
                if (!yielded) return;
                applyUserKeyDownHandler({
                  editor: yielded.editor,
                  event,
                  handler: yielded.onKeyDown,
                });
              });
            }
            return undefined;
          },
        ];
      }
      return [
        name,
        (event: GuardedEvent) => {
          const route = routeExternalEvent(event);
          if (route === 'outer') return handler(event);
          if (route === 'drop') return undefined;
          if (name === 'onFocusCapture') {
            activate();
            route.focus();
          } else if (name === 'onBlurCapture') {
            route.blur();
          } else if (name === 'onMouseDownCapture' && !event.defaultPrevented) {
            activate();
          }
          return undefined;
        },
      ];
    })
  ) as T;
