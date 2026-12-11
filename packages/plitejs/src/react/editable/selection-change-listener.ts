import { getSelection } from '../../dom';
import {
  findDOMRootRuntime,
  isSelectionOwnedByEditable,
  readEditableDOMSelectionPoints,
  shouldSuppressSelectionProbeEvent,
} from '../../dom/internal';
import { isDOMHTMLElement } from '../../dom/utils/dom';
import { reconcileDOMSelectionRecordOnSelectionChange } from '../../dom/utils/selection-writes';
import type { EditableInputController } from './input-controller';
import { markPendingDOMSelectionImport } from './input-state';
import type { AnyEditor } from './runtime-editor-api';

type SelectionChangeRegistration = {
  notify: () => void;
  root: HTMLElement;
};

const DOCUMENT_TO_SELECTION_TRANSPORT = new WeakMap<
  Document,
  ReturnType<typeof createSelectionTransport>
>();

const createSelectionTransport = (document: Document) => {
  const registrations = new Map<HTMLElement, SelectionChangeRegistration>();
  const shadows = new Map<Element, { count: number; root: ShadowRoot }>();
  let previousOwners = new Set<HTMLElement>();
  let singleRegistration: SelectionChangeRegistration | undefined;
  let handoffRoots: Set<HTMLElement> | null = null;

  const teardownIfEmpty = () => {
    if (registrations.size === 0 && handoffRoots === null) {
      document.removeEventListener(
        'selectionchange',
        handleNativeSelectionChange
      );
      DOCUMENT_TO_SELECTION_TRANSPORT.delete(document);
    }
  };

  const notifyWithHandoff = (run: () => void) => {
    const prev = handoffRoots;

    handoffRoots = new Set();
    try {
      run();
    } finally {
      handoffRoots = prev;
      teardownIfEmpty();
    }
  };

  const handleNativeSelectionChange = ({ target }: Event) => {
    // Chrome can emit selectionchange for newly appended form fields.
    if (
      isDOMHTMLElement(target) &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
    ) {
      return;
    }

    reconcileDOMSelectionRecordOnSelectionChange(
      document,
      getSelection(document)
    );

    if (singleRegistration) {
      const reg = singleRegistration;

      previousOwners.add(reg.root);
      notifyWithHandoff(() => reg.notify());
      return;
    }

    const nextOwners = new Set<HTMLElement>();
    const visitedTrees = new Set<Document | ShadowRoot>();
    const resolveNode = (node: Node | null) => {
      if (!node) return;

      const shadow = shadows.get(node as Element)?.root;

      if (shadow) {
        resolveTree(shadow);
        return;
      }

      const root = findDOMRootRuntime(node)?.rootRef.current;

      if (root && registrations.has(root)) nextOwners.add(root);
    };
    const resolveTree = (tree: Document | ShadowRoot) => {
      if (visitedTrees.has(tree)) return;

      visitedTrees.add(tree);
      const selection = getSelection(tree);

      resolveNode(selection?.anchorNode ?? null);
      if (selection?.focusNode !== selection?.anchorNode) {
        resolveNode(selection?.focusNode ?? null);
      }
      resolveNode(tree.activeElement);
    };

    resolveTree(document);
    if (shadows.size > 0) {
      shadows.forEach(({ root: shadow }) => {
        resolveTree(shadow);
      });
      registrations.forEach((registration) => {
        if (nextOwners.has(registration.root)) return;

        const rootNode = registration.root.getRootNode();

        if (rootNode.nodeType !== 11) return;

        const selection = getSelection(rootNode as ShadowRoot);
        const points = readEditableDOMSelectionPoints(
          registration.root,
          selection
        );

        if (points) {
          resolveNode(points.anchor[0]);
          if (points.focus[0] !== points.anchor[0]) {
            resolveNode(points.focus[0]);
          }
        }
      });
    }
    const owners = previousOwners;

    previousOwners = nextOwners;
    nextOwners.forEach((root) => owners.add(root));
    notifyWithHandoff(() => {
      owners.forEach((root) => registrations.get(root)?.notify());
    });
  };

  // React onSelect omits native selection changes without keyboard or clicks.
  document.addEventListener('selectionchange', handleNativeSelectionChange);

  return {
    register(registration: SelectionChangeRegistration) {
      registrations.set(registration.root, registration);
      if (handoffRoots?.delete(registration.root)) {
        previousOwners.add(registration.root);
      }
      singleRegistration = registrations.size === 1 ? registration : undefined;
      const containingShadows: ShadowRoot[] = [];
      let tree = registration.root.getRootNode();

      // Retargeted events expose the host even for closed, nested shadow trees.
      while ('host' in tree) {
        const shadow = tree as ShadowRoot;
        const entry = shadows.get(shadow.host) ?? { count: 0, root: shadow };

        entry.count += 1;
        shadows.set(shadow.host, entry);
        containingShadows.push(shadow);
        tree = shadow.host.getRootNode();
      }

      let attached = true;

      return () => {
        if (!attached) return;

        attached = false;
        if (registrations.get(registration.root) === registration) {
          registrations.delete(registration.root);
          if (previousOwners.delete(registration.root) && handoffRoots) {
            handoffRoots.add(registration.root);
          }
        }
        singleRegistration =
          registrations.size === 1
            ? registrations.values().next().value
            : undefined;
        containingShadows.forEach((shadow) => {
          const entry = shadows.get(shadow.host);

          if (entry) {
            entry.count -= 1;
            if (entry.count === 0) shadows.delete(shadow.host);
          }
        });

        teardownIfEmpty();
      };
    },
  };
};

