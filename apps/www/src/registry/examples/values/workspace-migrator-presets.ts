import {
  buildDeterministicZipArchive,
  md5HexSync,
  type MigrationInput,
  type MigrationSourceFormat,
} from 'platejs/labs/workspace/migrator';

const ENC = new TextEncoder();

export type WorkspaceMigratorPreset = Readonly<{
  description: string;
  id: MigrationSourceFormat;
  label: string;
  makeInput: () => MigrationInput;
  previewFiles?: ReadonlyArray<Readonly<{ path: string; text: string }>>;
}>;

const lines = (...parts: readonly string[]) => parts.join('\n');

const diagramSvg = (labels: readonly [string, string, string]) =>
  lines(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 150" width="640" height="150" font-family="ui-sans-serif, system-ui, sans-serif" font-size="15">',
    '<rect width="640" height="150" fill="#fafafa"/>',
    '<g fill="#ffffff" stroke="#d4d4d8" stroke-width="1.5">',
    ...labels.map(
      (_, index) =>
        `<rect x="${32 + index * 208}" y="47" width="160" height="56" rx="8"/>`
    ),
    '</g>',
    '<g stroke="#a1a1aa" stroke-width="1.5" fill="none">',
    '<path d="M192 75h42m-7-6 7 6-7 6M400 75h42m-7-6 7 6-7 6"/>',
    '</g>',
    '<g fill="#27272a" text-anchor="middle">',
    ...labels.map(
      (label, index) => `<text x="${112 + index * 208}" y="80">${label}</text>`
    ),
    '</g>',
    '</svg>'
  );

const ROADMAP_FILE = 'Product Roadmap 9f3a81c4e2b04d7a9c12e8f4a6b3d5c7.md';
const CHECKLIST_FILE = 'Launch Checklist 4b2e7c10a8f541d9b3e62a09c7d14e82.md';

const notionFiles = [
  {
    path: ROADMAP_FILE,
    text: lines(
      '# Product Roadmap',
      '',
      'Owner: Maya Chen',
      'Status: In progress',
      'Quarter: Q1 2027',
      '',
      'Q1 is about moving the first ten customers off their old wiki without a content freeze.',
      '',
      '<aside>',
      'Scope locks on January 16. Anything new goes to the Q2 backlog.',
      '</aside>',
      '',
      '## Milestones',
      '',
      '- [x] Import API ready for design partners',
      '- [ ] Billing cutover for annual plans',
      '- [ ] Offline editing on iPad',
      '',
      `Day-of tasks live in the [Launch Checklist](${encodeURIComponent(CHECKLIST_FILE)}). The original scope is in the [Old Spec](Old%20Spec.md).`,
      '',
      '## Release script',
      '',
      '```bash',
      'if [[ "$(git branch --show-current)" != "main" ]]; then',
      '  echo "Release from main" && exit 1',
      'fi',
      './scripts/release.sh --channel stable',
      '```'
    ),
  },
  {
    path: CHECKLIST_FILE,
    text: lines(
      '# Launch Checklist',
      '',
      'Owner: Liam Ortiz',
      'Due: 2027-01-29',
      '',
      `Everything here is checked before the new plans go live. Scope comes from the [Product Roadmap](${encodeURIComponent(ROADMAP_FILE)}).`,
      '',
      '## Before launch',
      '',
      '- [x] Load test checkout at three times normal traffic',
      '- [x] Get support replies approved by Dana',
      '- [ ] Rotate the staging AWS key `AKIAIOSFODNN7EXAMPLE`',
      '- [ ] Send release notes to design partners',
      '',
      '## Launch day',
      '',
      '- [ ] Publish the changelog at 9:00 PT',
      '- [ ] Watch checkout errors for one hour'
    ),
  },
  {
    path: 'Customer Pipeline 8d1a5f02c4e947b6a1d83f50e2b96c41.csv',
    text: lines(
      'Account,Stage,ARR,Renewal,Owner,Notes',
      'Northwind,Negotiation,48000,2027-02-01,Maya Chen,Security review done',
      "Contoso,Negotiation,18500,2027-03-15,Liam Ortiz,=CMD|' /C calc'!A0"
    ),
  },
];

const evernoteSketch = ENC.encode(
  diagramSvg(['Find the aisle', 'Scan the shelf', 'Send the count'])
);

const enexExport = (...notes: readonly string[]) =>
  lines(
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export4.dtd">',
    '<en-export>',
    ...notes,
    '</en-export>'
  );

