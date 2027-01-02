import {
  type LossFidelityEntry,
  type MigratedRecordCell,
  type MigrationDlpDetector,
  type MigrationReport,
  type QuarantineFinding,
  scanMigrationDlpMatches,
} from 'platejs/labs/workspace/migrator';

export type WorkspaceMigratorReviewItem = Readonly<{
  description: string;
  id: string;
  /** Text to highlight on the target page, or `null` when nothing is left there. */
  match: string | null;
  /** Page or database to open, or `null` when the source was not imported. */
  targetPath: string | null;
  title: string;
  tone: 'blocked' | 'check';
}>;

const DETECTOR_LABELS: Readonly<Record<MigrationDlpDetector, string>> = {
  'api-token': 'API token',
  'aws-key': 'AWS key',
  'credit-card': 'Card number',
  email: 'Email address',
  iban: 'Bank account number',
  'private-key': 'Private key',
  ssn: 'Tax ID',
};

const MACRO_CODE_PREFIX = 'confluence-unsupported-macro:';

/** Read from `report.linkGraph`, which names the page and target directly. */
const LINK_CODES: ReadonlySet<string> = new Set([
  'migration-ambiguous-wikilink',
  'migration-broken-relative-link',
  'migration-broken-wikilink',
]);

export const LIST_FORMAT = new Intl.ListFormat('en');

export const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

/** A formula cell the migrator prefixed with `'` so spreadsheets read it as text. */
export const isNeutralizedCell = (cell: MigratedRecordCell): cell is string =>
  typeof cell === 'string' && /^'[=+\-@\t\r＋－＝＠]/u.test(cell);

const fileName = (path: string) =>
  (path.split('#')[0] ?? path).split('/').pop() ?? path;

const decodeTarget = (target: string) => {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
};

/** Findings name a source file, so match it back to the page that holds `match`. */
const findPage = (
  report: MigrationReport,
  sourcePath: string,
  match: string | null
) => {
  const pages = report.documents.filter(
    (doc) =>
      doc.sourcePath === sourcePath ||
      doc.sourcePath.startsWith(`${sourcePath}#note-`)
  );
  if (match !== null) return pages.find((doc) => doc.body.includes(match));

  return pages.length === 1 ? pages[0] : undefined;
};

const findCell = (
  report: MigrationReport,
  basePath: string | undefined,
  test: (cell: string) => boolean
) => {
  const record = report.records.find((item) => item.basePath === basePath);
  if (!record) return null;

  for (const row of record.rows) {
    for (const cell of Object.values(row.cells)) {
      if (typeof cell === 'string' && test(cell)) return { cell, record, row };
    }
  }

  return null;
};

const linkItems = (
  report: MigrationReport
): readonly WorkspaceMigratorReviewItem[] => {
  const pageTitle = (path: string) =>
    report.documents.find((doc) => doc.vaultPath === path)?.title ??
    fileName(path);

  return [
    ...report.linkGraph.broken.map(({ fromDoc, target }) => ({
      description: `"${fileName(decodeTarget(target))}" isn't in this export, so the link has nowhere to go.`,
      id: `broken:${fromDoc}:${target}`,
      match: target,
      targetPath: fromDoc,
      title: `Broken link in ${pageTitle(fromDoc)}`,
      tone: 'check' as const,
    })),
    ...report.linkGraph.ambiguous.map(({ candidates, fromDoc, target }) => ({
      description: `"${fileName(decodeTarget(target))}" matches ${candidates.length} pages. Pick the right one.`,
      id: `ambiguous:${fromDoc}:${target}`,
      match: target,
      targetPath: fromDoc,
      title: `Unclear link in ${pageTitle(fromDoc)}`,
      tone: 'check' as const,
    })),
  ];
};

const sensitiveDataItem = (
  report: MigrationReport,
  finding: QuarantineFinding,
  detector: MigrationDlpDetector
): WorkspaceMigratorReviewItem => {
  const label = DETECTOR_LABELS[detector];
  const id = `${finding.code}:${detector}:${finding.targetPath}`;
  const page = report.documents.find(
    (doc) => doc.vaultPath === finding.targetPath
  );
  if (page) {
    const hit = scanMigrationDlpMatches(page.body, [detector])[0];
    return {
      description: 'Page kept private so it never syncs to cloud.',
      id,
      match: hit ? page.body.slice(hit.start, hit.end) : null,
      targetPath: page.vaultPath,
      title: `${label} found in ${page.title}`,
      tone: 'blocked',
    };
  }

  const found = findCell(
    report,
    finding.targetPath,
    (cell) => scanMigrationDlpMatches(cell, [detector]).length > 0
  );
  if (found) {
    return {
      description: 'Database kept private so it never syncs to cloud.',
      id,
      match: found.cell,
      targetPath: found.record.basePath,
      title: `${label} found in ${found.record.name}`,
      tone: 'blocked',
    };
  }

  return {
    description: 'File kept private so it never syncs to cloud.',
    id,
    match: null,
    targetPath: null,
    title: `${label} found in ${fileName(finding.sourcePath)}`,
    tone: 'blocked',
  };
};

