import type {
  Commit,
  Descendant,
  Editor,
  Path,
  Point,
  TextSelection,
  Transaction,
} from '../../core';
import type {
  findEnclosingBlockEl,
  isInsideNestedEditorRoot,
  isCollapsedSelection,
} from '../input-helpers';
import type { ViewSelectionClaims } from '../selection-claims';
import type { readDOMSelectionRange } from '../selection-writes';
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
import type { fromDOMPoint } from './controller';

/** The editor owns the selection and transaction even when a plugin owns the transfer. */
export interface TransferMount {
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly doc: Document;
  readonly slotView: MountedBlockSlotView;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly root: string | undefined;
  readonly inEditable: (node: Node) => boolean;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getOnPasteResult: () => MountOptions['onPasteResult'];
  readonly getNodeSelectionFocus: () => unknown;
  readonly isDestroyed: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly runInputRules: (
    caretAfter: Point,
    trigger?: 'beforeInsert' | 'break' | 'insert' | 'paste',
    overrideText?: string
  ) => boolean;
  readonly deleteSelectionInTx: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly isSetRoot: () => boolean;
  readonly withRoot: (pt: Point) => Point;
  readonly readNode: (path: Path) => Descendant | null;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly isSchemaInline: (type: string) => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly findEnclosingBlockEl: typeof findEnclosingBlockEl;
  readonly fromDOMPoint: typeof fromDOMPoint;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly readDOMSelectionRange: typeof readDOMSelectionRange;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly isInsideNestedEditorRoot: typeof isInsideNestedEditorRoot;
  readonly isCollapsedSelection: typeof isCollapsedSelection;
  readonly options: {
    readonly dragSession?: {
      readonly handleDragStart: (event: DragEvent) => void;
      readonly resetDrag: () => void;
    };
    readonly scrollContainer?: HTMLElement | null;
  };
  readonly getBlock: (index: number) => Descendant | null;
  readonly compLease: { readonly active: boolean };
  readonly getSelectionClaims: () => ViewSelectionClaims | null;
  readonly onSelectionChange: (rawEvent?: Event) => void;
  readonly setCachedDomSel: (
    aNode: Node | null,
    aOff: number,
    fNode: Node | null,
    fOff: number
  ) => void;
  blockPath: (path: Path) => Path;
  edit: (sel: TextSelection, text: string, origin: string) => boolean;
  range: (a: Point, b?: Point) => TextSelection;
}

export interface Transfer {
  readonly listeners: readonly Listener[];
  destroy(): void;
  isPointerPressed(): boolean;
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
