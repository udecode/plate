import { LineHeightPlugin, PageFlowPlugin, PLUGINS } from 'platejs';

export const LineHeightKit = [
  LineHeightPlugin.configure({
    targetPlugins: [PLUGINS.heading, PLUGINS.paragraph],
  }),
  PageFlowPlugin,
] as const;