const enexNote = ({
  body,
  resource = '',
  tag,
  title,
}: {
  body: readonly string[];
  resource?: string;
  tag: string;
  title: string;
}) =>
  lines(
    '<note>',
    `<title>${title}</title>`,
    `<tag>${tag}</tag>`,
    '<content><![CDATA[<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">',
    `<en-note>${body.join('')}</en-note>]]></content>`,
    `${resource}</note>`
  );

type DocxBlock =
  | Readonly<{ heading: string }>
  | Readonly<{ rows: ReadonlyArray<readonly string[]> }>
  | Readonly<{ runs: readonly string[] }>;

type DocxFile = Readonly<{
  blocks: readonly DocxBlock[];
  macros?: boolean;
  path: string;
  templateUrl?: string;
}>;

const docxFiles: readonly DocxFile[] = [
  {
    blocks: [
      { heading: 'Vendor Security Onboarding' },
      {
        runs: [
          'Brightpath handles payroll exports for the finance team, starting February 2027.',
        ],
      },
      { runs: ['Primary tax ID on file: 123-', '45-6789'] },
      {
        runs: [
          'Legal needs the signed agreement before we create a sandbox account.',
        ],
      },
      {
        rows: [
          ['Control', 'Owner', 'Due'],
          ['SOC 2 Type II', 'Priya Shah', '2027-01-20'],
          ['Penetration test', 'Liam Ortiz', '2027-02-03'],
        ],
      },
    ],
    macros: true,
    path: 'Vendor-Onboarding.docx',
    templateUrl: 'https://files.brightpath.example/onboarding.dotm',
  },
  {
    blocks: [
      { heading: 'Data Processing Addendum' },
      {
        runs: [
          'Brightpath may store employee names, pay periods, and bank country codes.',
        ],
      },
      {
        runs: [
          'Exports are deleted 30 days after each pay run. A breach is reported within 48 hours.',
        ],
      },
    ],
    path: 'Data-Addendum.docx',
  },
];

const docxText = ({ blocks, macros, templateUrl }: DocxFile) =>
  [
    ...(templateUrl ? [`Attached template: <${templateUrl}>`] : []),
    ...(macros ? ['Embedded macros: `word/vbaProject.bin`'] : []),
    ...blocks.map((block) => {
      if ('heading' in block) return `# ${block.heading}`;
      if ('runs' in block) return block.runs.join('');
      const [header = [], ...rows] = block.rows;
      return [header, header.map(() => '---'), ...rows]
        .map((row) => `| ${row.join(' | ')} |`)
        .join('\n');
    }),
  ].join('\n\n');

const docxRun = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;

const docxBlockXml = (block: DocxBlock) => {
  if ('heading' in block) {
    return `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${docxRun(block.heading)}</w:p>`;
  }
  if ('runs' in block) {
    return `<w:p>${block.runs.map(docxRun).join('')}</w:p>`;
  }
  const rows = block.rows.map(
    (row) =>
      `<w:tr>${row.map((cell) => `<w:tc><w:p>${docxRun(cell)}</w:p></w:tc>`).join('')}</w:tr>`
  );
  return `<w:tbl>${rows.join('')}</w:tbl>`;
};

