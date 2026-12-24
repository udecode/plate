import {
  type NodeKey,
  type Editor as CoreEditor,
  type Path,
  type StateStore,
  isElementNode,
  createPortToken,
  definePlugin as defineCorePlugin,
  isTextNode,
  pathCompare,
  pathEquals,
  getEditableElement,
  nodeGet,
  nodeKey,
  nodesGet,
  resolveDOMNode,
} from '../../../core';
import { EDITOR_INTERNALS, getRawSession } from '../../../core/commit-pipeline';
import { editOnly as isEditOnly } from '../../../core/edit-only';
import { viewRangeDecorations } from '../../../react/plate-view-shared';
import { compareAnchorPoints } from '../../anchors/react/tracking';
import {
  type NavigationAppliedSnapshot,
  restoreViewAttributes,
  type NavigationFlashTargetOptions,
  NAV_RESERVED_ATTRS,
  applyViewAttributes,
} from '../../react/attributes';
import { NAV_CLEANUP_BY_ROOT, NAV_MOUNTS } from '../../react/dom-state';
import { wrapReactHandle } from '../../react/plugin';

type NavigationRootFeedback = {
  clearRange?: () => void;
  applied: NavigationAppliedSnapshot[];
  owner: CoreEditor | null;
  pulse: number;
  targetKey: NodeKey | string | null;
  timeout: ReturnType<typeof setTimeout> | null;
  unsubscribeCommit: (() => void) | null;
};

function navigationMount(editor: CoreEditor) {
  if (!EDITOR_INTERNALS.get(editor)?.isView) return undefined;
  const el = getEditableElement(editor);
  return el && NAV_MOUNTS.get(el);
}

function renderRangeFlashLeaf(
  doc: Document,
  text: string,
  spans: ReadonlyArray<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly focusOffset: number;
  }>
): DocumentFragment {
  const frag = doc.createDocumentFragment();
  if (!text) return frag;
  const cuts = new Set([0, text.length]);
  for (const s of spans) {
    const a = Math.max(0, Math.min(text.length, s.anchorOffset, s.focusOffset));
    const b = Math.min(text.length, Math.max(s.anchorOffset, s.focusOffset));
    if (b > a) {
      cuts.add(a);
      cuts.add(b);
    }
  }
  const pts = [...cuts].sort((a, b) => a - b);
  for (let i = 0; i < pts.length - 1; i += 1) {
    const start = pts[i];
    const end = pts[i + 1];
    const active = spans.filter(
      (s) =>
        Math.min(s.anchorOffset, s.focusOffset) <= start &&
        Math.max(s.anchorOffset, s.focusOffset) >= end
    );
    const slice = text.slice(start, end);
    if (!active.length) {
      frag.append(doc.createTextNode(slice));
      continue;
    }
    const span = doc.createElement('span');
    span.setAttribute('data-editor-decoration', 'true');
    for (const s of active) {
      for (const [k, v] of Object.entries(s.attrs ?? {})) {
        if (v !== undefined) span.setAttribute(k, v);
      }
    }
    span.append(doc.createTextNode(slice));
    frag.append(span);
  }
  return frag;
}

const NAV_FEEDBACK_BY_ROOT =
  /*#__PURE__*/
  new WeakMap<HTMLElement, NavigationRootFeedback>();

const NAV_FEEDBACK_STATE_STORES =
  /*#__PURE__*/
  new WeakMap<object, StateStore<{ duration: number }>>();

function escapeNavAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function restoreNavigationFeedback(state: NavigationRootFeedback): void {
  if (state.timeout !== null) {
    clearTimeout(state.timeout);
    state.timeout = null;
  }
  if (state.unsubscribeCommit !== null) {
    const unsub = state.unsubscribeCommit;
    state.unsubscribeCommit = null;
    unsub();
  }
  state.clearRange?.();
  state.clearRange = undefined;
  const snapshots = state.applied;
  state.applied = [];
  state.targetKey = null;
  restoreViewAttributes(snapshots);
}

const NAV_SEMANTIC_SELECTOR =
  ':is(h1,h2,h3,h4,h5,h6,.editor-footnoteDefinition,.editor-footnoteReference,sup,blockquote,pre,li,p,figure,table,details)';

