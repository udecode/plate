import { withHistory } from '@platejs/slate';

import type { SlateEditor } from '../editor';
import type { PluginConfig } from '../plugin/BasePlugin';

import { type ExtendEditor, createTSlatePlugin } from '../plugin';

export type HistoryConfig = PluginConfig<
  'history',
  {
    keepRemoteContent?: boolean;
  }
>;

export const withPlateHistory: ExtendEditor<HistoryConfig> = ({
  editor,
  getOptions,
}) =>
  withHistory(editor as any, {
    keepRemoteContent: getOptions().keepRemoteContent,
  }) as any as SlateEditor;

/** @see {@link withHistory} */
export const HistoryPlugin = createTSlatePlugin<HistoryConfig>({
  key: 'history',
  extendEditor: withPlateHistory,
  options: {
    keepRemoteContent: false,
  },
});
