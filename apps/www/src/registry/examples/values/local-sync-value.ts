export const LOCAL_SYNC_TITLE = 'Ridge Station 4 Field Brief';

export const LOCAL_SYNC_WINDOW_TEXT = ' pending grid sign-off.';

const DOC = [
  `# ${LOCAL_SYNC_TITLE}`,
  `**Power transfer window:**${LOCAL_SYNC_WINDOW_TEXT}`,
  'Inspected **Dec 3** by the north crew. Substation B is stable after the storm; feeder 2 runs on backup until the transfer.',
  '## Findings',
  '- **Transformer T2:** oil level nominal, one gasket weeping at the east flange.',
  '- **Bus B breaker:** trip coil replaced, tested three cycles clean.',
];

export const LOCAL_SYNC_WINDOW_PATH = [1, 1] as const;

export const LOCAL_SYNC_DEVICES = [
  {
    color: '#7c3aed',
    deviceId: 'laptop',
    edit: ' Set for 06:30 UTC after grid load approval.',
    iconClass: 'text-violet-600 dark:text-violet-400',
    id: 'laptop',
    name: 'Laptop',
    role: 'HQ · Admin',
    tint: 'bg-violet-100 dark:bg-violet-500/25',
  },
  {
    color: '#2563eb',
    deviceId: 'field-ipad',
    edit: ' Set for 07:15 UTC while relay crew swaps bus B.',
    iconClass: 'text-blue-600 dark:text-blue-400',
    id: 'ipad',
    name: 'Field iPad',
    role: 'On-site · Editor',
    tint: 'bg-blue-100 dark:bg-blue-500/25',
  },
] as const;

const toValue = (lines: readonly string[], prefix: string) =>
  lines.map((line, index) => ({
    children: line
      .replace(/^(?:#+|-) /u, '')
      .split('**')
      .flatMap((text, i) =>
        text ? [i % 2 ? { bold: true, text } : { text }] : []
      ),
    id: `${prefix}-${index}`,
    type: line.startsWith('#') ? 'heading' : 'paragraph',
    ...(line.startsWith('#') && { level: line.indexOf(' ') }),
    ...(line.startsWith('- ') && { indent: 1, listType: 'bulleted' }),
  }));

export const LOCAL_SYNC_INITIAL_VALUE = toValue(DOC, 'ridge');

export const LOCAL_SYNC_INCIDENT_TITLE = 'Ridge Station 4 Incident Log';

export const LOCAL_SYNC_INCIDENT_VALUE = toValue(
  [
    `# ${LOCAL_SYNC_INCIDENT_TITLE}`,
    '**Dec 3, 21:40.** Storm front tripped feeder 2; the north crew rolled from the yard.',
    '## Timeline',
    '- **22:05:** bus B breaker reclosed twice, then locked out on the third attempt.',
    '- **23:10:** backup feed online; 412 customers restored.',
    '**Open item:** replace the bus B trip coil before the transfer window.',
  ],
  'incident'
);

export const LOCAL_SYNC_DOCS = [
  {
    docId: 'ridge-station-4-field-brief',
    label: 'Field Brief',
    title: LOCAL_SYNC_TITLE,
    value: LOCAL_SYNC_INITIAL_VALUE,
  },
  {
    docId: 'ridge-station-4-incident-log',
    label: 'Incident Log',
    title: LOCAL_SYNC_INCIDENT_TITLE,
    value: LOCAL_SYNC_INCIDENT_VALUE,
  },
] as const;
