import {
  buildDeterministicZipArchive,
  md5HexSync,
  type MigrationInput,
  type MigrationSourceFormat,
} from '@/registry/lib/workspace-migrator-engine';

const ENC = new TextEncoder();

export type WorkspaceMigratorPreset = Readonly<{
  description: string;
  id: MigrationSourceFormat;
  label: string;
  makeInput: () => MigrationInput;
}>;

function buildSampleDocxBytes(): Uint8Array {
  return buildDeterministicZipArchive([
    {
      bytes: ENC.encode(
        '<Types><Override PartName="/word/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>'
      ),
      path: '[Content_Types].xml',
    },
    {
      bytes: ENC.encode(
        '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
      ),
      path: '_rels/.rels',
    },
    {
      bytes: ENC.encode(
        '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="http://169.254.169.254/template.dotm" TargetMode="External"/></Relationships>'
      ),
      path: 'word/_rels/settings.xml.rels',
    },
    {
      bytes: ENC.encode(
        '<w:document><w:body>' +
          '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Vendor Security Onboarding</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>Primary tax ID on file: 123-</w:t></w:r><w:r><w:t>45-6789 (auto-tagged CloudSafe private).</w:t></w:r></w:p>' +
          '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Control</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Owner</w:t></w:r></w:p></w:tc></w:tr>' +
          '<w:tr><w:tc><w:p><w:r><w:t>SOC 2 Type II</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>@security</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
          '</w:body></w:document>'
      ),
      path: 'word/document.xml',
    },
    {
      bytes: new Uint8Array([0x56, 0x42, 0x41]),
      path: 'word/vbaProject.bin',
    },
  ]);
}

