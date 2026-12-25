import { nativeNodeViewHost } from './node-view';
import type { TableViewHostLike } from './plate-view-shared';
import {
  attachTableWidgetDetachEffect,
  detachTableHoleIfMounted,
  renderTableRowsRange,
  shouldSkipTableChildWidgetHole,
  shouldSkipTableInlineChildHole,
  skipTableHole,
} from './table-view';
import type { ViewFeature } from './view-features';
import { attachViewInteractions } from './view-interactions';

const NOOP_MOUNT = () => () => {};

const tableViewHost: TableViewHostLike = {
  attachTableWidgetDetachEffect,
  detachTableHoleIfMounted,
  renderTableRowsRange,
  shouldSkipTableChildWidgetHole,
  shouldSkipTableInlineChildHole,
  skipHole: skipTableHole,
};

export const fullNodeViewHost = {
  ...nativeNodeViewHost,
  detachTableHoleIfMounted,
  shouldSkipTableInlineChildHole,
  tableView: tableViewHost,
};

/** Opt-in view feature wiring table child-hole slicing and detach guards (contributed by `TablePlugin`). */
export const tableViewFeature: ViewFeature = {
  mount: NOOP_MOUNT,
  mountOptions: {
    interactions: attachViewInteractions,
    registry: fullNodeViewHost,
    tableView: tableViewHost,
  },
  name: 'tableView',
  optionsKey: 'default',
};
