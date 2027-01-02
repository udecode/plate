import type { NodeJSON } from 'platejs';

const LINES = [
  '# Offline sync ship checklist',
  'Goes out **Thursday** (~~Friday~~) behind `sync-v2` for _beta teams_ in [[Release room]].',
  '## Before we ship',
  '- [x] Run the `orders` migration on staging',
  '- [ ] Hold ==10,000 open documents== for an hour',
  '- [ ] Publish the [migration guide](https://platejs.org/docs/markdown)',
  '## What changes for customers',
  '> Offline edits now merge instead of overwriting.',
  '> > Tested on two laptops with the network cable pulled.',
  '## Reconnect budget',
  'Retry $n$ waits $250 × n$ milliseconds, so most laptops are back in sync within a second.',
  '| Step      | Median | Slowest 5% |',
  '| --------- | ------ | ---------- |',
  '| Reconnect | 120 ms | 480 ms     |',
  '| Merge     | 4 ms   | 18 ms      |',
  '```ts',
  'const sync = createSync({',
  "  flag: 'sync-v2',",
  '  retry: { base: 250, max: 30_000 },',
  '});',
  '```',
  '',
];

export const liveMdValue: readonly NodeJSON[] = LINES.map((text) => ({
  children: [{ text }],
  type: 'paragraph',
}));
