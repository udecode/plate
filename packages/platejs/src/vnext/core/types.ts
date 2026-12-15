// Branded process-monotonic integer live identity vs persisted string NodeId.
export type NodeKey = number & { readonly __nodeKey: unique symbol };

export type Path = readonly number[];

export interface Point {
  readonly offset: number;
  readonly path: Path;
}

export interface TextNode {
  readonly text: string;
  readonly [mark: string]: unknown;
}

export interface ElementNode {
  readonly children: readonly Descendant[];
  readonly type: string;
  readonly [prop: string]: unknown;
}

export type Descendant = ElementNode | TextNode;

// Persisted document value (immutable data).
export interface DocumentValue {
  readonly children: readonly Descendant[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}

// Structured selections preserved across core, DOM, React, history, and sync.
export interface TextSelection {
  readonly anchor: Point;
  readonly focus: Point;
  readonly kind: 'text';
  readonly root?: string;
}

export interface MultiRangeSelection {
  readonly kind: 'multi-range';
  readonly ranges: ReadonlyArray<{
    readonly anchor: Point;
    readonly focus: Point;
  }>;
  readonly root?: string;
}

export interface GridSelection {
  readonly anchorCell: readonly [number, number];
  readonly focusCell: readonly [number, number];
  readonly kind: 'grid';
  readonly root?: string;
  readonly tablePath: Path;
}

export interface RecordSelection {
  readonly collection: string;
  readonly ids: readonly string[];
  readonly kind: 'record';
}

export type Selection =
  | GridSelection
  | MultiRangeSelection
  | RecordSelection
  | TextSelection;

// Canonical invertible, multi-root, structural-intent + record Step union.
export type Step =
  | {
      readonly insert: string;
      readonly kind: 'spliceText';
      readonly offset: number;
      readonly path: Path;
      readonly removed: string;
      readonly root?: string;
    }
  | {
      readonly kind: 'setLeafMarks';
      readonly next: Readonly<Record<string, unknown>>;
      readonly path: Path;
      readonly prev: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly index: number;
      readonly insert: readonly Descendant[];
      readonly kind: 'spliceChildren';
      readonly path: Path;
      readonly removed: readonly Descendant[];
      readonly root?: string;
    }
  | {
      readonly from: Path;
      readonly fromRoot?: string;
      readonly kind: 'moveNode';
      readonly to: Path;
      readonly toRoot?: string;
    }
  | {
      readonly kind: 'splitNode';
      readonly path: Path;
      readonly position: number;
      readonly props: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly kind: 'joinNodes';
      readonly path: Path;
      readonly position: number;
      readonly prevProps: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly kind: 'setProps';
      readonly next: Readonly<Record<string, unknown>>;
      readonly path: Path;
      readonly prev: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly kind: 'rootOp';
      readonly next?: readonly Descendant[];
      readonly op: 'create' | 'delete';
      readonly prev?: readonly Descendant[];
      readonly root: string;
    }
  | {
      readonly collection: string;
      readonly id: string;
      readonly kind: 'recordOp';
      readonly next: unknown;
      readonly prev: unknown;
    }
  | {
      readonly kind: 'setMeta';
      readonly next: Readonly<Record<string, unknown>>;
      readonly prev: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: 'setSelection';
      readonly next: Selection | null;
      readonly prev: Selection | null;
    };

export interface CommitMeta {
  readonly merge?: boolean;
  readonly origin?: string;
  readonly save?: boolean;
  readonly tags?: readonly string[];
  readonly userId?: string;
  readonly [key: string]: unknown;
}

export interface ReplayMeta extends CommitMeta {
  readonly origin: string;
}

export interface Commit {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly docChanged: boolean;
  readonly meta: CommitMeta;
  readonly selectionAfter: Selection | null;
  readonly selectionBefore: Selection | null;
  readonly selectionChanged: boolean;
  readonly steps: readonly Step[];
  readonly version: number;
}

export interface ReadView {
  readonly children: readonly Descendant[];
  readonly meta: Readonly<Record<string, unknown>>;
  readonly records: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly roots: Readonly<Record<string, readonly Descendant[]>>;
  readonly selection: Selection | null;
  readonly storedMarks: Readonly<Record<string, unknown>> | null;
}

export type CommitAdmission =
  | { readonly allow: true }
  | { readonly allow: false; readonly reason: string };

export interface CommitDraft {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly meta: CommitMeta;
  readonly selectionAfter: Selection | null;
  readonly selectionBefore: Selection | null;
  readonly steps: readonly Step[];
}

export const isTextNode = (node: unknown): node is TextNode =>
  typeof node === 'object' &&
  node !== null &&
  typeof (node as TextNode).text === 'string';

export const isElementNode = (node: unknown): node is ElementNode =>
  typeof node === 'object' &&
  node !== null &&
  Array.isArray((node as ElementNode).children);
