// Consumer bundle metric collection across package bundles and Space/Paper/Agent builds.
import path from 'node:path';

import { templateWebAbs, templateWebRel } from '../template-layout.mjs';
import { scanClientChunks } from './chunk-scan.mjs';
import { readHeadCommit, REPO_ROOT, sha256Short } from './entries.mjs';
import { detectStaleDist } from './freshness.mjs';
import {
  CRITICAL_VENDOR_CHUNK_RE,
  startPackageConsumerBundles,
} from './package-bundles.mjs';
import {
  parseNextRouteInitialJs,
  parseTanstackDocumentPreloads,
} from './route-preloads.mjs';

export async function collectConsumerBundleMetrics(
  root = REPO_ROOT,
  {
    fromSource = false,
    includeCommit = true,
    packagesOnly = false,
    precomputedAppHashes = null,
    precomputedAppResults = null,
    precomputedPackageBundles = null,
    precomputedStaleArtifacts = null,
  } = {}
) {
  const resolvedRoot = path.resolve(root);
  const mode = fromSource ? 'source' : 'dist';

  const staleArtifacts = fromSource
    ? []
    : (precomputedStaleArtifacts ??
      detectStaleDist(resolvedRoot, { packagesOnly, precomputedAppHashes }));

  // Launch the four bun build child processes first (or reuse ones already
  // started before app builds) so parent-process manifest parsing and chunk
  // scanning overlap with bundling.
  const bunBundlePromise =
    precomputedPackageBundles ??
    startPackageConsumerBundles(resolvedRoot, { fromSource });

  const agentWorkspace = packagesOnly
    ? null
    : precomputedAppResults?.agent
      ? precomputedAppResults.agent.agentWorkspace
      : parseNextRouteInitialJs(templateWebAbs(resolvedRoot, 'agent'));

  const vendorChunkCycles = [];
  const clientChunkTopLevelAwaits = [];
  if (!packagesOnly) {
    for (const appName of ['space', 'paper']) {
      if (precomputedAppResults?.[appName]) {
        vendorChunkCycles.push(
          ...precomputedAppResults[appName].vendorChunkCycles
        );
        clientChunkTopLevelAwaits.push(
          ...precomputedAppResults[appName].clientChunkTopLevelAwaits
        );
        continue;
      }
      const appRel = templateWebRel(resolvedRoot, appName);
      const { cycles, topLevelAwaits } = scanClientChunks(
        path.join(resolvedRoot, appRel, 'dist/client/assets'),
        { cycleFilter: (chunk) => CRITICAL_VENDOR_CHUNK_RE.test(chunk) }
      );
      for (const cycle of cycles) {
        vendorChunkCycles.push({ app: `private-apps/${appName}`, cycle });
      }
      for (const hit of topLevelAwaits) {
        clientChunkTopLevelAwaits.push({
          app: `private-apps/${appName}`,
          ...hit,
        });
      }
    }
  }

  const [
    [pliteCore, plateReact, pliteOutlineFold, plateStatic],
    spaceDoc,
    paperDoc,
  ] = await Promise.all([
    bunBundlePromise,
    packagesOnly
      ? null
      : precomputedAppResults?.space
        ? precomputedAppResults.space.doc
        : parseTanstackDocumentPreloads(templateWebAbs(resolvedRoot, 'space')),
    packagesOnly
      ? null
      : precomputedAppResults?.paper
        ? precomputedAppResults.paper.doc
        : parseTanstackDocumentPreloads(templateWebAbs(resolvedRoot, 'paper')),
  ]);

  const forbiddenImports = [
    { data: pliteCore, entry: 'pliteCore' },
    { data: plateReact, entry: 'plateReact' },
    { data: plateStatic, entry: 'plateStatic' },
    { data: pliteOutlineFold, entry: 'pliteOutlineFold' },
  ]
    .filter(({ data }) => (data?.forbiddenImports?.length ?? 0) > 0)
    .map(({ data, entry }) => ({
      entry,
      modules: data?.forbiddenImports ?? [],
    }));

  const headCommit = includeCommit ? readHeadCommit(resolvedRoot) : null;
  const measuredAt = new Date().toISOString();
  const distFingerprint = sha256Short(
    JSON.stringify({
      agentWorkspace: agentWorkspace?.fingerprint ?? null,
      mode,
      paperDoc: paperDoc?.fingerprint ?? null,
      plateReact: plateReact?.sha256 ?? null,
      plateStatic: plateStatic?.sha256 ?? null,
      pliteCore: pliteCore?.sha256 ?? null,
      pliteOutlineFold: pliteOutlineFold?.sha256 ?? null,
      spaceDoc: spaceDoc?.fingerprint ?? null,
    })
  );

  return {
    commit: headCommit,
    details: {
      agentWorkspace,
      clientChunkTopLevelAwaits,
      forbiddenImports,
      mode,
      paperDoc,
      plateReact,
      plateStatic,
      pliteCore,
      pliteOutlineFold,
      provenance: {
        agentWorkspaceFingerprint: agentWorkspace?.fingerprint ?? null,
        distFingerprint,
        headCommit,
        mode,
        paperDocFingerprint: paperDoc?.fingerprint ?? null,
        plateReactSha256: plateReact?.sha256 ?? null,
        plateStaticSha256: plateStatic?.sha256 ?? null,
        pliteCoreSha256: pliteCore?.sha256 ?? null,
        pliteOutlineFoldSha256: pliteOutlineFold?.sha256 ?? null,
        spaceDocFingerprint: spaceDoc?.fingerprint ?? null,
      },
      spaceDoc,
      staleArtifacts,
      vendorChunkCycles,
    },
    distFingerprint,
    measuredAt,
    metrics: {
      agentWorkspacePreloadCount: agentWorkspace?.preloadCount ?? null,
      agentWorkspacePreloadGzipKb: agentWorkspace?.preloadGzipKb ?? null,
      commit: headCommit,
      distFingerprint,
      measuredAt,
      paperDocPreloadCount: paperDoc?.preloadCount ?? null,
      paperDocPreloadGzipKb: paperDoc?.preloadGzipKb ?? null,
      plateReactGzipKb: plateReact?.gzipKb ?? null,
      plateStaticGzipKb: plateStatic?.gzipKb ?? null,
      pliteCoreGzipKb: pliteCore?.gzipKb ?? null,
      pliteOutlineFoldGzipKb: pliteOutlineFold?.gzipKb ?? null,
      spaceDocPreloadCount: spaceDoc?.preloadCount ?? null,
      spaceDocPreloadGzipKb: spaceDoc?.preloadGzipKb ?? null,
    },
  };
}
