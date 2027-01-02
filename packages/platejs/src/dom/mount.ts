import { drawer } from '../core/draw';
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
  delegatedEventNames,
  type MountOptions,
  viewFacet,
} from '../core/mounted';
import { rangeOf } from '../core/read';
import { hostOf } from '../core/reader';
import { clearTransferReceipt } from '../core/transfer';
import { mount, type ViewHooks } from '../kernel/view';
import { elementAround, listen, stopAll } from '../kernel/view/parts';
import { decorationsOf, drivers } from './decorate';
import { editParagraphs } from './edit';
import { hasFocus, type Mounted, mountsOf } from './focus';
import { createForeignSurfaces } from './foreign';
import { combosOf, isImeKey, usesAppleDOMHotkeys } from './hotkeys';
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
  const { root, scope = { editor }, virtual } = initial;
  const doc = host.ownerDocument;
  const readOnly = () => !!options.readOnly || editor.readOnly;
  const foreign = createForeignSurfaces(host);
  const closest: Mounted['closest'] = (target) => view.closest(target);
  /** Shows the caret after an edit that the browser did not make, since it only scrolls to its own. */
  const follow = () =>
    queueMicrotask(() => {
      const range = all.has(self) && rangeOf(editor.selection);
      if (range && hasFocus(self)) void view.reveal(range.focus);
    });
  /** Whether a key is for this view, and not for a field or another editor inside of it. */
  const isOwn = (event: Event) =>
    !event.defaultPrevented &&
    !view.composing &&
    !isImeKey(event as KeyboardEvent) &&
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
  let isApple: boolean | undefined;
  const press = (event: KeyboardEvent) => {
    const { getFacet, keys } = editor.plugins;
    isApple ??= usesAppleDOMHotkeys(doc.defaultView ?? undefined);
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
  const role = host.getAttribute('role') ?? 'textbox';
  host.role = role;
  host.ariaMultiLine =
    host.getAttribute('aria-multiline') ?? (role === 'textbox' ? 'true' : null);
  const { dataset } = host;
  dataset.editor = 'true';
  dataset.editorRoot = root ?? 'main';
  if (virtual) dataset.editorVirtualized = 'true';
  else delete dataset.editorVirtualized;
  const dress = () => {
    const isReadOnly = readOnly();
    host.ariaPlaceholder = options.placeholder ?? null;
    // A feed or a list that can be edited has no such state.
    host.ariaReadOnly =
      role === 'textbox' || isReadOnly ? `${isReadOnly}` : null;
  };
  const decorations = decorationsOf({
    ...initial,
    editor,
    host,
    scope,
    root,
    readOnly,
    hint: () => options.placeholder,
  });
  const review = facet(editor, reviewFacet);
  let draw = drawer(editor);
  const hooks: ViewHooks = {
    spec: (node, key) => {
      const drawn = key && options.spec?.(node, key);
      return drawn
        ? {
            ...drawn,
            attrs: {
              'data-editor-node': 'element',
              ...drawn.attrs,
              // A component gets its element by React, which has no other way to name the node.
              'data-editor-node-key': key,
            },
          }
        : draw(node);
    },
    renew() {
      draw = drawer(editor);
    },
    readOnly,
    foreign,
    aim: () => facet(editor, aimFacet)?.(host),
    get multi() {
      return facet(editor, multiFacet);
    },
    transfer: transferOf(editor, readOnly),
    review: review && (() => review(editor)),
    viewport: virtual,
    get drawn() {
      return options.portal ? options.drawn : NONE;
    },
    portal: (slot) => options.portal?.(slot) ?? null,
    painter: decorations.painter,
    parts: decorations.parts,
    stale: decorations.stale,
    beforeInput(intent, tx) {
      if (intent.kind !== 'insert') follow();
      if (!facet(tx, inputFacet).some((run) => run(intent, tx))) {
        editParagraphs(intent, tx);
      }
    },
    intent(event, at, tx) {
      const { type, target } = event;
      if (facet(tx, multiFacet)?.take(event, at, tx)) return true;
      if (type !== 'pointerdown') return false;
      const el = elementAround(target as Node | null);
      if (
        el &&
        el.closest('[data-block-drag],[data-dnd-gutter-for],[data-editor]') !==
          host
      ) {
        return false;
      }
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
  const view = mount(sessionOf(editor), host, hooks, initial);
  decorations.start(view);
  const refresh = () => {
    dress();
    decorations.refresh(null);
    view.invalidate();
  };
  const all = hostOf(editor).mounted;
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
      if (!all.delete(self)) return;
      clearTransferReceipt(editor);
      stopAll([...plugged, ...owned, stop]);
      view.destroy();
      decorations.destroy();
      options.onDestroy?.();
    },
  };
  if (options.delegateEvents?.size) {
    delegatedEventNames.set(self, options.delegateEvents);
  }
  drivers.set(self, decorations);
  all.add(self);
  plug();
  const stop = editor.onConfigure(() => {
    stopAll(plugged);
    plug();
    decorations.reset();
    refresh();
  });
  return self;
}