const quarantineItem = (
  report: MigrationReport,
  finding: QuarantineFinding
): WorkspaceMigratorReviewItem => {
  if (finding.detector) {
    return sensitiveDataItem(report, finding, finding.detector);
  }

  if (finding.category === 'csv-injection') {
    const found = findCell(report, finding.targetPath, isNeutralizedCell);
    return {
      description: found
        ? `${finding.count === 1 ? `One cell in ${found.row.title}` : `${finding.count} cells starting in ${found.row.title}`} could run a command when opened in Excel. Saved as plain text.`
        : 'A cell could run a command when opened in Excel. Saved as plain text.',
      id: `${finding.code}:${finding.sourcePath}`,
      match: found?.cell ?? null,
      targetPath: found?.record.basePath ?? null,
      title: `Spreadsheet formula blocked in ${found?.record.name ?? fileName(finding.sourcePath)}`,
      tone: 'blocked',
    };
  }

  const page = findPage(report, finding.sourcePath, null);
  const name = page?.title ?? fileName(finding.sourcePath);
  const base = {
    id: `${finding.code}:${finding.sourcePath}`,
    match: null,
    targetPath: page?.vaultPath ?? null,
    tone: 'blocked' as const,
  };

  switch (finding.category) {
    case 'macro-vba': {
      return {
        ...base,
        description:
          'The Word file carried a macro. Only its text came across.',
        title: `Macro removed from ${name}`,
      };
    }
    case 'ssrf': {
      return finding.code.startsWith('docx-')
        ? {
            ...base,
            description:
              'The file loaded a template from another server. That link was removed.',
            title: `External template blocked in ${name}`,
          }
        : {
            ...base,
            description:
              'A link pointed inside a private network. Its text was kept.',
            title: `Private network link removed from ${name}`,
          };
    }
    case 'xss': {
      return {
        ...base,
        description: `Removed ${finding.count === 1 ? 'a script or unsafe link' : `${finding.count} scripts or unsafe links`}. The rest of the page is unchanged.`,
        title: `Script removed from ${name}`,
      };
    }
    default: {
      return {
        ...base,
        description: 'This part of the export could not be imported safely.',
        title: `Unsafe content blocked in ${name}`,
      };
    }
  }
};

const lossItem = (
  report: MigrationReport,
  entry: LossFidelityEntry
): WorkspaceMigratorReviewItem | null => {
  const describe = (
    title: (name: string) => string,
    description: string,
    match: string | null = null
  ) => {
    const page = findPage(report, entry.sourcePath, match);
    return {
      description,
      id: `${entry.code}:${entry.sourcePath}:${entry.detail}`,
      match,
      targetPath: page?.vaultPath ?? null,
      title: title(page?.title ?? fileName(entry.sourcePath)),
      tone: 'check' as const,
    };
  };

  if (entry.code.startsWith(MACRO_CODE_PREFIX)) {
    const macro = entry.code.slice(MACRO_CODE_PREFIX.length);
    const name = macro.charAt(0).toUpperCase() + macro.slice(1);
    return describe(
      (page) => `Unsupported ${name} macro in ${page}`,
      `${name} content only works in Confluence, so it was left out.`
    );
  }

  switch (entry.code) {
    case 'docx-missing-main-document': {
      return describe(
        (name) => `Couldn't read ${name}`,
        'The Word file has no readable text, so it was left out.'
      );
    }
    case 'enex-asset-too-large':
    case 'migration-asset-exceeds-limit': {
      return describe(
        (name) => `Large attachment skipped in ${name}`,
        'It is over the 4 MB limit for one file.'
      );
    }
    case 'enex-encrypted-span-loss': {
      return describe(
        (name) => `Encrypted note skipped in ${name}`,
        "Evernote locked this text with a passphrase, so it can't be read here.",
        '[encrypted-evernote-span]'
      );
    }
    case 'enex-invalid-resource-base64':
    case 'enex-unmatched-media-hash': {
      return describe(
        (name) => `Attachment missing from ${name}`,
        'The export mentions a file it does not contain.'
      );
    }
    case 'logseq-unresolved-block-ref': {
      return describe(
        (name) => `Missing block reference in ${name}`,
        "The block it points to isn't in this graph.",
        '[unresolved-block:'
      );
    }
    case 'migration-max-docs-truncated': {
      return describe(
        () => 'Some pages were left out',
        'This export has more pages than one import can hold.'
      );
    }
    case 'notion-callout-or-synced-block': {
      // The migrator reports clean callouts under the same code.
      return findPage(report, entry.sourcePath, '[Synced Block]')
        ? describe(
            (name) => `Synced block copied in ${name}`,
            "It is now plain text and won't follow edits to the original.",
            '[Synced Block]'
          )
        : null;
    }
    default: {
      return describe((name) => `Check ${name}`, entry.detail);
    }
  }
};

/** Turns a migration report into the short list a person should look at. */
export const getReviewItems = (
  report: MigrationReport
): readonly WorkspaceMigratorReviewItem[] => {
  const items = [
    ...report.quarantine.map((finding) => quarantineItem(report, finding)),
    ...linkItems(report),
    ...report.ledger
      .filter(
        ({ code, severity }) =>
          !LINK_CODES.has(code) &&
          (severity === 'loss' || severity === 'warning')
      )
      .map((entry) => lossItem(report, entry)),
  ].filter((item) => item !== null);

  return [...new Map(items.map((item) => [item.id, item])).values()];
};

/** Names the app and system files the migrator left behind, if any. */
export const getSkippedNote = (report: MigrationReport) => {
  const count = (...codes: readonly string[]) =>
    report.ledger.filter(({ code }) => codes.includes(code)).length;
  const settings = count(
    'logseq-config-skipped',
    'obsidian-control-dir-skipped'
  );
  const duplicates = count('notion-duplicate-all-csv-skipped');
  const parts = [
    ...(count('migration-os-junk-skipped') > 0 ? ['macOS system files'] : []),
    ...(settings > 0 ? [plural(settings, 'app settings file')] : []),
    ...(duplicates > 0 ? [plural(duplicates, 'duplicate CSV file')] : []),
  ];

  return parts.length > 0 ? `Skipped ${LIST_FORMAT.format(parts)}.` : null;
};
