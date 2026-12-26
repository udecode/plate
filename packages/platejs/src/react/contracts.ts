import type { BlockProps, BlockSpecFn, TileAttrValue } from '../core/contracts';
import type { NodeKey } from '../core/types';
import type { DOMSlot } from '../dom/contracts';

/** Hydration and mount timing mode for an adjacent React control island. */
export type BlockViewActivation = 'eager' | 'interact' | 'visible';

/** Placement of a non-editable React control island relative to a block's DOMSlot. */
export type BlockSlotPosition = 'after' | 'before' | 'overlay';

/** Props supplied to an adjacent non-editable control island without reparenting content. */
export interface BlockControlSlotProps<TProps extends BlockProps = BlockProps> {
  readonly key: NodeKey;
  readonly props: TProps;
  readonly readOnly: boolean;
  readonly selected: boolean;
  readonly slot: DOMSlot;
}

/** Adjacent non-editable control slot bound to a block shell via DOMSlot anchors. */
export interface BlockControlSlotSpec<TProps extends BlockProps = BlockProps> {
  readonly activation: BlockViewActivation;
  readonly name: string;
  readonly position: BlockSlotPosition;
  readonly render: (ctx: BlockControlSlotProps<TProps>) => unknown;
}

/**
 * Single unified Shell + Island block view contract.
 * `shell(props)` compiles into passive DOM/static/HTML tiles (0 React fibers);
 * `slots` mount adjacent non-editable React controls via DOMSlot without ContentHole.
 */
export interface BlockViewSpec<TProps extends BlockProps = BlockProps> {
  readonly foreign?: boolean;
  readonly shell: BlockSpecFn<TProps>;
  readonly slots?: ReadonlyArray<BlockControlSlotSpec<TProps>>;
  readonly type: string;
}

/** Pure mark wrapper specification shared by DOM, React, and static HTML serializers. */
export interface MarkViewSpec {
  readonly attrs?: Readonly<Record<string, TileAttrValue>>;
  readonly className?: string;
  readonly mark: string;
  readonly tag: string;
}

/** Unified block view definition contract (`defineBlockView` / `nodeView`). */
export type DefineBlockViewFn = <TProps extends BlockProps = BlockProps>(
  spec: BlockViewSpec<TProps>
) => BlockViewSpec<TProps>;

/** Unified mark view definition contract (`markView`). */
export type DefineMarkViewFn = (spec: MarkViewSpec) => MarkViewSpec;
