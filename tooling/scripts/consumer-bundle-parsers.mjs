// Built-app route preload parsers, static client chunk cycle detection, and
// source/dist freshness probes re-exported from focused consumer-bundle modules.
export {
  findClientChunkCycles,
  findClientChunkTopLevelAwaits,
  scanClientChunks,
} from './consumer-bundle/chunk-scan.mjs';
export {
  buildSourceTsconfig,
  detectDirtyPackageSources,
  plateConsumerDistEntries,
  plateConsumerSourceEntries,
  readHeadCommit,
  REPO_ROOT,
  round1,
  sha256Short,
} from './consumer-bundle/entries.mjs';
export {
  appInputStampPath,
  computeAppBuildInputHash,
  detectStaleDist,
  readAppInputStamp,
} from './consumer-bundle/freshness.mjs';
export {
  parseNextRouteInitialJs,
  parseSpaceDocumentPreloads,
  parseTanstackDocumentPreloads,
} from './consumer-bundle/route-preloads.mjs';