function unwrapNavigationTargetElement(el: HTMLElement): HTMLElement {
  if (el.classList.contains('editor-footnoteDefinition')) {
    return el;
  }
  const isWidgetHost =
    el.hasAttribute('data-editor-widget') || el.hasAttribute('data-widget-key');
  const portal = isWidgetHost
    ? (Array.from(el.children).find(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          child.getAttribute('data-widget-portal') === 'true'
      ) ??
      el.querySelector<HTMLElement>(':scope > [data-widget-portal="true"]'))
    : el.getAttribute('data-widget-portal') === 'true'
      ? el
      : null;
  if (!portal) {
    const nestedFootnote = el.querySelector<HTMLElement>(
      '.editor-footnoteDefinition'
    );
    return nestedFootnote && nestedFootnote.isConnected ? nestedFootnote : el;
  }

  const footnoteDef = portal.querySelector<HTMLElement>(
    '.editor-footnoteDefinition'
  );
  if (footnoteDef && footnoteDef.isConnected) return footnoteDef;

  const widgetKey = el.getAttribute('data-widget-key');
  if (widgetKey) {
    const escaped = escapeNavAttrValue(widgetKey);
    const keyed = portal.querySelector<HTMLElement>(
      `[data-node-key="${escaped}"],[data-editor-node-key="${escaped}"]`
    );
    if (keyed && keyed.isConnected) return keyed;
  }

  const semantic = portal.querySelector<HTMLElement>(NAV_SEMANTIC_SELECTOR);
  if (semantic && semantic.isConnected) return semantic;

  const firstChild = portal.firstElementChild;
  if (firstChild instanceof HTMLElement && firstChild.isConnected) {
    return firstChild;
  }
  return el;
}

function resolveNavigationDomElement(
  editor: CoreEditor,
  root: HTMLElement,
  key: NodeKey | string | null | undefined,
  node: unknown,
  path: Path | null | undefined
): HTMLElement | null {
  const normalizeResolved = (el: HTMLElement): HTMLElement => {
    const unwrapped = unwrapNavigationTargetElement(el);
    if (
      isElementNode(node) &&
      node.type === 'footnoteDefinition' &&
      !unwrapped.classList.contains('editor-footnoteDefinition')
    ) {
      const closest = unwrapped.closest<HTMLElement>(
        '.editor-footnoteDefinition'
      );
      if (closest && closest.isConnected) return closest;
    }
    return unwrapped;
  };
  const candidates = [
    key !== null && key !== undefined ? resolveDOMNode(editor, key) : null,
    node ? resolveDOMNode(editor, node) : null,
    path ? resolveDOMNode(editor, path) : null,
  ];
  for (const candidate of candidates) {
    if (
      typeof HTMLElement !== 'undefined' &&
      candidate instanceof HTMLElement &&
      candidate.isConnected
    ) {
      return normalizeResolved(candidate);
    }
    if (
      typeof Node !== 'undefined' &&
      candidate instanceof Node &&
      candidate.parentElement?.isConnected
    ) {
      return normalizeResolved(candidate.parentElement);
    }
  }
  if (key !== null && key !== undefined) {
    const escaped = escapeNavAttrValue(String(key));
    const found = root.querySelector<HTMLElement>(
      `[data-editor-node-key="${escaped}"],[data-node-key="${escaped}"],[data-widget-key="${escaped}"]`
    );
    if (found) return normalizeResolved(found);
  }
  const footnoteRef =
    isElementNode(node) && node.type === 'footnoteDefinition'
      ? (node as Readonly<{ ref?: unknown }>).ref
      : undefined;
  if (typeof footnoteRef === 'string') {
    const escapedRef = escapeNavAttrValue(footnoteRef);
    const byRef = root.querySelector<HTMLElement>(
      `.editor-footnoteDefinition[data-footnote-ref="${escapedRef}"]`
    );
    if (byRef && byRef.isConnected) return byRef;
  }
  return null;
}

const NAV_FEEDBACK_CAP_ID =
  /*#__PURE__*/
  Symbol('platejs.navigation_feedback');

const NAV_FEEDBACK_PORT =
  /*#__PURE__*/
  createPortToken<{
    readonly trackRoot: (root: HTMLElement) => void;
    readonly untrackRoot: (root: HTMLElement) => void;
  }>('navigation_feedback');

const resolveNavFeedbackDuration = (editor: CoreEditor): number => {
  const fromStore = NAV_FEEDBACK_STATE_STORES.get(getRawSession(editor))?.get(
    'duration'
  );
  if (typeof fromStore === 'number') return fromStore;
  const entry = editor.kit.pluginsByKey.get('navigation_feedback');
  const configured = (
    entry?.options?.initialState as { readonly duration?: unknown } | undefined
  )?.duration;
  return typeof configured === 'number' ? configured : 1600;
};

/** Clears any active navigation target highlight flash on `editor`. */
export function navigationFeedbackClear(editor: CoreEditor): boolean {
  if (typeof document === 'undefined') return false;
  const root = navigationMount(editor)?.handle.dom;
  const active = root && NAV_FEEDBACK_BY_ROOT.get(root);
  if (!active || (!active.clearRange && !active.applied.length)) {
    return false;
  }
  restoreNavigationFeedback(active);
  return true;
}

