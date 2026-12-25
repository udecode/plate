import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  enforceBaseline,
  groupFindings,
  readBaseline,
} from '../scripts/finding-baseline.mjs';
import {
  hasPrivateHalf,
  isSplit,
  privatePaths,
} from '../scripts/private-files.mjs';
import {
  BASELINE_FILE,
  baselinedFilesOf,
  changedBaselinedFiles,
  extractFindings,
  filterHalf,
  loadBaselinedRules,
  mergeScopedFindings,
  NEW_FINDINGS_HELP,
  normalizeRelPath,
  parseArgs,
  PRIVATE_BASELINE_FILE,
  repoRoot,
  resolveDiffBase,
  runOxlint,
} from './plate-baseline-runner.mjs';

export {
  BASELINE_FILE,
  baselinedFilesOf,
  mergeScopedFindings,
  parseArgs,
  PRIVATE_BASELINE_FILE,
};

export async function lowerChangedBaselines({
  base = null,
  files = null,
  half = null,
  root = repoRoot,
} = {}) {
  const includePublic = !half || half === 'public';
  const includePrivate = (!half || half === 'private') && hasPrivateHalf(root);

  const publicBaseline = includePublic
    ? readBaseline(BASELINE_FILE, root)
    : null;
  const privateBaseline = includePrivate
    ? readBaseline(PRIVATE_BASELINE_FILE, root)
    : null;
  const publicFiles = publicBaseline
    ? baselinedFilesOf(publicBaseline)
    : new Set();
  const privateFiles = privateBaseline
    ? baselinedFilesOf(privateBaseline)
    : new Set();

  let publicBase = null;
  let touchedPublic = new Set();
  let touchedPrivate = new Set();

  if (files !== null) {
    const normalized = [
      ...new Set(
        files.map((file) => normalizeRelPath(root, file)).filter(Boolean)
      ),
    ];
    touchedPublic = new Set(normalized.filter((file) => publicFiles.has(file)));
    touchedPrivate = new Set(
      normalized.filter((file) => privateFiles.has(file))
    );
  } else {
    if (includePublic && publicFiles.size > 0) {
      publicBase = resolveDiffBase(root, { base, side: false });
      touchedPublic = new Set(
        changedBaselinedFiles(root, publicBase, publicFiles, { side: false })
      );
    }
    if (includePrivate && privateFiles.size > 0) {
      const side = isSplit(root);
      const privateBase = side
        ? resolveDiffBase(root, { base, side: true })
        : (publicBase ?? resolveDiffBase(root, { base, side: false }));
      touchedPrivate = new Set(
        changedBaselinedFiles(root, privateBase, privateFiles, { side })
      );
    }
  }

  const allTouched = [...new Set([...touchedPublic, ...touchedPrivate])];
  if (allTouched.length === 0) return 0;

  const { reportAllEnv, rules } = await loadBaselinedRules();
  const existing = allTouched.filter((file) =>
    statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()
  );
  const diagnostics =
    existing.length > 0
      ? runOxlint(root, existing, { allowUnmatched: true, env: reportAllEnv })
      : [];
  const findings = extractFindings(root, diagnostics, rules);
  const scopedFoundAll = {
    ...Object.fromEntries(rules.map((rule) => [rule, {}])),
    ...groupFindings(findings),
  };

  const hidden = privatePaths(root, [
    ...allTouched,
    ...findings.map(({ file }) => file),
  ]);
  const enforceBase =
    process.env.PLATE_BASELINE_BASE ||
    publicBase ||
    resolveDiffBase(root, { base, side: false });

  const halves = [
    ...(touchedPublic.size > 0
      ? [
          {
            baseline: publicBaseline,
            file: BASELINE_FILE,
            keep: (file) => !hidden.has(file),
            touched: touchedPublic,
          },
        ]
      : []),
    ...(touchedPrivate.size > 0
      ? [
          {
            baseline: privateBaseline,
            file: PRIVATE_BASELINE_FILE,
            keep: (file) => hidden.has(file),
            touched: touchedPrivate,
          },
        ]
      : []),
  ];

  let exitCode = 0;
  for (const entry of halves) {
    const halfFound = filterHalf(scopedFoundAll, entry.keep);
    const mergedFound = mergeScopedFindings(
      entry.baseline,
      halfFound,
      entry.touched,
      rules
    );
    exitCode ||= enforceBaseline({
      base: enforceBase,
      boundFiles: [BASELINE_FILE, PRIVATE_BASELINE_FILE],
      file: entry.file,
      found: mergedFound,
      lowerCommand: 'pnpm lint:baseline',
      mode: 'lower',
      newFindingsHelp: NEW_FINDINGS_HELP,
      root,
      rules,
      writeIfUnchanged: false,
    });
  }
  return exitCode;
}

