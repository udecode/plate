import { drawNode } from '../core/draw';
import { type Editor, historyOf, sessionOf, startEditor } from '../core/editor';
import { facet } from '../core/facet';
import {
  aimFacet,
  inputFacet,
  keyFacet,
  multiFacet,
  pressFacet,
  reviewFacet,
} from '../core/facets';
import {
  type MountedHost,
  mountedRegistry,
  type MountOptions,
  setMountedDelegatedEvents,
  viewFacet,
} from '../core/mounted';
import { rangeOf } from '../core/read';
import { clearTransferReceipt } from '../core/transfer';
import type { NodeKey } from '../core/types';
import { mount, type ViewHooks } from '../kernel/view';
import { listen, stopAll } from '../kernel/view/parts';
import { decorationsOf, drivers } from './decorate';
import { getActiveElement, type Mounted, mountsOf } from './focus';
import { createForeignSurfaces } from './foreign';
import { combosOf, isComposingKeyEvent, usesAppleDOMHotkeys } from './hotkeys';
import { transferOf } from './transfer';

export type { Mounted, MountOptions };
export { mountsOf };

/** The keys of undo and redo in an editor without the history plugin, and what the menu of a browser sends. */
export const UNDO: Readonly<Record<string, 'undo' | 'redo'>> = {
  'mod+z': 'undo',
  'mod+shift+z': 'redo',
  'mod+y': 'redo',
  historyUndo: 'undo',
  historyRedo: 'redo',
};

const NONE: ReadonlySet<string> =
  /*#__PURE__*/
  new Set();

