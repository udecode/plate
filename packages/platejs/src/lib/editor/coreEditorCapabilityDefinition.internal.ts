import type {
  HistoryApi,
  TransferApi,
  TransferRead,
  Value,
} from '../../facade';
import type {
  HistoryStateApi,
  HistoryTxApi,
} from '../../history/plite-history.internal';
import type { DebugApi } from '../plugins/debug/DebugPlugin';
import type { DomApi, DomPluginUpdate } from '../plugins/dom/DOMPlugin';
import type { HtmlApi } from '../plugins/html/htmlTypes';

export type CoreEditorApi<V extends Value = Value> = Readonly<{
  debug: DebugApi;
  dom: DomApi;
  history: HistoryApi;
  html: HtmlApi<V>;
  transfer: TransferApi;
}>;

export type CoreEditorRead = Readonly<{
  history: HistoryStateApi;
  transfer: TransferRead;
}>;

export type CoreEditorTransaction = Readonly<{
  dom: DomPluginUpdate;
  history: HistoryTxApi & HistoryStateApi;
}>;

export type CoreEditorUpdate = Readonly<{
  dom: DomPluginUpdate;
  history: HistoryTxApi;
}>;