/** Temporarily highlights a navigated element or text range on `editor`. */
export function navigationFeedbackFlashTarget(
  editor: CoreEditor,
  target: NavigationFlashTargetOptions
): boolean {
  const mount = navigationMount(editor);
  if (!mount || !target || !mount.handle.dom.isConnected) return false;
  const { handle, editor: owner } = mount;
  const root = handle.dom;
  const viewRoot = editor.state.root ?? 'main';
  const onlyEditable = isEditOnly(
    editor.kit.pluginsByKey.get('navigation_feedback'),
    'decorate'
  );
  if (onlyEditable && editor.state.readOnly) return false;
  const duration = target.duration ?? resolveNavFeedbackDuration(editor);
  if (!Number.isFinite(duration) || duration < 0) {
    throw new RangeError(
      'Flash duration must be a finite non-negative number.'
    );
  }

  const elements: HTMLElement[] = [];
  const kind = target.range ? 'range' : 'element';
  let trackKey: NodeKey | string | null = null;
  if (target.range) {
    const { anchor, focus } = target.range;
    if (
      target.key !== undefined ||
      target.path !== undefined ||
      !anchor ||
      !focus ||
      !compareAnchorPoints(anchor, focus) ||
      [anchor, focus].some((point) => {
        if (
          (point.root ?? 'main') !== viewRoot ||
          !Number.isInteger(point.offset) ||
          point.offset < 0
        ) {
          return true;
        }
        const leaf = nodeGet(editor, point.path);
        return !isTextNode(leaf) || point.offset > leaf.text.length;
      }) ||
      Object.keys(target.attributes ?? {}).some(
        (name) =>
          NAV_RESERVED_ATTRS.has(name) ||
          !(
            name === 'style' ||
            name === 'className' ||
            /^(aria|data)-[\w-]+$/.test(name)
          )
      )
    ) {
      return false;
    }
  } else if (target.key !== undefined || target.path !== undefined) {
    let resolvedKey: NodeKey | string | null = target.key ?? null;
    let resolvedPath: Path | null = target.path ?? null;
    let resolvedNode: unknown = null;
    if (resolvedKey !== null) {
      const entry = nodesGet(editor, resolvedKey);
      if (entry) {
        resolvedNode = entry[0];
        resolvedPath = entry[1];
      }
    }
    if (resolvedNode === null && resolvedPath !== null) {
      resolvedNode = nodeGet(editor, resolvedPath);
      const pathKey = nodeKey(editor, resolvedPath);
      if (pathKey !== null && pathKey !== undefined) {
        resolvedKey = pathKey;
      }
    }
    if (
      !resolvedPath ||
      !isElementNode(resolvedNode) ||
      nodeKey(editor, resolvedPath) !== resolvedKey
    ) {
      return false;
    }
    const el = resolveNavigationDomElement(
      editor,
      root,
      resolvedKey,
      resolvedNode,
      resolvedPath
    );
    if (!el || !root.contains(el)) return false;
    elements.push(el);
    trackKey = resolvedKey;
  } else {
    return false;
  }

  if (!target.range && elements.length === 0) return false;

  let feedback = NAV_FEEDBACK_BY_ROOT.get(root);
  if (!feedback) {
    const created: NavigationRootFeedback = {
      applied: [],
      owner: editor,
      pulse: 0,
      targetKey: null,
      timeout: null,
      unsubscribeCommit: null,
    };
    feedback = created;
    NAV_FEEDBACK_BY_ROOT.set(root, created);
    NAV_CLEANUP_BY_ROOT.set(root, () => {
      restoreNavigationFeedback(created);
      if (NAV_FEEDBACK_BY_ROOT.get(root) === created) {
        NAV_FEEDBACK_BY_ROOT.delete(root);
        NAV_CLEANUP_BY_ROOT.delete(root);
      }
      editor.getPort(NAV_FEEDBACK_PORT)?.untrackRoot(root);
    });
  } else {
    feedback.owner = editor;
  }
  editor.getPort(NAV_FEEDBACK_PORT)?.trackRoot(root);

  restoreNavigationFeedback(feedback);
  feedback.pulse += 1;
  const { pulse } = feedback;
  feedback.targetKey = trackKey;
  feedback.applied = elements.map((el) =>
    applyViewAttributes(el, target.attributes, pulse, duration, kind)
  );

  if (target.range) {
    const rangeAnchor = editor.anchor(target.range, {
      association: 'inward',
      deletion: 'drop',
    });
    const marker = root.ownerDocument.createElement('span');
    applyViewAttributes(marker, target.attributes, pulse, duration, 'range');
    const attrs = Object.fromEntries(
      [...marker.attributes].map(({ name, value }) => [name, value])
    );
    viewRangeDecorations.set(
      owner,
      Object.assign(
        (leaf: import('../../../core').TextNode, path: Path) => {
          const range = rangeAnchor.resolve();
          if (!range) return [];
          const { anchor, focus } = range;
          const [start, end] =
            compareAnchorPoints(anchor, focus) < 0
              ? [anchor, focus]
              : [focus, anchor];
          if (
            pathCompare(path, start.path) < 0 ||
            pathCompare(path, end.path) > 0
          ) {
            return [];
          }
          const anchorOffset = pathEquals(path, start.path) ? start.offset : 0;
          const focusOffset = pathEquals(path, end.path)
            ? end.offset
            : leaf.text.length;
          return anchorOffset < focusOffset
            ? [{ anchorOffset, focusOffset, attrs }]
            : [];
        },
        { render: renderRangeFlashLeaf }
      )
    );
    handle.flush();
    const unsub = onlyEditable
      ? EDITOR_INTERNALS.get(editor)?.subscribeViewState?.(() => {
          if (editor.state.readOnly) {
            restoreNavigationFeedback(feedback);
          }
        })
      : undefined;
    feedback.clearRange = () => {
      unsub?.();
      rangeAnchor.release();
      viewRangeDecorations.set(owner, () => []);
      handle.flush();
      viewRangeDecorations.delete(owner);
    };
  }
  const activeFeedback = feedback;
  const canTrackByKey =
    trackKey !== null && Boolean(nodesGet(editor, trackKey));
  if (canTrackByKey && trackKey !== null) {
    activeFeedback.unsubscribeCommit = editor.subscribeCommit((commit) => {
      if (activeFeedback.targetKey === null) return;
      if (!commit.docChanged && !commit.sessionSwapped) return;
      if (!nodesGet(editor, activeFeedback.targetKey)) {
        restoreNavigationFeedback(activeFeedback);
      }
    });
  }

  activeFeedback.timeout = setTimeout(() => {
    if (
      NAV_FEEDBACK_BY_ROOT.get(root) === activeFeedback &&
      activeFeedback.pulse === pulse
    ) {
      restoreNavigationFeedback(activeFeedback);
    }
  }, duration);

  return true;
}

