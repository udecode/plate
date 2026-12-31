import {
  contributionFacet,
  type NodeKey,
  type PluginNode,
  provide,
} from '../../core';

/** Rectangular cell span coordinates inside a compiled table topology map. */
export interface TableCellSpanRect {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

/** Flat Int32Array table topology contract for fast read-only layout inspection. */
export interface TableMapContract {
  readonly cellCols: Int32Array;
  readonly cellColSpans: Int32Array;
  readonly cellCount: number;
  readonly cellRows: Int32Array;
  readonly cellRowSpans: Int32Array;
  readonly grid: Int32Array;
  readonly hasSpans: boolean;
  readonly height: number;
  readonly width: number;
}

/** Decoupled table extension slot kinds contributed via `contributionFacet` without eager imports. */
export type TableSlotExtensionKind = 'authored' | 'dnd' | 'lock' | 'toolbar';

/** Contribution payload bound to one of the four decoupled table `contributionFacet` tokens. */
export interface TableSlotExtension {
  readonly allowWrite?: (tableKey: NodeKey) => boolean;
  readonly kind: TableSlotExtensionKind;
  readonly priority?: number;
  readonly render?: (ctx: {
    readonly readOnly: boolean;
    readonly tableKey: NodeKey;
  }) => unknown;
}

/** Frozen `contributionFacet` token helper binding an optional table extension without eager coupling. */
export interface TableSlotToken<TKind extends TableSlotExtensionKind> {
  readonly kind: TKind;
  readonly of: (
    pluginKey: string,
    extension: Omit<TableSlotExtension, 'kind'>
  ) => PluginNode;
  readonly slotName: `table.${TKind}`;
}

const makeTableSlotToken = <TKind extends TableSlotExtensionKind>(
  kind: TKind
): TableSlotToken<TKind> => {
  const slotName = `table.${kind}` as const;
  return Object.freeze({
    kind,
    of: (pluginKey: string, extension: Omit<TableSlotExtension, 'kind'>) =>
      provide(contributionFacet, {
        id: slotName,
        pluginKey,
        value: Object.freeze({ ...extension, kind }),
      }),
    slotName,
  });
};

/** Decoupled `contributionFacet` extension token for optional table lock policies and indicators. */
export const tableLockSlot =
  /*#__PURE__*/
  makeTableSlotToken('lock');

/** Decoupled `contributionFacet` extension token for optional table authored-change review hooks. */
export const tableAuthoredSlot =
  /*#__PURE__*/
  makeTableSlotToken('authored');

/** Decoupled `contributionFacet` extension token for optional table row/column drag-and-drop handles. */
export const tableDndSlot =
  /*#__PURE__*/
  makeTableSlotToken('dnd');

/** Decoupled `contributionFacet` extension token for optional table floating toolbar controls. */
export const tableToolbarSlot =
  /*#__PURE__*/
  makeTableSlotToken('toolbar');
