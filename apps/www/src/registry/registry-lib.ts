import type { Registry } from 'shadcn/schema';

export const registryLib: Registry['items'] = [
  {
    dependencies: ['frimousse@0.4.0'],
    description:
      'Loads Emojibase emoji with GitHub shortcodes and ranks emoji searches.',
    files: [
      {
        path: 'lib/emoji-data.ts',
        type: 'registry:lib',
      },
    ],
    name: 'emoji-data',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    files: [
      {
        path: 'lib/inline-suggestion.ts',
        type: 'registry:lib',
      },
    ],
    name: 'suggestion-style',
    type: 'registry:lib',
  },
  {
    description:
      'Auto-resolves settled change-target comment threads without pushing extra undo steps.',
    files: [
      {
        path: 'lib/suggestion-threads.ts',
        type: 'registry:lib',
      },
    ],
    name: 'suggestion-threads',
    type: 'registry:lib',
  },
  {
    description:
      'Shared leaf block conversion helpers for Block Menu and Turn Into.',
    files: [
      {
        path: 'lib/turn-into-block.ts',
        type: 'registry:lib',
      },
    ],
    name: 'turn-into-block',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Date chip value helpers: optional time and reminder presets stored inside the date value string, relative chip labels, and past-due checks.',
    files: [
      {
        path: 'lib/date-reminder.ts',
        type: 'registry:lib',
      },
    ],
    name: 'date-reminder',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Spoken editorial feedback clause parser, word timing helper, and fuzzy span matcher.',
    files: [
      {
        path: 'lib/spoken-feedback.ts',
        type: 'registry:lib',
      },
    ],
    name: 'spoken-feedback',
    type: 'registry:lib',
  },
];