export const registerSelectionChangeWake = (
  root: HTMLElement,
  onWake: (event: Event) => void
): (() => void) => {
  const document = root.ownerDocument;
  let transport = DOCUMENT_TO_SELECTION_TRANSPORT.get(document);

  if (!transport) {
    transport = createSelectionTransport(document);
    DOCUMENT_TO_SELECTION_TRANSPORT.set(document, transport);
  }

  return transport.register({
    notify: () => {
      if (!root.isConnected) return;

      const domSelection = getSelection(
        root.getRootNode() as Document | ShadowRoot
      );

      if (shouldSuppressSelectionProbeEvent(root, domSelection)) return;
      if (isSelectionOwnedByEditable(root, domSelection)) {
        onWake({ type: 'selectionchange' } as Event);
      }
    },
    root,
  });
};

export const attachEditableSelectionChangeListener = ({
  editor,
  root,
  scheduleOnDOMSelectionChange,
  state,
}: {
  editor: AnyEditor;
  root: HTMLElement;
  scheduleOnDOMSelectionChange: () => void;
  state: Pick<
    EditableInputController['state'],
    'pendingDOMSelectionImport' | 'selectionChangeSeq'
  > &
    Partial<
      Pick<
        EditableInputController['state'],
        | 'activeIntent'
        | 'hiddenAnchorPress'
        | 'isDraggingInternally'
        | 'isNativeSelectionDragActive'
        | 'lastUserGesture'
        | 'nativeMoveHold'
        | 'selectionAuthority'
      >
    >;
}) => {
  const document = root.ownerDocument;
  let transport = DOCUMENT_TO_SELECTION_TRANSPORT.get(document);

  if (!transport) {
    transport = createSelectionTransport(document);
    DOCUMENT_TO_SELECTION_TRANSPORT.set(document, transport);
  }

  return transport.register({
    root,
    notify: () => {
      if (
        !root.isConnected ||
        (state.activeIntent === 'history' &&
          state.selectionAuthority?.kind === 'model' &&
          state.selectionAuthority.origin === 'repair-induced' &&
          state.selectionAuthority.selectionSource === 'model-owned')
      ) {
        return;
      }

      const domSelection = getSelection(
        root.getRootNode() as Document | ShadowRoot
      );

      if (shouldSuppressSelectionProbeEvent(root, domSelection)) {
        return;
      }

      if (isSelectionOwnedByEditable(root, domSelection)) {
        markPendingDOMSelectionImport(state, editor);
      } else {
        state.pendingDOMSelectionImport = null;
      }
      scheduleOnDOMSelectionChange();
    },
  });
};