/** React plugin highlighting navigated targets with a temporary visual flash. */
export const NavigationFeedbackPlugin =
  /*#__PURE__*/
  wrapReactHandle(
    /*#__PURE__*/
    defineCorePlugin({
      activate: ({ editor, state }) => {
        NAV_FEEDBACK_STATE_STORES.set(
          getRawSession(editor as CoreEditor),
          state as StateStore<{ duration: number }>
        );
      },
      api: ({ editor, state }) => {
        NAV_FEEDBACK_STATE_STORES.set(getRawSession(editor), state);
        return {
          clear: (): boolean => navigationFeedbackClear(editor),
          flashTarget: (target: NavigationFlashTargetOptions): boolean =>
            navigationFeedbackFlashTarget(editor, target),
        };
      },
      capabilities: [
        {
          createSessionState: (host) => {
            const activeRoots = new Set<HTMLElement>();
            const pruneDisconnected = () => {
              for (const tracked of activeRoots) {
                if (!tracked.isConnected) {
                  const active = NAV_FEEDBACK_BY_ROOT.get(tracked);
                  if (active) {
                    restoreNavigationFeedback(active);
                    NAV_FEEDBACK_BY_ROOT.delete(tracked);
                    NAV_CLEANUP_BY_ROOT.delete(tracked);
                  }
                  activeRoots.delete(tracked);
                }
              }
            };
            host.registerPort(NAV_FEEDBACK_PORT, {
              trackRoot: (root) => {
                pruneDisconnected();
                activeRoots.add(root);
              },
              untrackRoot: (root) => {
                activeRoots.delete(root);
              },
            });
            return {
              onDestroy: () => {
                for (const root of activeRoots) {
                  const active = NAV_FEEDBACK_BY_ROOT.get(root);
                  if (
                    active &&
                    (!root.isConnected ||
                      active.owner === null ||
                      active.owner.getPort(NAV_FEEDBACK_PORT) ===
                        host.getPort(NAV_FEEDBACK_PORT))
                  ) {
                    restoreNavigationFeedback(active);
                    NAV_FEEDBACK_BY_ROOT.delete(root);
                    NAV_CLEANUP_BY_ROOT.delete(root);
                  }
                }
                activeRoots.clear();
              },
              state: {},
            };
          },
          hookMask: 0,
          id: NAV_FEEDBACK_CAP_ID,
          priority: 0,
        },
      ],
      initialState: { duration: 1600 },
      key: 'navigation_feedback',
      stateFields: () => ({ duration: 1600 }),
    })
  );
