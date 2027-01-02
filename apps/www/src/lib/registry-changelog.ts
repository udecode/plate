import fs from 'node:fs';
import path from 'node:path';

export type RegistryChangelogDiagnostic = {
  code: string;
  message?: string;
  severity: 'warning';
};

export type RegistryChangelogRelease = {
  status: 'latest' | 'released' | 'unresolved';
  changelogUrl?: string;
  packageTag?: string;
  requiresPlate?: string | null;
  source?: string;
  tag?: string;
  url?: string | null;
  versionPackagePullRequest?: {
    number: number;
    url: string | null;
  };
};

export type RegistryChangelogTarget = {
  name: string;
  definitionFiles: string[];
  diagnostics: RegistryChangelogDiagnostic[];
  files: string[];
};

export type RegistryChangelogEntry = {
  id: string;
  kind: string;
  summary: string;
  details: string[];
  migrationNotes: string[];
  source: {
    legacyRelease: {
      date: string;
      entry: string;
      section: string | null;
    };
    line: number;
    row: number;
  };
  targets: string[];
};

export type RegistryChangelogEvent = {
  schemaVersion: 1;
  id: string;
  status: 'draft';
  source: {
    kind: 'entry-mdx' | 'legacy-mdx';
    path: string;
  };
  change: {
    commits: Array<{
      committedAt: string;
      date: string;
      sha: string;
      shortSha: string;
      subject: string;
      url: string;
    }>;
    date: string;
    pullRequest?: {
      mergedAt?: string;
      number: number;
      state: string;
      title: string;
      url: string;
    };
    type: 'pull_request' | 'commit' | 'source';
  };
  diagnostics: RegistryChangelogDiagnostic[];
  entries: RegistryChangelogEntry[];
  kind: string;
  release: RegistryChangelogRelease;
  summary: string;
  targets: RegistryChangelogTarget[];
};

export type RegistryChangelogIndex = {
  schemaVersion: 1;
  events: Array<{
    id: string;
    href: string;
    status: RegistryChangelogEvent['status'];
    kind: string;
    summary: string;
    change: RegistryChangelogEvent['change'];
    diagnostics: Array<Pick<RegistryChangelogDiagnostic, 'code' | 'severity'>>;
    entries: number;
    release: RegistryChangelogRelease;
    targets: string[];
  }>;
};

export type RegistryChangelogComponents = {
  schemaVersion: 1;
  components: Record<string, string[]>;
};

const registryChangelogDirCandidates = [
  path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'src/registry/changelog'
  ),
  path.join(
    /* turbopackIgnore: true */
    process.cwd(),
    'apps/www/src/registry/changelog'
  ),
];

function getRegistryChangelogDir() {
  const directory = registryChangelogDirCandidates.find((candidate) =>
    fs.existsSync(candidate)
  );

  if (!directory) {
    throw new Error('Could not find registry changelog directory.');
  }

  return directory;
}

function readRegistryChangelogJson(fileName: string): unknown {
  return JSON.parse(
    fs.readFileSync(
      /* turbopackIgnore: true */
      path.join(getRegistryChangelogDir(), fileName),
      'utf-8'
    )
  );
}

const AGGREGATE_FILE_NAMES = new Set(['components.json', 'index.json']);

function deriveRegistryChangelogAggregates(directory: string): {
  components: RegistryChangelogComponents;
  index: RegistryChangelogIndex;
} {
  const eventFiles = fs
    .readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith('.json') &&
        !AGGREGATE_FILE_NAMES.has(entry.name)
    )
    .map((entry) => entry.name)
    .sort();

  const events = eventFiles
    .map(
      (fileName) =>
        JSON.parse(
          fs.readFileSync(
            /* turbopackIgnore: true */
            path.join(directory, fileName),
            'utf-8'
          )
        ) as RegistryChangelogEvent
    )
    .sort((a, b) => b.change.date.localeCompare(a.change.date));

  const index: RegistryChangelogIndex = {
    schemaVersion: 1,
    events: events.map((event) => ({
      change: event.change,
      diagnostics: event.diagnostics.map(({ code, severity }) => ({
        code,
        severity,
      })),
      entries: event.entries.length,
      href: `/registry/changelog/${event.id}.json`,
      id: event.id,
      kind: event.kind,
      release: event.release,
      status: event.status,
      summary: event.summary,
      targets: event.targets.map((target) => target.name),
    })),
  };

  const components: RegistryChangelogComponents = {
    components: {},
    schemaVersion: 1,
  };

  for (const event of events) {
    for (const target of event.targets) {
      components.components[target.name] ??= [];
      components.components[target.name].push(event.id);
    }
  }

  return { components, index };
}

let cachedIndex: RegistryChangelogIndex | null = null;
let cachedEventIds: Set<string> | null = null;
let cachedComponents: RegistryChangelogComponents | null = null;

export function getRegistryChangelogIndex() {
  if (!cachedIndex) {
    const directory = getRegistryChangelogDir();
    const indexPath = path.join(directory, 'index.json');
    if (fs.existsSync(indexPath)) {
      cachedIndex = JSON.parse(
        fs.readFileSync(
          /* turbopackIgnore: true */
          indexPath,
          'utf-8'
        )
      ) as RegistryChangelogIndex;
    } else {
      const derived = deriveRegistryChangelogAggregates(directory);
      cachedIndex = derived.index;
      cachedComponents ??= derived.components;
    }
  }

  return cachedIndex;
}

export function getRegistryChangelogComponents() {
  if (!cachedComponents) {
    const directory = getRegistryChangelogDir();
    const componentsPath = path.join(directory, 'components.json');
    if (fs.existsSync(componentsPath)) {
      cachedComponents = JSON.parse(
        fs.readFileSync(
          /* turbopackIgnore: true */
          componentsPath,
          'utf-8'
        )
      ) as RegistryChangelogComponents;
    } else {
      const derived = deriveRegistryChangelogAggregates(directory);
      cachedComponents = derived.components;
      cachedIndex ??= derived.index;
    }
  }

  return cachedComponents;
}

export function getRegistryChangelogEvent(id: string) {
  const eventId = id.endsWith('.json') ? id.slice(0, -'.json'.length) : id;

  cachedEventIds ??= new Set(
    getRegistryChangelogIndex().events.map((event) => event.id)
  );

  if (!cachedEventIds.has(eventId)) {
    return null;
  }

  return readRegistryChangelogJson(`${eventId}.json`) as RegistryChangelogEvent;
}
