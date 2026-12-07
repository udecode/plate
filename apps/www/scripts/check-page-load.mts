import fs from 'node:fs';
import path from 'node:path';

import {
  PAGE_LOAD_REPORT,
  type PageLoadReport,
  PREVIEW_ONLY_ICON_PACKAGES,
} from './page-load.ts';

const OWNER = 'app/(view)/create-preview/';
const STYLE_CSS = /\.style-[a-z]+ \.cn-/;
const MAX_STYLE_CSS_BYTES = 400_000;
const MAX_CREATE_INITIAL_JS_BYTES = 3_000_000;
const MAX_PREVIEW_INITIAL_JS_BYTES = 1_200_000;
const SCRIPT_SRC = /src="\/_next\/(static\/chunks\/[^"]+)"/g;

const distDir = path.join(
  import.meta.dirname,
  '..',
  process.argv[2] ?? '.next'
);
const reportFile = path.join(distDir, PAGE_LOAD_REPORT);

if (!fs.existsSync(reportFile)) {
  console.error(
    `${reportFile} is missing. Run a production webpack build of www first.`
  );
  process.exit(2);
}

const report: PageLoadReport = JSON.parse(fs.readFileSync(reportFile, 'utf-8'));
const styled = new Map<string, boolean>();
const isStyleCss = (file: string) => {
  if (!styled.has(file)) {
    styled.set(
      file,
      STYLE_CSS.test(fs.readFileSync(path.join(distDir, file), 'utf-8'))
    );
  }

  return styled.get(file);
};
const entries = Object.entries(report).map(([name, entry]) => ({
  ...entry,
  name,
  styleCss: entry.css.filter(isStyleCss),
}));
const owners = entries.filter((entry) => entry.name.startsWith(OWNER));

for (const entry of owners) {
  console.log(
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
  console.error(
    `No ${OWNER} entry loads style CSS, a tree module and a module of each of ${PREVIEW_ONLY_ICON_PACKAGES.join(', ')}, so the report cannot judge the other pages.`
  );
  process.exit(2);
}

const violations = entries.filter(
  (entry) =>
    !entry.name.startsWith(OWNER) &&
    (entry.styleCss.length > 0 ||
      entry.trees > 0 ||
      Object.keys(entry.icons).length > 0)
);

for (const entry of violations) {
  console.error(
    `${entry.name} loads ${entry.styleCss.length} style CSS files (${entry.styleCss.join(', ')}), ${entry.trees} tree modules and icon modules ${JSON.stringify(entry.icons)}`
  );
}
if (violations.length > 0) {
  console.error(
    `${violations.length} pages besides /create-preview load the create preview's trees, style CSS or icon packages. Import them only under ${OWNER}.`
  );
  process.exit(1);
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

const checkStaticRouteBudget = (route: string, maxJsBytes: number) => {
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
};

checkStaticRouteBudget('create', MAX_CREATE_INITIAL_JS_BYTES);
checkStaticRouteBudget('create-preview', MAX_PREVIEW_INITIAL_JS_BYTES);

if (budgetErrors.length > 0) {
  for (const error of budgetErrors) console.error(error);
  process.exit(1);
}

console.log(
  `${entries.length} client entries checked: only /create-preview loads the create preview's trees, style CSS and icon packages, and /create + /create-preview stay within load budgets.`
);
