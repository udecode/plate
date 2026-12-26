import type { BatchSpliceGroup, NodeId } from '../../core/contracts';
import { type PluginNode, provide } from '../../core/facet';
import { slotFacet } from '../../core/facets';
import type { ElementNode, NodeKey } from '../../core/types';

/** Rectangular cell span coordinates inside a compiled table topology map. */
export interface TableCellSpanRect {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

/**
 * Flat Int32Array table topology contract shared by dense CoW and sparse column-ID
 * implementations with zero path arrays or anchor objects on rectangular tables.
 */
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

/** Pilot storage strategy evaluated by Wave 1 Table before cutover. */
export type TableStorageStrategy = 'dense-cow' | 'sparse-column-id';

/** Column descriptor used by the sparse column-ID table pilot arm. */
export interface SparseTableColumn {
  readonly id: NodeId;
  readonly width?: number;
}

/** Row descriptor storing non-empty cells keyed by column ID in the sparse pilot arm. */
export interface SparseTableRow {
  readonly cellsByColumnId: Readonly<Record<string, ElementNode>>;
  readonly id: NodeId;
}

/** Axis mutation descriptor compiled into a single atomic BatchSpliceGroup. */
export type TableAxisMutation =
  | Readonly<{ readonly colIndex: number; readonly kind: 'delete-col' }>
  | Readonly<{ readonly colIndex: number; readonly kind: 'insert-col' }>
  | Readonly<{
      readonly fromCol: number;
      readonly kind: 'move-col';
      readonly toCol: number;
    }>
  | Readonly<{ readonly kind: 'delete-row'; readonly rowIndex: number }>
  | Readonly<{ readonly kind: 'insert-row'; readonly rowIndex: number }>;

/** Pilot boundary decoupling TableKit and consumers from sparse-vs-dense row storage. */
export interface TablePilotBoundary {
  readonly buildAxisBatch: (
    table: ElementNode,
    mutation: TableAxisMutation
  ) => BatchSpliceGroup;
  readonly mapOf: (table: ElementNode) => TableMapContract;
  readonly strategy: TableStorageStrategy;
}

/** Decoupled table extension slot kinds contributed via `slotFacet` without eager imports. */
export type TableSlotExtensionKind = 'authored' | 'dnd' | 'lock' | 'toolbar';

/** Contribution payload bound to one of the four decoupled table `slotFacet` tokens. */
export interface TableSlotExtension {
  readonly allowWrite?: (tableKey: NodeKey) => boolean;
  readonly kind: TableSlotExtensionKind;
  readonly priority?: number;
  readonly render?: (ctx: {
    readonly readOnly: boolean;
    readonly tableKey: NodeKey;
  }) => unknown;
}

/** Frozen `slotFacet` token helper binding an optional table extension without eager coupling. */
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
      provide(slotFacet, {
        component: Object.freeze({ ...extension, kind }),
        name: slotName,
        pluginKey,
      }),
    slotName,
  });
};

/** Decoupled `slotFacet` extension token for optional table lock policies and indicators. */
export const tableLockSlot =
  /*#__PURE__*/
  makeTableSlotToken('lock');

/** Decoupled `slotFacet` extension token for optional table authored-change review hooks. */
export const tableAuthoredSlot =
  /*#__PURE__*/
  makeTableSlotToken('authored');

/** Decoupled `slotFacet` extension token for optional table row/column drag-and-drop handles. */
export const tableDndSlot =
  /*#__PURE__*/
  makeTableSlotToken('dnd');

/** Decoupled `slotFacet` extension token for optional table floating toolbar controls. */
export const tableToolbarSlot =
  /*#__PURE__*/
  makeTableSlotToken('toolbar');
