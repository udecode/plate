import { get as getEmoji } from 'node-emoji';
import { MarkdownPlugin } from 'platejs/markdown';

export const MarkdownKit = [
  MarkdownPlugin.configure({
    syntax: { cjk: true, emoji: getEmoji, gfm: true, math: true },
  }),
];
