export type GoldenPath = readonly number[];

export interface GoldenPoint {
  readonly offset: number;
  readonly path: GoldenPath;
}

export interface GoldenTextNode {
  readonly text: string;
  readonly [mark: string]: unknown;
}

export interface GoldenElementNode {
  readonly children: readonly GoldenDescendant[];
  readonly type: string;
  readonly [prop: string]: unknown;
}

export type GoldenDescendant = GoldenElementNode | GoldenTextNode;

export interface GoldenDocumentValue {
  readonly children: readonly GoldenDescendant[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  readonly roots?: Readonly<Record<string, readonly GoldenDescendant[]>>;
}

export type GoldenSelection =
  | {
      readonly anchor: GoldenPoint;
      readonly focus: GoldenPoint;
      readonly kind?: 'text';
      readonly root?: string;
    }
  | {
      readonly kind: 'multi-range';
      readonly ranges: ReadonlyArray<{
        readonly anchor: GoldenPoint;
        readonly focus: GoldenPoint;
      }>;
      readonly root?: string;
    }
  | {
      readonly anchorCell: readonly [number, number];
      readonly focusCell: readonly [number, number];
      readonly kind: 'grid';
      readonly tablePath: GoldenPath;
    }
  | {
      readonly collection: string;
      readonly ids: readonly string[];
      readonly kind: 'record';
    };

export interface GoldenTableRect {
  readonly endCol: number;
  readonly endRow: number;
  readonly startCol: number;
  readonly startRow: number;
}

export interface GoldenTableMapHandle {
  readonly cellCount: number;
  readonly cellRectAt: (row: number, col: number) => GoldenTableRect | null;
  readonly height: number;
  readonly ordinalAt: (row: number, col: number) => number;
  readonly width: number;
}

export interface GoldenAnchorHandle {
  readonly read: () => GoldenPoint | null;
}

export interface GoldenMountedHandle {
  readonly destroy: () => void;
  readonly dom: HTMLElement;
  readonly getBlockElement: (index: number) => HTMLElement | null;
  readonly getMountedCount: () => number;
  readonly scrollTo?: (scrollTop: number) => void;
}

export interface GoldenEditorHandle {
  readonly addMark: (path: GoldenPath, mark: string, value: unknown) => void;
  readonly applyRawSteps?: (steps: readonly unknown[]) => boolean;
  readonly canRedo: () => boolean;
  readonly canUndo: () => boolean;
  readonly createAnchor: (point: GoldenPoint) => GoldenAnchorHandle;
  readonly createRoot: (
    name: string,
    children: readonly GoldenDescendant[]
  ) => void;
  readonly deleteRecord: (collection: string, id: string) => void;
  readonly deleteRoot: (name: string) => void;
  readonly deleteText: (
    path: GoldenPath,
    offset: number,
    length: number,
    root?: string
  ) => void;
  readonly destroy: () => void;
  readonly getLastStepInversionCheck: () => {
    readonly appliedInverseMatchesBefore: boolean;
    readonly stepCount: number;
  };
  readonly getMeta: () => Readonly<Record<string, unknown>>;
  readonly getRecord: (collection: string, id: string) => unknown;
  readonly getRoot: (name: string) => readonly GoldenDescendant[] | undefined;
  readonly getSelection: () => GoldenSelection | null;
  readonly getStoredMarks: () => Readonly<Record<string, unknown>> | null;
  readonly getValue: () => GoldenDocumentValue;
  readonly getVersion: () => number;
  readonly insertNodes: (
    path: GoldenPath,
    index: number,
    nodes: readonly GoldenDescendant[],
    root?: string
  ) => void;
  readonly insertText: (
    path: GoldenPath,
    offset: number,
    text: string,
    root?: string
  ) => void;
  readonly joinNodes: (path: GoldenPath, root?: string) => void;
  readonly mountDom: (
    host: HTMLElement,
    options?: {
      readonly commentIds?: ReadonlyMap<string, string>;
      readonly readOnly?: boolean;
      readonly root?: string;
      readonly virtualize?: boolean;
    }
  ) => GoldenMountedHandle;
  readonly moveNode: (from: GoldenPath, to: GoldenPath, root?: string) => void;
  readonly redo: () => boolean;
  readonly removeMark: (path: GoldenPath, mark: string) => void;
  readonly removeNodes: (
    path: GoldenPath,
    index: number,
    count: number,
    root?: string
  ) => void;
  readonly runBatch: (
    fn: () => void,
    options?: { readonly merge?: boolean; readonly save?: boolean }
  ) => void;
  readonly setMeta: (patch: Readonly<Record<string, unknown>>) => void;
  readonly setNodeProps: (
    path: GoldenPath,
    props: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setRecord: (collection: string, id: string, value: unknown) => void;
  readonly setSelection: (selection: GoldenSelection | null) => void;
  readonly setStoredMarks: (
    marks: Readonly<Record<string, unknown>> | null
  ) => void;
  readonly splitNode: (
    path: GoldenPath,
    position: number,
    root?: string
  ) => void;
  readonly undo: () => boolean;
}

export interface GoldenDriver {
  readonly buildTableMap: (table: GoldenElementNode) => GoldenTableMapHandle;
  readonly createEditor: (
    initial?: readonly GoldenDescendant[] | GoldenDocumentValue,
    options?: {
      readonly authoredMode?: 'editing' | 'suggesting';
      readonly lockPaths?: readonly GoldenPath[];
      readonly redactPattern?: RegExp;
      readonly userId?: string;
      readonly withHistory?: boolean;
    }
  ) => GoldenEditorHandle;
  readonly name: string;
  readonly projectAuthored: (
    editor: GoldenEditorHandle,
    mode: 'accepted' | 'proposed'
  ) => readonly GoldenDescendant[];
  readonly projectLens: (
    editor: GoldenEditorHandle,
    redactPattern: RegExp
  ) => readonly GoldenDescendant[];
  readonly renderReactPortals: (
    editor: GoldenEditorHandle,
    host: HTMLElement
  ) => Promise<{
    readonly destroy: () => void;
    readonly getInlineWidgetRenders: () => number;
    readonly getNestedWidgetRenders: () => number;
    readonly getVoidWidgetRenders: () => number;
    readonly hasInlineWidget: () => boolean;
    readonly hasNestedWidget: () => boolean;
    readonly hasVoidWidget: () => boolean;
  }>;
  readonly sanitizeUrl: (url: string) => string | null;
  readonly serializeStaticHtml: (
    value: GoldenDocumentValue | readonly GoldenDescendant[],
    options?: { readonly root?: string }
  ) => Promise<string> | string;
  readonly testCollabConvergence: (
    initialText: string,
    peerAEdits: ReadonlyArray<{
      readonly insert: string;
      readonly offset: number;
      readonly remove: number;
    }>,
    peerBEdits: ReadonlyArray<{
      readonly insert: string;
      readonly offset: number;
      readonly remove: number;
    }>
  ) => {
    readonly converged: boolean;
    readonly textA: string;
    readonly textB: string;
  };
}
