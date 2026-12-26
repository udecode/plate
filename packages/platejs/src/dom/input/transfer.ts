import type * as C from '../../core';
import type { isCollapsedSelection } from '../input-helpers';
import type { ViewSelectionClaims } from '../roots/peers';
import type { Listener } from '../stages';
import type * as T from '../types';
import type * as CT from './clipboard-types';

/** The editor owns the selection and transaction even when a plugin owns the transfer. */
export interface TransferMount {
  readonly commitCollapsedSelection: (tx: C.Transaction, pt: C.Point) => void;
  readonly compLease: { readonly active: boolean };
  readonly deleteSelectionInTx: (
    tx: C.Transaction,
    sel: C.TextSelection,
    mode?: 'delete' | 'replace'
  ) => C.Point;
  edit: (sel: C.TextSelection, text: string, origin: string) => boolean;
  readonly editable: HTMLElement;
  readonly editor: C.Editor;
  readonly foreignSurfaces: T.ForeignSurfaceRegistry;
  readonly getActiveSelection: () => C.TextSelection | null;
  readonly getSelectionClaims: () => ViewSelectionClaims | null;
  readonly inEditable: (node: Node) => boolean;
  readonly isCollapsedSelection: typeof isCollapsedSelection;
  readonly isDestroyed: () => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isSchemaInline: (type: string) => boolean;
  readonly onSelectionChange: (rawEvent?: Event) => void;
  readonly options: T.MountOptions & {
    readonly dragSession?: {
      readonly handleDragStart: (event: DragEvent) => void;
      readonly resetDrag: () => void;
    };
  };
  range: (a: C.Point, b?: C.Point) => C.TextSelection;
  readonly readNode: (path: C.Path) => C.Descendant | null;
  readonly root: string | undefined;
  readonly runInputRules: (
    caretAfter: C.Point,
    trigger?: 'beforeInsert' | 'break' | 'insert' | 'paste',
    overrideText?: string
  ) => boolean;
  readonly setCachedDomSel: (
    aNode: Node | null,
    aOff: number,
    fNode: Node | null,
    fOff: number
  ) => void;
  readonly slotView: T.MountedBlockSlotView;
  readonly syncSelectionToDOM: (
    track?: T.DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: C.TextSelection | null
  ) => void;
  readonly takePlainPasteShortcut: () => boolean;
}

export interface Transfer {
  destroy(): void;
  isPointerPressed(): boolean;
  readonly listeners: readonly Listener[];
  onBeforePaste?(): void;
  onSessionSwapped(): void;
}

export type MountTransfer = (mount: TransferMount) => Transfer;
export interface PointerMount
  extends CT.InputClipboardContext, CT.InputClipboardController {
  readonly runTx: (
    fn: (tx: C.Transaction) => void,
    origin: string,
    merge?: boolean
  ) => C.Commit | null;
  readonly setLastInteractedEditable: (el: HTMLElement | null) => void;
}