async function runFull({ mode, root }) {
  const { reportAllEnv, rules } = await loadBaselinedRules();
  const diagnostics = runOxlint(root, ['.'], { env: reportAllEnv });
  const findings = extractFindings(root, diagnostics, rules);
  const found = {
    ...Object.fromEntries(rules.map((rule) => [rule, {}])),
    ...groupFindings(findings),
  };

  const hidden = privatePaths(root, [
    ...new Set(findings.map(({ file }) => file)),
  ]);
  // A clone without plate-private's files cannot see the findings its baseline lists.
  const halves = [
    [BASELINE_FILE, (file) => !hidden.has(file)],
    ...(hasPrivateHalf(root)
      ? [[PRIVATE_BASELINE_FILE, (file) => hidden.has(file)]]
      : []),
  ];
  let exitCode = 0;
  for (const [file, keep] of halves) {
    exitCode ||= enforceBaseline({
      boundFiles: [BASELINE_FILE, PRIVATE_BASELINE_FILE],
      file,
      found: filterHalf(found, keep),
      lowerCommand: 'pnpm lint:baseline',
      mode,
      newFindingsHelp: NEW_FINDINGS_HELP,
      root,
      rules,
    });
  }
  return exitCode;
}

export async function checkChangedBaselines({
  files = [],
  root = repoRoot,
} = {}) {
  const normalized = [
    ...new Set(
      files.map((file) => normalizeRelPath(root, file)).filter(Boolean)
    ),
  ];
  if (normalized.length === 0) return 0;

  const { reportAllEnv, rules } = await loadBaselinedRules();
  const existing = normalized.filter((file) =>
    statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()
  );
  const diagnostics =
    existing.length > 0
      ? runOxlint(root, existing, { allowUnmatched: true, env: reportAllEnv })
      : [];
  const findings = extractFindings(root, diagnostics, rules);
  const scopedFoundAll = {
    ...Object.fromEntries(rules.map((rule) => [rule, {}])),
    ...groupFindings(findings),
  };

  const hidden = privatePaths(root, [
    ...normalized,
    ...findings.map(({ file }) => file),
  ]);
  const touchedPublic = new Set(normalized.filter((file) => !hidden.has(file)));
  const touchedPrivate = new Set(normalized.filter((file) => hidden.has(file)));

  const halves = [
    ...(touchedPublic.size > 0
      ? [
          {
            baseline: readBaseline(BASELINE_FILE, root),
            file: BASELINE_FILE,
            keep: (file) => !hidden.has(file),
            touched: touchedPublic,
          },
        ]
      : []),
    ...(touchedPrivate.size > 0 && hasPrivateHalf(root)
      ? [
          {
            baseline: readBaseline(PRIVATE_BASELINE_FILE, root),
            file: PRIVATE_BASELINE_FILE,
            keep: (file) => hidden.has(file),
            touched: touchedPrivate,
          },
        ]
      : []),
  ];

  let exitCode = 0;
  for (const entry of halves) {
    const halfFound = filterHalf(scopedFoundAll, entry.keep);
    const mergedFound = mergeScopedFindings(
      entry.baseline,
      halfFound,
      entry.touched,
      rules
    );
    exitCode ||= enforceBaseline({
      boundFiles: [BASELINE_FILE, PRIVATE_BASELINE_FILE],
      file: entry.file,
      found: mergedFound,
      lowerCommand: 'pnpm lint:baseline',
      mode: 'check',
      newFindingsHelp: NEW_FINDINGS_HELP,
      root,
      rules,
    });
  }
  return exitCode;
}

export async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  try {
    if (options.mode === 'lower-changed') {
      return await lowerChangedBaselines(options);
    }
    if (options.mode === 'check' && options.files !== null) {
      return await checkChangedBaselines(options);
    }
    return await runFull(options);
  } catch (error) {
    console.error(`[plate-baseline] ${error.message}`);
    return 1;
  }
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  process.exitCode = await main(process.argv.slice(2));
}
