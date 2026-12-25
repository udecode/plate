import {
  resolveCacheDir,
  resolveCachedVerifyBundle,
  type ResolvedBundle,
} from './cache';
import {
  findPlateVerifyExecutable,
  formatVerifyHelp,
  hasHelpFlag,
  isBareHelpInvocation,
  parseBootstrapArgs,
  spawnVerifyChild,
} from './exec';
import {
  resolveRemoteVerifyBundle,
  scrubSecret,
  type VerifyFetch,
} from './remote';
import {
  DEFAULT_RELEASE_VERSION,
  PINNED_RELEASE_PUBLIC_KEYS,
  type ReleasePublicKeyJwk,
} from './signature';

export { findPlateVerifyExecutable, formatVerifyHelp } from './exec';
export { type VerifyFetch } from './remote';
export {
  PINNED_RELEASE_PUBLIC_KEYS,
  type ReleasePublicKeyJwk,
  verifyReleaseBundle,
} from './signature';

export type VerifyPassthroughOptions = Readonly<{
  cacheDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: VerifyFetch;
  platform?: NodeJS.Platform;
  releasePublicKeys?: Readonly<Record<string, ReleasePublicKeyJwk>>;
  stderr?: Pick<NodeJS.WriteStream, 'write'>;
  stdout?: Pick<NodeJS.WriteStream, 'write'>;
}>;

const DEFAULT_VERIFY_API_URL = 'https://api.platejs.org';

/**
 * Forward `plate verify [args...]` verbatim to a local `plate-verify` binary,
 * or fetch, Ed25519-verify, and cache the signed release bundle when
 * `PLATE_VERIFY_KEY` is set.
 */
export const runVerifyPassthrough = async (
  args: readonly string[],
  options: VerifyPassthroughOptions = {}
): Promise<number> => {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const stderr = options.stderr ?? process.stderr;
  const stdout = options.stdout ?? process.stdout;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const publicKeys = options.releasePublicKeys ?? PINNED_RELEASE_PUBLIC_KEYS;

  if (isBareHelpInvocation(args)) {
    stdout.write(formatVerifyHelp());

    return 0;
  }

  const executable = findPlateVerifyExecutable({ cwd, env, platform });

  if (executable) {
    return spawnVerifyChild(executable, args, {
      cwd,
      env,
      platform,
      shell: platform === 'win32' && executable.toLowerCase().endsWith('.cmd'),
      stderr,
    });
  }

  if (hasHelpFlag(args)) {
    stdout.write(formatVerifyHelp());

    return 0;
  }

  const bootstrapArgs = parseBootstrapArgs(args);
  const cacheDir = resolveCacheDir(cwd, env, platform, options.cacheDir);
  const requestedVersion =
    env.PLATE_VERIFY_VERSION?.trim() || DEFAULT_RELEASE_VERSION;

  if (bootstrapArgs.offline) {
    const cachedPath = await resolveCachedVerifyBundle(
      cacheDir,
      requestedVersion,
      publicKeys
    );

    if (!cachedPath) {
      stderr.write(
        'plate-verify is not installed and no verified cached bundle is available for --offline mode.\n'
      );

      return 2;
    }

    return spawnVerifyChild(process.execPath, [cachedPath, ...args], {
      cwd,
      env,
      platform,
      stderr,
    });
  }

  const apiKey = env.PLATE_VERIFY_KEY?.trim();

  if (apiKey) {
    if (bootstrapArgs.apiUrlError) {
      stderr.write(`plate verify error: ${bootstrapArgs.apiUrlError}\n`);

      return 2;
    }

    const apiUrl =
      bootstrapArgs.apiUrl ||
      env.PLATE_VERIFY_API_URL?.trim() ||
      DEFAULT_VERIFY_API_URL;
    let resolved: ResolvedBundle;

    try {
      resolved = await resolveRemoteVerifyBundle({
        apiKey,
        apiUrl,
        cacheDir,
        fetchImpl,
        publicKeys,
        requestedVersion,
      });
    } catch (error) {
      const message = scrubSecret(
        error instanceof Error ? error.message : String(error),
        apiKey
      );

      stderr.write(`plate verify error: ${message}\n`);

      return 2;
    }

    try {
      return spawnVerifyChild(process.execPath, [resolved.path, ...args], {
        cwd,
        env,
        platform,
        stderr,
      });
    } finally {
      resolved.cleanup?.();
    }
  }

  const cachedPath = await resolveCachedVerifyBundle(
    cacheDir,
    requestedVersion,
    publicKeys
  );

  if (cachedPath) {
    return spawnVerifyChild(process.execPath, [cachedPath, ...args], {
      cwd,
      env,
      platform,
      stderr,
    });
  }

  stderr.write(
    'plate-verify executable was not found in node_modules/.bin or PATH. Install plate-verify before running "plate verify".\n'
  );

  return 1;
};
