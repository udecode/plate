import fs from 'node:fs';
import path from 'node:path';

import {
  PAGE_LOAD_REPORT,
  type PageLoadReport,
  PREVIEW_ONLY_ICON_PACKAGES,
} from './page-load.ts';

export const ANALYZE_DATA_DIR = 'diagnostics/analyze/data';
export const OWNER_WEBPACK_PREFIX = 'app/(view)/create-preview/';
export const OWNER_TURBOPACK_ROUTE = '/create-preview';
export const STYLE_CSS = /\.style-[a-z]+ \.cn-/;
export const MAX_STYLE_CSS_BYTES = 400_000;
export const MAX_CREATE_INITIAL_JS_BYTES = 3_000_000;
export const MAX_PREVIEW_INITIAL_JS_BYTES = 1_200_000;
export const MAX_BOOK_DEMO_INITIAL_JS_BYTES = 3_500_000;

const CLIENT_OUTPUT_PREFIX = '[client-fs]/_next/';
const PREVIEW_TREES = '/src/__registry__/create-preview/';
const SCRIPT_SRC = /src="\/_next\/(static\/chunks\/[^"]+)"/g;

type AnalyzeSource = {
  parent_source_index: number | null;
  path: string;
};

type AnalyzeOutputFile = {
  filename: string;
};

type AnalyzeChunkPart = {
  output_file_index: number;
  source_index: number;
};

type AnalyzeRouteHeader = {
  chunk_parts: AnalyzeChunkPart[];
  output_files: AnalyzeOutputFile[];
  schema_version: number;
  sources: AnalyzeSource[];
};

type RouteSummary = {
  route: string;
};

export type PackageRoots = ReadonlyArray<readonly [name: string, root: string]>;

export type EvaluatePageLoadOptions = {
  appRoot: string;
  distDir: string;
  packageRoots?: PackageRoots;
  repoRoot?: string;
};

export type EvaluatePageLoadResult = {
  entryCount: number;
  errors: string[];
  exitCode: 0 | 1 | 2;
  logs: string[];
  source: 'missing' | 'turbopack' | 'webpack';
};

export function isOwnerEntry(name: string): boolean {
  return (
    name === OWNER_TURBOPACK_ROUTE || name.startsWith(OWNER_WEBPACK_PREFIX)
  );
}

function readAnalyzeHeader(filePath: string): AnalyzeRouteHeader {
  const data = fs.readFileSync(filePath);
  let headerLength = 0;
  try {
    headerLength = data.readUInt32BE(0);
  } catch {
    headerLength = 0;
  }

  if (headerLength === 0 || headerLength > data.length - 4) {
    throw new Error(`Invalid analyzer header length: ${filePath}`);
  }

  const header = JSON.parse(
    data.toString('utf-8', 4, 4 + headerLength)
  ) as Partial<AnalyzeRouteHeader>;

  if (
    header.schema_version !== 1 ||
    !Array.isArray(header.sources) ||
    !Array.isArray(header.output_files) ||
    !Array.isArray(header.chunk_parts)
  ) {
    throw new Error(`Unsupported or invalid analyzer header: ${filePath}`);
  }

  return header as AnalyzeRouteHeader;
}

function resolveSourcePaths(sources: AnalyzeSource[]): string[] {
  const resolved = new Array<string | undefined>(sources.length);

  const visit = (index: number, stack: Set<number>): string => {
    const cached = resolved[index];
    if (cached !== undefined) return cached;
    if (index < 0 || index >= sources.length || stack.has(index)) {
      throw new Error(`Invalid analyzer source index: ${index}`);
    }

    stack.add(index);
    const source = sources[index];
    const fullPath =
      source.parent_source_index === null
        ? source.path
        : `${visit(source.parent_source_index, stack)}${source.path}`;
    stack.delete(index);
    resolved[index] = fullPath;

    return fullPath;
  };

  return sources.map((_, index) => visit(index, new Set()));
}

function resolveRouteAnalyzeFile(dataDir: string, route: string): string {
  if (
    !route.startsWith('/') ||
    route.includes('\\') ||
    route.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error(`Invalid analyzer route: ${route}`);
  }

  return route === '/'
    ? path.join(dataDir, 'analyze.data')
    : path.join(dataDir, route.slice(1), 'analyze.data');
}

export function resolvePreviewPackageRoots(
  appRoot: string,
  repoRoot = path.resolve(appRoot, '../..')
): PackageRoots {
  const realRepoRoot = fs.realpathSync(repoRoot);

  return PREVIEW_ONLY_ICON_PACKAGES.map((name) => {
    const realPkgDir = fs.realpathSync(
      path.join(appRoot, 'node_modules', name)
    );
    const rel = path
      .relative(realRepoRoot, realPkgDir)
      .split(path.sep)
      .join('/');

    return [name, `[project]/${rel}/`] as const;
  });
}

