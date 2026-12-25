/** One trusted printable-key timing row captured from the editable root. */
export type TrustedTypingRow = {
  beforeInput?: number;
  beforeInputDataMatched?: boolean;
  domReady?: number;
  domSelectionInsertionMatched?: boolean;
  domTextInsertionMatched?: boolean;
  input?: number;
  inputDataMatched?: boolean;
  inputOwnership?: string;
  key: string;
  keydown: number;
  modelSelectionMatched?: boolean;
  modelTextInsertionMatched?: boolean;
  nativeTargetRangeMatched?: boolean;
  offset?: number;
  paint?: number;
  path?: number[];
  root?: string;
  runtimeTargetMatched?: boolean;
  trustedBeforeInput?: boolean;
  trustedInput?: boolean;
  trustedKey: boolean;
};

/** Trusted typing rows and long tasks captured during one measured burst. */
export type TrustedTypingResult = {
  longTasks: number[];
  longTasksSupported: boolean;
  rows: TrustedTypingRow[];
};

export type InternalTrustedTypingRow = TrustedTypingRow & {
  block?: number[];
  blockOffset?: number;
  expectedText?: string;
  observedDOMText?: string | null;
  paintScheduled?: boolean;
  traceStartFrameId: number;
};

type TrustedTypingPoint = {
  offset: number;
  path: number[];
  root?: string;
};

type TrustedTypingSelection = {
  anchor: TrustedTypingPoint;
  focus: TrustedTypingPoint;
};

export type TrustedTypingHandle = {
  getKernelTrace(): Array<{
    command: { kind?: string; text?: string } | null;
    eventFamily: string;
    frameId: number | null;
    ownership: string;
    selectionBefore: {
      anchor: TrustedTypingPoint;
      focus: TrustedTypingPoint;
      kind: 'text';
    } | null;
  }>;
  getNodeKey(path: readonly number[]): string | null;
  getPathByNodeKey?(nodeKey: string): number[] | null;
  getSelection(): TrustedTypingSelection | null;
  getSelectionRoot?(): string | undefined;
  getText(path?: readonly number[]): string;
};

export type TrustedTypingProbe = {
  describeDOMTextHosts(): Array<{
    editorRootId: string | null;
    insideMeasuredRoot: boolean;
    nodeKey: string | null;
    path: string | null;
    text: string | null;
  }>;
  getLatestTraceFrameId(): number;
  getRecentKernelTrace(limit: number): unknown[];
  getSelection(): TrustedTypingSelection | null;
  getSelectionRoot(): string | undefined;
  insertionIsExact(row: InternalTrustedTypingRow): boolean;
  pathsEqual(left: readonly number[], right: readonly number[]): boolean;
  readModelBlock(block: readonly number[]): string;
  resolveDOMPoint(
    container: Node,
    offset: number
  ): { offset: number; path: number[] } | null;
  toBlockPoint(point: { offset: number; path: readonly number[] }): {
    block: number[];
    offset: number;
  };
};
