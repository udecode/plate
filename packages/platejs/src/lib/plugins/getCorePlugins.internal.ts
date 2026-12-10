import { OverridePlugin } from '../../internal/plugin/OverridePlugin';
import { markLazyApiSafePlugin } from '../../internal/utils/mergePlugins';
import type { DefinitionOf } from '../plugin';
import { AffinityPlugin } from './affinity';
import { DebugPlugin } from './debug';
import { DOMPlugin } from './dom';
import { HistoryPlugin } from './HistoryPlugin';
import { HtmlPlugin } from './html';
import { InputRulesPlugin } from './input-rules/InputRulesPlugin';
import { BaseParagraphPlugin } from './paragraph';
import { TransferPlugin } from './TransferPlugin';

markLazyApiSafePlugin(DebugPlugin);
markLazyApiSafePlugin(DOMPlugin);
markLazyApiSafePlugin(HtmlPlugin);

export type CorePlugins = readonly [
  typeof DebugPlugin,
  typeof DOMPlugin,
  typeof HistoryPlugin,
  typeof TransferPlugin,
  typeof InputRulesPlugin,
  typeof OverridePlugin,
  typeof HtmlPlugin,
  typeof AffinityPlugin,
  typeof BaseParagraphPlugin,
];

export const getCorePlugins = (): CorePlugins => [
  DebugPlugin,
  DOMPlugin,
  HistoryPlugin,
  TransferPlugin,
  InputRulesPlugin,
  OverridePlugin,
  HtmlPlugin,
  AffinityPlugin,
  BaseParagraphPlugin,
];

/** Compact normalized definitions installed by every Base editor. */
export type CorePluginDefinition = DefinitionOf<CorePlugins[number]>;