export function readTurbopackPageLoadReport(
  distDir: string,
  options: {
    appRoot: string;
    packageRoots?: PackageRoots;
    repoRoot?: string;
  }
): PageLoadReport | null {
  const dataDir = path.join(distDir, ANALYZE_DATA_DIR);
  const summariesFile = path.join(dataDir, 'route-summaries.json');

  if (!fs.existsSync(summariesFile)) {
    return null;
  }

  const summaries = JSON.parse(
    fs.readFileSync(summariesFile, 'utf-8')
  ) as unknown;

  if (!Array.isArray(summaries) || summaries.length === 0) {
    throw new Error(`Empty or invalid route summaries: ${summariesFile}`);
  }

  const roots =
    options.packageRoots ??
    resolvePreviewPackageRoots(options.appRoot, options.repoRoot);
  const report: PageLoadReport = {};

  for (const item of summaries as RouteSummary[]) {
    const route = item?.route;
    if (typeof route !== 'string') {
      throw new Error(`Missing route in ${summariesFile}`);
    }

    const analyzeFile = resolveRouteAnalyzeFile(dataDir, route);
    if (!fs.existsSync(analyzeFile)) {
      throw new Error(`Missing analyzer route data: ${analyzeFile}`);
    }

    const header = readAnalyzeHeader(analyzeFile);
    const clientOutputIndices = new Set<number>();
    const css = new Set<string>();

    for (const [i, outputFile] of header.output_files.entries()) {
      const filename = outputFile?.filename ?? '';
      if (!filename.startsWith(CLIENT_OUTPUT_PREFIX)) continue;

      clientOutputIndices.add(i);
      const relFile = filename.slice(CLIENT_OUTPUT_PREFIX.length);
      if (relFile.endsWith('.css')) css.add(relFile);
    }

    const sourcePaths = resolveSourcePaths(header.sources);
    const trees = new Set<string>();
    const icons = new Map<string, Set<string>>();

    for (const part of header.chunk_parts) {
      if (!clientOutputIndices.has(part.output_file_index)) continue;

      const sourcePath = sourcePaths[part.source_index] ?? '';
      if (sourcePath.includes(PREVIEW_TREES)) {
        trees.add(sourcePath);
      }

      for (const [pkg, root] of roots) {
        if (sourcePath.startsWith(root)) {
          icons.set(pkg, (icons.get(pkg) ?? new Set()).add(sourcePath));
        }
      }
    }

    report[route] = {
      css: [...css],
      icons: Object.fromEntries(
        [...icons].map(([owner, modules]) => [owner, modules.size])
      ),
      trees: trees.size,
    };
  }

  return report;
}

function checkStaticRouteBudget(
  distDir: string,
  route: string,
  maxJsBytes: number,
  budgetErrors: string[]
): void {
  const htmlPath = path.join(distDir, 'server/app', `${route}.html`);
  const metaPath = path.join(distDir, 'server/app', `${route}.meta`);

  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
      postponed?: string;
    };

    if (meta.postponed) {
      budgetErrors.push(
        `/${route} fell back to Partial Prerender (postponed in ${route}.meta), which stalls SSR and causes /create iframe double-loads; keep /${route} static.`
      );
    }
  }

  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, 'utf-8');
    const scripts = new Set<string>();

    for (const match of html.matchAll(SCRIPT_SRC)) {
      scripts.add(match[1]);
    }

    let totalBytes = 0;

    for (const script of scripts) {
      const fullPath = path.join(distDir, script);

      if (fs.existsSync(fullPath)) {
        totalBytes += fs.statSync(fullPath).size;
      }
    }

    if (totalBytes > maxJsBytes) {
      budgetErrors.push(
        `/${route} initial HTML references ${totalBytes} bytes of JS across ${scripts.size} chunks (max ${maxJsBytes}); check for root-layout leaks (such as platejs/react in providers.tsx).`
      );
    }
  }
}

