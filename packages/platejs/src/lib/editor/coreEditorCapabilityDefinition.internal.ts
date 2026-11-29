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

/**
 * Non-recursive capability leaf for the plugins installed by every Base
 * editor. Public plugin definitions remain inferred from their descriptors.
 */
export type CoreEditorCapabilityDefinition =
  | Readonly<{ name: 'affinity' }>
  | Readonly<{
      api: DebugApi;
      name: 'debug';
    }>
  | Readonly<{
      api: DomApi;
      name: 'dom';
      update: DomPluginUpdate;
    }>
  | Readonly<{
      api: HistoryApi;
      name: 'history';
      read: HistoryStateApi;
      update: HistoryTxApi;
    }>
  | Readonly<{
      api: HtmlApi;
      name: 'html';
    }>
  | Readonly<{ name: 'inputRules' }>
  | Readonly<{ name: 'override' }>
  | Readonly<{ name: 'paragraph' }>
  | Readonly<{
      api: TransferApi;
      name: 'transfer';
      read: TransferRead;
    }>;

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