const RELATIONSHIPS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const buildDocx = ({ blocks, macros, templateUrl }: DocxFile) =>
  buildDeterministicZipArchive([
    {
      bytes: ENC.encode(
        macros
          ? '<Types><Override PartName="/word/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>'
          : '<Types/>'
      ),
      path: '[Content_Types].xml',
    },
    {
      bytes: ENC.encode(
        `<Relationships><Relationship Id="rId1" Type="${RELATIONSHIPS}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      path: '_rels/.rels',
    },
    ...(templateUrl
      ? [
          {
            bytes: ENC.encode(
              `<Relationships><Relationship Id="rId1" Type="${RELATIONSHIPS}/attachedTemplate" Target="${templateUrl}" TargetMode="External"/></Relationships>`
            ),
            path: 'word/_rels/settings.xml.rels',
          },
        ]
      : []),
    {
      bytes: ENC.encode(
        `<w:document><w:body>${blocks.map(docxBlockXml).join('')}</w:body></w:document>`
      ),
      path: 'word/document.xml',
    },
    ...(macros
      ? [
          {
            bytes: new Uint8Array([0x56, 0x42, 0x41]),
            path: 'word/vbaProject.bin',
          },
        ]
      : []),
  ]);

export const WORKSPACE_MIGRATOR_PRESETS: readonly WorkspaceMigratorPreset[] = [
  {
    description: 'Two pages and a customer database from a Notion .zip export.',
    id: 'notion',
    label: 'Notion export',
    makeInput: () => ({
      bytes: buildDeterministicZipArchive([
        {
          bytes: buildDeterministicZipArchive(
            notionFiles.map(({ path, text }) => ({
              bytes: ENC.encode(text),
              path,
            }))
          ),
          path: 'ExportBlock-Part-1.zip',
        },
        {
          bytes: ENC.encode('mac'),
          path: '__MACOSX/._ExportBlock-Part-1.zip',
        },
      ]),
      filename: 'notion-workspace-export.zip',
      kind: 'zip',
      sourceHint: 'notion',
    }),
    previewFiles: notionFiles,
  },
  {
    description: 'Engineering notes, a private policy, and a diagram.',
    id: 'obsidian',
    label: 'Obsidian vault',
    makeInput: () => ({
      entries: [
        {
          path: 'Architecture.md',
          text: lines(
            '---',
            'title: "Architecture Overview"',
            'owner: "Priya Shah"',
            'tags: ["platform", "sync"]',
            '---',
            '',
            'Every client writes to its local store first, then syncs through one gateway per region.',
            '',
            '![[sync-path.svg]]',
            '',
            '## Services',
            '',
            '- **Gateway** checks the session and orders writes',
            '- **Relay** sends changes to every open client',
            '- **Archive** keeps nightly snapshots for 90 days',
            '',
            'Access rules are in the [[Security Policy]], and paging steps are in the [[On-call Runbook|runbook]]. Sizing came from [[Capacity Plan 2025]].'
          ),
        },
        {
          path: 'On-call Runbook.md',
          text: lines(
            '---',
            'owner: "Liam Ortiz"',
            '---',
            '',
            '## Sync delay above two minutes',
            '',
            '1. Check the relay queue depth',
            '2. Restart the slowest relay',
            '3. Post an update in the incident channel',
            '',
            '```bash',
            'kubectl -n sync rollout restart deploy/relay',
            '```',
            '',
            'The write path is drawn in [[Architecture]].'
          ),
        },
        {
          path: 'Security Policy.md',
          text: lines(
            '+++',
            'private = true',
            'title = "Security Policy"',
            'owner = "Dana Brooks"',
            '+++',
            '',
            'Applies to everyone with production access.',
            '',
            '- [x] Hardware keys for all admins',
            '- [x] Quarterly access review',
            '- [ ] Rotate signing keys every 90 days'
          ),
        },
        {
          bytes: ENC.encode(
            diagramSvg(['Local store', 'Region gateway', 'Relay'])
          ),
          path: 'sync-path.svg',
        },
        { path: '.obsidian/workspace.json', text: '{"main":{}}' },
      ],
      kind: 'entries',
      sourceHint: 'obsidian',
    }),
  },
  {
    description: 'Namespaced pages, journals, tasks, and block references.',
    id: 'logseq',
    label: 'Logseq graph',
    makeInput: () => ({
      entries: [
        {
          path: 'pages/Work___Roadmap.md',
          text: lines(
            'tags:: [[product]], [[q1]]',
            'owner:: Maya Chen',
            '- The importer ships to ten design partners before billing work starts',
            '  id:: 6759a1c2-4e0b-4b7d-9f3e-2c81d5a07b94',
            '- TODO Write the migration guide for annual plans',
            '- DOING Test the iPad build with the field team',
            '- DONE Publish the pricing questions page'
          ),
        },
        {
          path: 'pages/Winter Offsite.md',
          text: lines(
            'owner:: Dana Brooks',
            '- Lisbon, January 20 to 22',
            '- TODO Book the workshop room',
            '- DONE Confirm the dinner count',
            '- Agenda follows the [[Work/Roadmap]]'
          ),
        },
        {
          path: 'journals/2026_12_04.md',
          text: lines(
            '- Weekly product sync on [[Work/Roadmap]]',
            '  - Agreed: ((6759a1c2-4e0b-4b7d-9f3e-2c81d5a07b94))',
            '  - Carried over: ((f0b31c7a-58d2-4c19-8a46-91e7d3b5c260))',
            '- TODO Send travel dates for the [[Winter Offsite]]'
          ),
        },
      ],
      kind: 'entries',
      sourceHint: 'logseq',
    }),
  },
  {
    description: 'Two notebooks with a sketch and an encrypted passage.',
    id: 'enex',
    label: 'Evernote .enex',
    makeInput: () => ({
      entries: [
        {
          path: 'Field Research.enex',
          text: enexExport(
            enexNote({
              body: [
                '<div>Six store visits in Leeds and York, all with shift leads.</div>',
                '<h2>What we saw</h2>',
                '<ul><li>Counts are written on paper, then typed in at the desk</li><li>Signal drops in the back room</li></ul>',
                `<en-media type="image/svg+xml" hash="${md5HexSync(evernoteSketch)}"/>`,
                '<h2>Follow-ups</h2>',
                '<div><en-todo checked="true"/>Send thank-you notes</div>',
                '<div><en-todo checked="false"/>Test the scanner without signal</div>',
                '<div>Store alarm code: <en-crypt cipher="AES" length="128">RU5DMI8Yx0qk7Rz1</en-crypt></div>',
                '<script>document.title="Field Research"</script>',
              ],
              resource: `<resource><data encoding="base64">${btoa(String.fromCodePoint(...evernoteSketch))}</data><mime>image/svg+xml</mime><resource-attributes><file-name>stock-count.svg</file-name></resource-attributes></resource>`,
              tag: 'research',
              title: 'Field Research',
            })
          ),
        },
        {
          path: 'Interviews.enex',
          text: enexExport(
            enexNote({
              body: [
                '<div>Keep each call under 30 minutes.</div>',
                '<ul><li>Walk me through your last stock count</li><li>What do you do when the numbers disagree?</li><li>Who else sees the result?</li></ul>',
              ],
              tag: 'research',
              title: 'Interview Questions',
            }),
            enexNote({
              body: [
                '<div><b>Amira, shift lead in York:</b> counts twice on Fridays because the desk copy goes missing.</div>',
                '<div>She wants the last count on her phone before she walks the aisle.</div>',
              ],
              tag: 'interviews',
              title: 'Call with Amira',
            })
          ),
        },
      ],
      kind: 'entries',
      sourceHint: 'enex',
    }),
  },
  {
    description: 'Exported HTML pages with callouts and a diagram macro.',
    id: 'confluence',
    label: 'Confluence space',
    makeInput: () => ({
      entries: [
        {
          path: 'Platform-Spec_40118.html',
          text: lines(
            '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Platform Spec</title></head><body>',
            '<h1>Platform Spec</h1>',
            '<p>Sessions move from the old cookie service to signed tokens in January.</p>',
            '<ac:structured-macro ac:name="warning"><ac:rich-text-body>Rotate every service token before the cutover.</ac:rich-text-body></ac:structured-macro>',
            '<h2>Request path</h2>',
            '<ac:structured-macro ac:name="gliffy"></ac:structured-macro>',
            '<ul>',
            '<li>The edge checks the token signature</li>',
            '<li>The gateway loads the workspace role</li>',
            '<li>Services trust the gateway header</li>',
            '</ul>',
            '<p>Follow the <a href="Cutover-Runbook_40126.html">Cutover Runbook</a> on the day, or <a href="javascript:openConsole()">open the admin console</a>.</p>',
            '</body></html>'
          ),
        },
        {
          path: 'Cutover-Runbook_40126.html',
          text: lines(
            '<!DOCTYPE html><html><head><title>Cutover Runbook</title></head><body>',
            '<h1>Cutover Runbook</h1>',
            '<p>Planned for January 21, 06:00 UTC. Nobody should be signed out.</p>',
            '<ul>',
            '<li>Turn on dual reads for both token types</li>',
            '<li>Move 5% of traffic, then wait 30 minutes</li>',
            '<li>Turn off the cookie service</li>',
            '</ul>',
            '<p>Background is in the <a href="Platform-Spec_40118.html">Platform Spec</a>.</p>',
            '</body></html>'
          ),
        },
      ],
      kind: 'entries',
      sourceHint: 'confluence',
    }),
  },
  {
    description: 'Word files with a table, macros, and a linked template.',
    id: 'docx',
    label: '.docx folder',
    makeInput: () => ({
      entries: docxFiles.map((file) => ({
        bytes: buildDocx(file),
        path: file.path,
      })),
      kind: 'entries',
      sourceHint: 'docx',
    }),
    previewFiles: docxFiles.map((file) => ({
      path: file.path,
      text: docxText(file),
    })),
  },
];
