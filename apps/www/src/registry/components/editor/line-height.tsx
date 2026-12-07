import { BaseLineHeightPlugin, BasePageFlowPlugin, PLUGINS } from 'platejs';

export const LineHeightKit = [
  BaseLineHeightPlugin.configure({
    targetPlugins: [PLUGINS.heading, PLUGINS.paragraph],
  }),
  BasePageFlowPlugin,
] as const;