export function evaluatePageLoad(
  options: EvaluatePageLoadOptions
): EvaluatePageLoadResult {
  const { appRoot, distDir, packageRoots, repoRoot } = options;
  const logs: string[] = [];
  const errors: string[] = [];

  let report: PageLoadReport | null = null;
  let source: EvaluatePageLoadResult['source'] = 'missing';

  const summariesFile = path.join(
    distDir,
    ANALYZE_DATA_DIR,
    'route-summaries.json'
  );
  const reportFile = path.join(distDir, PAGE_LOAD_REPORT);
  const hasTurbopack = fs.existsSync(summariesFile);
  const hasWebpack = fs.existsSync(reportFile);
  const preferWebpack =
    hasWebpack &&
    (!hasTurbopack ||
      fs.statSync(reportFile).mtimeMs > fs.statSync(summariesFile).mtimeMs);

  if (preferWebpack) {
    report = JSON.parse(fs.readFileSync(reportFile, 'utf-8')) as PageLoadReport;
    source = 'webpack';
  } else if (hasTurbopack) {
    report = readTurbopackPageLoadReport(distDir, {
      appRoot,
      packageRoots,
      repoRoot,
    });
    source = 'turbopack';
  }

  if (!report) {
    errors.push(
      `Neither ${path.join(distDir, ANALYZE_DATA_DIR, 'route-summaries.json')} nor ${path.join(distDir, PAGE_LOAD_REPORT)} exists. Run a production build of www with PLATE_WWW_ANALYZE=1 (Turbopack) or PLATE_WWW_WEBPACK=1 (Webpack) first.`
    );

    return { entryCount: 0, errors, exitCode: 2, logs, source };
  }

  const styled = new Map<string, boolean>();
  const isStyleCss = (file: string) => {
    const cached = styled.get(file);
    if (cached !== undefined) return cached;

    const fullPath = path.join(distDir, file);
    const result =
      fs.existsSync(fullPath) &&
      STYLE_CSS.test(fs.readFileSync(fullPath, 'utf-8'));
    styled.set(file, result);

    return result;
  };

  const entries = Object.entries(report).map(([name, entry]) => ({
    ...entry,
    name,
    styleCss: entry.css.filter(isStyleCss),
  }));
  const owners = entries.filter((entry) => isOwnerEntry(entry.name));

  for (const entry of owners) {
    logs.push(
      `${entry.name}: ${entry.styleCss.length} style CSS files, ${entry.trees} tree modules, icon modules ${JSON.stringify(entry.icons)}`
    );
  }

  if (
    !owners.some(
      (entry) =>
        entry.styleCss.length > 0 &&
        entry.trees > 0 &&
        PREVIEW_ONLY_ICON_PACKAGES.every((name) => entry.icons[name])
    )
  ) {
    errors.push(
      `No /create-preview entry loads style CSS, a tree module and a module of each of ${PREVIEW_ONLY_ICON_PACKAGES.join(', ')}, so the report cannot judge the other pages.`
    );

    return {
      entryCount: entries.length,
      errors,
      exitCode: 2,
      logs,
      source,
    };
  }

  const violations = entries.filter(
    (entry) =>
      !isOwnerEntry(entry.name) &&
      (entry.styleCss.length > 0 ||
        entry.trees > 0 ||
        Object.keys(entry.icons).length > 0)
  );

  for (const entry of violations) {
    errors.push(
      `${entry.name} loads ${entry.styleCss.length} style CSS files (${entry.styleCss.join(', ')}), ${entry.trees} tree modules and icon modules ${JSON.stringify(entry.icons)}`
    );
  }

  if (violations.length > 0) {
    errors.push(
      `${violations.length} pages besides /create-preview load the create preview's trees, style CSS or icon packages. Import them only under ${OWNER_WEBPACK_PREFIX}.`
    );

    return {
      entryCount: entries.length,
      errors,
      exitCode: 1,
      logs,
      source,
    };
  }

  const budgetErrors: string[] = [];

  for (const entry of owners) {
    for (const file of entry.styleCss) {
      const bytes = fs.statSync(path.join(distDir, file)).size;

      if (bytes > MAX_STYLE_CSS_BYTES) {
        budgetErrors.push(
          `${entry.name} style CSS ${file} is ${bytes} bytes (max ${MAX_STYLE_CSS_BYTES}); keep each preset style split into its own lazy stylesheet.`
        );
      }
    }
  }

  checkStaticRouteBudget(
    distDir,
    'create',
    MAX_CREATE_INITIAL_JS_BYTES,
    budgetErrors
  );
  checkStaticRouteBudget(
    distDir,
    'create-preview',
    MAX_PREVIEW_INITIAL_JS_BYTES,
    budgetErrors
  );
  checkStaticRouteBudget(
    distDir,
    'view/book-demo',
    MAX_BOOK_DEMO_INITIAL_JS_BYTES,
    budgetErrors
  );

  if (budgetErrors.length > 0) {
    errors.push(...budgetErrors);

    return {
      entryCount: entries.length,
      errors,
      exitCode: 1,
      logs,
      source,
    };
  }

  logs.push(
    `${entries.length} client entries checked (${source}): only /create-preview loads the create preview's trees, style CSS and icon packages, and /create + /create-preview stay within load budgets.`
  );

  return {
    entryCount: entries.length,
    errors,
    exitCode: 0,
    logs,
    source,
  };
}
