// Shared owner matcher for decorations-gauntlet CI selection, red attribution, and fault coverage checks.
// Kept dependency-free so Local CI startup and gauntlet runners do not pull shard or store modules.

const DECORATION_OWNERS = [
  'apps/www/src/registry/components/editor/',
  'packages/platejs/package.json',
  'private-apps/space/apps/web/tests/e2e/comment-history.spec.ts',
  'tooling/gauntlet/decorations/',
  'tooling/gauntlet/kernel/bundles.mjs',
  'tooling/gauntlet/kernel/harness/',
  'tooling/gauntlet/pagination/bundles.mjs',
  'tooling/scripts/decorations-owners.mjs',
  'tooling/scripts/shared-playwright-browser.mjs',
  'tooling/scripts/shared-playwright-browser/',
  'tooling/scripts/vnext-esbuild.mjs',
  'tooling/scripts/vnext-esbuild/',
  'tooling/scripts/vnext-ratchet.json',
];

const DECORATION_SOURCES =
  /^packages\/platejs\/src\/(?:authored|core|dom|features|history|html\/engine|interchange|kernel|markdown\/live|pagination|react|static|subpaths\/root|sync)\/(?!.*\.(?:test|spec)\.)/u;

/**
 * Whether files can break the decorations gauntlet: what its laws bundle, what calls that from the copied components and
 * the Space app, and what runs it.
 */
export const decorationsAffected = (files) =>
  files.some(
    (file) =>
      DECORATION_SOURCES.test(file) ||
      DECORATION_OWNERS.some((prefix) =>
        prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix
      )
  );
