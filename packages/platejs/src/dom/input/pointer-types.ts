import type { Point } from '../../core';
import type { PointerMount } from './transfer';

export interface InputPointerState {
  focusNonTextGuardUntil?: number;
  lastDragClientX: number;
  lastDragClientY: number;
  pendingKeyNavClamp?: null;
  pointerDownDragAnchor: Point | null;
  pointerDownInEditable: boolean;
  pointerDownSelectedObject: boolean;
  pointerUpSelectionSyncTimer: ReturnType<typeof setTimeout> | null;
  sawMarqueeDuringPointer: boolean;
}

export interface InputPointerDragContext extends PointerMount {
  readonly FORM_TAGS: ReadonlySet<string>;
  readonly LEGACY_PL_FRAGMENT_MIME: string;
  readonly applyClampedSelection: (anchor: Point, focus: Point) => void;
  readonly clearProgrammaticExportGuard: () => void;
  readonly getAttr: (el: Element, name: string) => string | null;
  readonly isCodeBlockType: (type: string) => boolean;
  readonly isHardForeignTarget: (target: EventTarget | null) => boolean;
  readonly ps: InputPointerState;
}

export interface InputPointerDragController {
  readonly destroy: () => void;
  readonly onDragEndText: () => void;
  readonly onDragLeaveEditable: (rawEvent: Event) => void;
  readonly onDragOverText: (rawEvent: Event) => void;
  readonly onDragStart: (
    rawEvent: Event,
    preCapturedTarget?: EventTarget | null
  ) => void;
  readonly onDropText: (rawEvent: Event) => void;
  readonly onPointerDownCaptureEditable: (event: Event) => void;
  readonly onPointerDownDoc: (rawEvent: Event) => void;
  readonly onPointerDownEditable: (event: Event) => void;
  readonly onPointerMoveDoc: (rawEvent: Event) => void;
  readonly onPointerUpDoc: (rawEvent: Event) => void;
  readonly onSessionSwapped: () => void;
  readonly stopDragAutoScroll: () => void;
}
