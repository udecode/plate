import type { EmojiDataResolver } from 'frimousse';
import type { PluginReference } from 'platejs';
import type * as React from 'react';

import type {
  SinkCardKit,
  SinkEmojiPick,
  SinkSelectItem,
} from '@/components/sink/sink-types';

export type {
  SinkEmojiPick,
  SinkSelectItem,
} from '@/components/sink/sink-types';

export type SinkEmojiDataModule = {
  resolveEmojiData: EmojiDataResolver;
  useEmojiSearch: (query: string) => {
    results: readonly SinkEmojiPick[];
    status: 'failed' | 'loading' | 'ready';
  };
};

export type SinkSelectEditorComponent = React.ComponentType<{
  className?: string;
  defaultValue?: readonly SinkSelectItem[];
  items?: readonly SinkSelectItem[];
  placeholder?: string;
}>;

export type CreateSinkKit = SinkCardKit & {
  footnotePlugins: readonly PluginReference[];
  loadBoardPlugins: () => Promise<readonly PluginReference[]>;
  loadCalloutDetailsPlugins: () => Promise<readonly PluginReference[]>;
  loadCodePlugins: () => Promise<readonly PluginReference[]>;
  loadColumnTocPlugins: () => Promise<readonly PluginReference[]>;
  loadEmojiData: () => Promise<SinkEmojiDataModule>;
  loadInkPlugins: () => Promise<readonly PluginReference[]>;
  loadLintPlugins: () => Promise<readonly PluginReference[]>;
  loadMathPlugins: () => Promise<readonly PluginReference[]>;
  loadMediaPlugins: () => Promise<readonly PluginReference[]>;
  loadSelectEditor: () => Promise<SinkSelectEditorComponent>;
  tablePlugins: readonly PluginReference[];
};
