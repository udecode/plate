import {
  contributionFacet,
  type NodeKey,
  type PluginNode,
  provide,
} from '../../core';
import type { TableIndex } from '../../kernel/model/table';
import type { BorderDirection } from './types';

/** Rectangular cell span coordinates inside a compiled table topology map. */
export type TableCellSpanRect = Readonly<Record<BorderDirection, number>>;
/** Flat Int32Array table topology contract for fast read-only layout inspection. */
export type TableMapContract = Omit<
  TableIndex,
  'cellRectAt' | 'expandRect' | 'ordinalAt'
>;
/** Decoupled table extension slot kinds contributed via `contributionFacet` without eager imports. */
export type TableSlotExtensionKind = 'authored' | 'dnd' | 'lock' | 'toolbar';
/** Contribution payload bound to one of the four decoupled table `contributionFacet` tokens. */
export interface TableSlotExtension {
  readonly allowWrite?: (tableKey: NodeKey) => boolean;
  readonly kind: TableSlotExtensionKind;
  readonly priority?: number;
  readonly render?: (
    ctx: Readonly<{ readOnly: boolean; tableKey: NodeKey }>
  ) => unknown;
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
const slotToken = <TKind extends TableSlotExtensionKind>(
  kind: TKind
): TableSlotToken<TKind> => ({
  kind,
  of: (pluginKey, extension) =>
    provide(contributionFacet, {
      id: `table.${kind}`,
      pluginKey,
      value: Object.freeze({ ...extension, kind }),
    }),
  slotName: `table.${kind}`,
});
/** Decoupled `contributionFacet` extension token for optional table lock policies and indicators. */
export const tableLockSlot =
  /*#__PURE__*/
  slotToken('lock');
/** Decoupled `contributionFacet` extension token for optional table authored-change review hooks. */
export const tableAuthoredSlot =
  /*#__PURE__*/
  slotToken('authored');
/** Decoupled `contributionFacet` extension token for optional table row/column drag-and-drop handles. */
export const tableDndSlot =
  /*#__PURE__*/
  slotToken('dnd');
/** Decoupled `contributionFacet` extension token for optional table floating toolbar controls. */
export const tableToolbarSlot =
  /*#__PURE__*/
  slotToken('toolbar');