/** Shows an editor in an element and takes its input. */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  initial: MountOptions = {}
): Mounted {
  // React draws a view before the hook that made the editor can start it.
  startEditor(editor);
  let options = initial;
  const { root, rootKind, scope = { editor }, virtual } = initial;
  const doc = host.ownerDocument;
  const readOnly = () => !!options.readOnly || editor.readOnly;
  const foreign = createForeignSurfaces(doc);
  const overridden = new Set<NodeKey>();
  const closest: Mounted['closest'] = (target) => {
    let el = target as HTMLElement | null;
    for (; el && el !== host; el = el.parentElement) {
      const key = el.getAttribute?.('data-editor-node-key') as NodeKey;
      // Another editor in this one, or a component, can have elements with keys of its own.
      if (key && view.elementOf(key) === el) return [key, el];
      for (const candidate of overridden) {
        const node = view.elementOf(candidate);
        if (!node) overridden.delete(candidate);
        else if (node === el) return [candidate, el];
      }
    }
    return null;
  };
  /** Shows the caret after an edit that the browser did not make, since it only scrolls to its own. */
  const follow = () =>
    queueMicrotask(() => {
      const range = rangeOf(editor.selection);
      if (range && getActiveElement(doc) === host) {
        void view.reveal(range.focus);
      }
    });
  /** Whether a key is for this view, and not for a field or another editor inside of it. */
  const isOwn = (event: Event) =>
    !event.defaultPrevented &&
    !view.composing &&
    !isComposingKeyEvent(event as KeyboardEvent) &&
    (event.target as Element).closest(
      '[contenteditable],input,textarea,select'
    ) === host &&
    !foreign.owns(event.composedPath());
  const replay = (name: string) => {
    const step = UNDO[name];
    const history = !readOnly() && step && historyOf(editor);
    if (history) history.turn(step);
    return !!history;
  };
  const press = (event: KeyboardEvent) => {
    const { getFacet, keys } = editor.plugins;
    const isApple = usesAppleDOMHotkeys(doc.defaultView ?? undefined);
    const combos = combosOf(event, isApple);
    const context = { editor, scope, event, combos, readOnly: readOnly() };
    return (
      getFacet(keyFacet).some((take) => take(context)) ||
      // The history plugin has shortcuts of its own, which an app can change.
      (!keys.has('history') && combos.some(replay))
    );
  };
  // The view runs its hooks inside of one update. What opens updates itself has to run before, so these come first.
  const own = <E extends Event>(name: string, run: (event: E) => boolean) =>
    listen<E>(host, name, (event) => {
      if (!isOwn(event)) return;
      view.flush();
      if (!run(event)) return;
      // native-override: a plugin, a shortcut or undo made the edit that this event asks for
      event.preventDefault();
      follow();
    });
  const owned = [
    own('keydown', press),
    own<InputEvent>('beforeinput', ({ inputType }) => replay(inputType)),
  ];

  let plugged: ReadonlyArray<(() => void) | void> = [];
  const plug = () => {
    plugged = facet(editor, viewFacet).map((run) => run(self));
  };
  const unplug = () => stopAll(plugged);
  const initialRole = host.getAttribute('role');
  const initialMultiLine = host.getAttribute('aria-multiline');
  const dress = () => {
    const role = initialRole ?? 'textbox';
    Object.assign(host, {
      role,
      ...(role === 'textbox' || initialMultiLine !== null
        ? { ariaMultiLine: initialMultiLine ?? 'true' }
        : {}),
      ariaPlaceholder: options.placeholder ?? null,
      // A feed or a list that can be edited has no such state.
      ariaReadOnly: role === 'textbox' || readOnly() ? `${readOnly()}` : null,
    });
    host.setAttribute('data-editor', 'true');
    host.setAttribute('data-editor-root', root ?? 'main');
    if (virtual) host.setAttribute('data-editor-virtualized', 'true');
    else host.removeAttribute('data-editor-virtualized');
  };

  const decorations = decorationsOf({
    editor,
    host,
    scope,
    root,
    readOnly,
    renamed: overridden,
    hint: () => options.placeholder,
  });
  const review = facet(editor, reviewFacet);
  const hooks: ViewHooks = {
    spec: (node, key) => {
      const drawn = options.spec?.(node, key) ?? drawNode(editor, node);
      if (typeof key !== 'string' || !('type' in node)) return drawn;
      return {
        ...drawn,
        attrs: {
          'data-editor-node': 'element',
          ...drawn.attrs,
          'data-editor-node-key': key,
        },
      };
    },
    readOnly,
    foreign,
    aim: () => facet(editor, aimFacet)?.(host),
    get multi() {
      return facet(editor, multiFacet);
    },
    transfer: transferOf(editor, readOnly),
    ...(review && { review: () => review(editor) }),
    ...(virtual && { viewport: virtual }),
    get drawn() {
      return options.portal ? options.drawn : NONE;
    },
    portal: (slot) => options.portal?.(slot) ?? null,
    painter: decorations.painter,
    parts: decorations.parts,
    stale: decorations.stale,
    beforeInput(intent, tx) {
      if (intent.kind !== 'insert') follow();
      return facet(tx, inputFacet).some((run) => run(intent, tx));
    },
    intent(event, at, tx) {
      const { type, target } = event;
      if (facet(tx, multiFacet)?.take(event, at, tx)) return true;
      if (type !== 'pointerdown') return false;
      const [key] = closest(target) ?? [];
      if (!key || !facet(tx, pressFacet).some((take) => take(tx, key))) {
        return false;
      }
      // The press is taken, so the browser does not move the focus here.
      host.focus({ preventScroll: true });
      return true;
    },
  };
  dress();
  const view = mount(sessionOf(editor), host, hooks, {
    ...(root !== undefined && { root }),
    ...(rootKind && { rootKind }),
  });
  decorations.start(view);
  const refresh = () => {
    dress();
    decorations.refresh(null);
    view.invalidate();
  };
  const all = mountedRegistry.get(editor) ?? new Set<MountedHost>();
  mountedRegistry.set(editor, all);
  const self: Mounted = {
    editor,
    root,
    host,
    view,
    foreign,
    scope,
    closest,
    drawOver: decorations.drawOver,
    update(next) {
      options = next;
      refresh();
    },
    destroy() {
      clearTransferReceipt(editor);
      setMountedDelegatedEvents(self);
      all.delete(self);
      unplug();
      stopAll(owned);
      stop();
      view.destroy();
      decorations.destroy();
    },
  };
  setMountedDelegatedEvents(self, options.delegateEvents);
  drivers.set(self, decorations);
  all.add(self);
  plug();
  const stop = editor.onConfigure(() => {
    unplug();
    plug();
    refresh();
  });
  return self;
}
