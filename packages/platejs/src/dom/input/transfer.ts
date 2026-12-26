import type {
  Commit,
  Descendant,
  Editor,
  Path,
  Point,
  TextSelection,
  Transaction,
} from '../../core';
import type { isCollapsedSelection } from '../input-helpers';
import type { ViewSelectionClaims } from '../roots/peers';
import type { Listener } from '../stages';
import type {
  DOMSyncTrack,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountOptions,
} from '../types';
import type {
  InputClipboardContext,
  InputClipboardController,
} from './clipboard-types';

/** The editor owns the selection and transaction even when a plugin owns the transfer. */
export interface TransferMount {
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly compLease: { readonly active: boolean };
  readonly deleteSelectionInTx: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  edit: (sel: TextSelection, text: string, origin: string) => boolean;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getSelectionClaims: () => ViewSelectionClaims | null;
  readonly inEditable: (node: Node) => boolean;
  readonly isCollapsedSelection: typeof isCollapsedSelection;
  readonly isDestroyed: () => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isSchemaInline: (type: string) => boolean;
  readonly onSelectionChange: (rawEvent?: Event) => void;
  readonly options: MountOptions & {
    readonly dragSession?: {
      readonly handleDragStart: (event: DragEvent) => void;
      readonly resetDrag: () => void;
    };
  };
  range: (a: Point, b?: Point) => TextSelection;
  readonly readNode: (path: Path) => Descendant | null;
  readonly root: string | undefined;
  readonly runInputRules: (
    caretAfter: Point,
    trigger?: 'beforeInsert' | 'break' | 'insert' | 'paste',
    overrideText?: string
  ) => boolean;
  readonly setCachedDomSel: (
    aNode: Node | null,
    aOff: number,
    fNode: Node | null,
    fOff: number
  ) => void;
  readonly slotView: MountedBlockSlotView;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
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
  extends InputClipboardContext, InputClipboardController {
  readonly runTx: (
    fn: (tx: Transaction) => void,
    origin: string,
    merge?: boolean
  ) => Commit | null;
  readonly setLastInteractedEditable: (el: HTMLElement | null) => void;
}
