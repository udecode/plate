export const LOCAL_SYNC_TITLE = 'Ridge Station 4 Field Brief';

export const LOCAL_SYNC_WINDOW_TEXT = ' pending grid sign-off.';

const DOC = [
  `# ${LOCAL_SYNC_TITLE}`,
  'Inspected **Dec 3** by the north crew. Substation B is stable after the storm; feeder 2 runs on backup until the transfer.',
  '## Findings',
  '- **Transformer T2:** oil level nominal, one gasket weeping at the east flange.',
  '- **Bus B breaker:** trip coil replaced, tested three cycles clean.',
  `**Power transfer window:**${LOCAL_SYNC_WINDOW_TEXT}`,
];

export const LOCAL_SYNC_WINDOW_PATH = [DOC.length - 1, 1] as const;

export const LOCAL_SYNC_DEVICES = [
  {
    color: '#059669',
    deviceId: 'laptop',
    edit: ' Set for 06:30 UTC after grid load approval.',
    id: 'laptop',
    name: 'Laptop',
    role: 'HQ · Admin',
  },
  {
    color: '#2563eb',
    deviceId: 'field-ipad',
    edit: ' Set for 07:15 UTC while relay crew swaps bus B.',
    id: 'ipad',
    name: 'Field iPad',
    role: 'On-site · Editor',
  },
] as const;

export const LOCAL_SYNC_INITIAL_VALUE = DOC.map((line, index) => ({
  children: line
    .replace(/^(?:#+|-) /u, '')
    .split('**')
    .flatMap((text, i) =>
      text ? [i % 2 ? { bold: true, text } : { text }] : []
    ),
  id: `ridge-${index}`,
  type: line.startsWith('#') ? 'heading' : 'paragraph',
  ...(line.startsWith('#') && { level: line.indexOf(' ') }),
  ...(line.startsWith('- ') && { indent: 1, listType: 'bulleted' }),
}));