export const WORKSPACE_MIGRATOR_PRESETS: readonly WorkspaceMigratorPreset[] = [
  {
    description:
      'Notion double-ZIP with 32-hex UUIDs, CSV database -> Records, XSS/formula quarantine, and AWS key CloudSafe auto-tag.',
    id: 'notion',
    label: 'Notion ZIP',
    makeInput: () => {
      const innerZip = buildDeterministicZipArchive([
        {
          bytes: ENC.encode(
            [
              '# Product Roadmap',
              'Cloud: AWS',
              'Owner: Engineering',
              '',
              'Review [Launch Checklist](Launch%20Checklist%2022222222222222222222222222222222.md) and [Missing Spec](Old%20Spec.md).',
              '',
              '<aside>All Q4 customer imports run offline first and emit a Loss & Fidelity Ledger.</aside>',
              '',
              '```bash',
              'if [[ -f docs/Launch.md ]]; then echo "kept code intact"; fi',
              '```',
            ].join('\n')
          ),
          path: 'Product Roadmap 11111111111111111111111111111111.md',
        },
        {
          bytes: ENC.encode(
            [
              '# Launch Checklist',
              '',
              '- [x] Rewrite Notion 32-hex links to `[[wikilinks]]`',
              '- [ ] Rotate staging key `AKIAIOSFODNN7EXAMPLE` (triggers CloudSafe `private: true`)',
              '',
              'Back to [Product Roadmap](Product%20Roadmap%2011111111111111111111111111111111.md).',
            ].join('\n')
          ),
          path: 'Launch Checklist 22222222222222222222222222222222.md',
        },
        {
          bytes: ENC.encode(
            [
              'Account,ARR,Phone,Owner,Notes',
              'Northwind,48000,+1 555 0142,@maya,Ready for rollout',
              "Contoso,-1200,+1 555 0199,@liam,=CMD|' /C calc'!A0",
            ].join('\n')
          ),
          path: 'Customer Pipeline 33333333333333333333333333333333.csv',
        },
      ]);
      const outerZip = buildDeterministicZipArchive([
        { bytes: innerZip, path: 'ExportPart-1.zip' },
        { bytes: ENC.encode('mac'), path: '__MACOSX/._ExportPart-1.zip' },
      ]);
      return {
        bytes: outerZip,
        filename: 'notion-workspace-export.zip',
        kind: 'zip',
        sourceHint: 'notion',
      };
    },
  },
  {
    description:
      'Obsidian vault with [[wikilinks]], TOML private frontmatter preservation, .obsidian skip, and private asset isolation.',
    id: 'obsidian',
    label: 'Obsidian Vault',
    makeInput: () => ({
      entries: [
        {
          path: 'Architecture.md',
          text: [
            '---',
            'title: "Architecture Overview"',
            'tags: ["platform", "local-first"]',
            '---',
            '',
            'See [[Security Policy]] and embed ![[diagram.png]].',
          ].join('\n'),
        },
        {
          path: 'Security Policy.md',
          text: [
            '+++',
            'private = true',
            'title = "Security Policy"',
            '+++',
            '',
            'Internal key rotation runbook with ![[diagram.png]].',
          ].join('\n'),
        },
        {
          bytes: new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
          ]),
          path: 'diagram.png',
        },
        { path: '.obsidian/workspace.json', text: '{"main":{}}' },
      ],
      kind: 'entries',
      sourceHint: 'obsidian',
    }),
  },
  {
    description:
      'Logseq graph with Work___Roadmap namespaces, property:: frontmatter, TODO/DONE tasks, and ((uuid)) block refs.',
    id: 'logseq',
    label: 'Logseq Graph',
    makeInput: () => ({
      entries: [
        {
          path: 'pages/Work___Roadmap.md',
          text: [
            'tags:: [[product]], [[q4]]',
            'owner:: Engineering',
            '- TODO Ship batch migrator',
            '  id:: 11111111-2222-3333-4444-555555555555',
            '- DONE Audit CloudSafe frontmatter',
          ].join('\n'),
        },
        {
          path: 'journals/2026_12_04.md',
          text: [
            '- Reviewed [[Work/Roadmap]] priority: ((11111111-2222-3333-4444-555555555555))',
            '- Missing ref: ((99999999-2222-3333-4444-555555555555))',
          ].join('\n'),
        },
      ],
      kind: 'entries',
      sourceHint: 'logseq',
    }),
  },
  {
    description:
      'Evernote .enex with outer/inner DTDs, base64 <resource> MD5 binding, <en-todo>, <en-crypt> loss, and XSS strip.',
    id: 'enex',
    label: 'Evernote .enex',
    makeInput: () => {
      const pngBytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const md5 = md5HexSync(pngBytes);
      return {
        entries: [
          {
            path: 'research-notebook.enex',
            text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export4.dtd">
<en-export>
  <note>
    <title>Field Research &amp; Notes</title>
    <tag>research</tag>
    <content><![CDATA[<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">
<en-note>
  <div>Summary &mdash; verified local archive import.</div>
  <en-todo checked="true"/>Verify attachment MD5 binding
  <en-media type="image/png" hash="${md5}"/>
  <en-crypt>encrypted-snippet</en-crypt>
  <script>alert("blocked")</script>
</en-note>]]></content>
    <resource>
      <data encoding="base64">iVBORw0K\r\nGgo=</data>
      <mime>image/png</mime>
      <resource-attributes><file-name>whiteboard.png</file-name></resource-attributes>
    </resource>
  </note>
</en-export>`,
          },
        ],
        kind: 'entries',
        sourceHint: 'enex',
      };
    },
  },
  {
    description:
      'Confluence HTML/storage export with warning callout macro, unsupported Gliffy macro ledger entry, and XSS strip.',
    id: 'confluence',
    label: 'Confluence Space',
    makeInput: () => ({
      entries: [
        {
          path: 'Platform_Spec_401.html',
          text: '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Platform Spec</title></head><body><h1>Platform Spec</h1><br><p>See <a href="Runbook_402.html">Runbook</a> or <a href="&#106;avascript:alert(1)">unsafe link</a>.</p><ac:structured-macro ac:name="warning"><ac:rich-text-body>Rotate tokens before cutover.</ac:rich-text-body></ac:structured-macro><ac:structured-macro ac:name="gliffy"></ac:structured-macro></body></html>',
        },
        {
          path: 'Runbook_402.html',
          text: '<!DOCTYPE html><html><head><title>Runbook</title></head><body><h1>Runbook</h1><p>Zero-downtime migration checklist.</p></body></html>',
        },
      ],
      kind: 'entries',
      sourceHint: 'confluence',
    }),
  },
  {
    description:
      '.docx folder batch with WordprocessingML table -> Records, external template injection block, VBA quarantine, and split-run SSN DLP.',
    id: 'docx',
    label: '.docx Folder',
    makeInput: () => ({
      entries: [
        { bytes: buildSampleDocxBytes(), path: 'Vendor-Onboarding.docx' },
      ],
      kind: 'entries',
      sourceHint: 'docx',
    }),
  },
];
