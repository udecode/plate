// Host-side Android device state, serial lockfiles, restore journal, and
// journaled DevTools/port ownership for the local Android device lane.
//
// Node loads this file directly through android.ts for tooling/device/*.mjs,
// so keep only erasable TypeScript and explicit .ts relative imports.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  adb,
  type DeviceRestoreState,
  isAlive,
  isEmulator,
  removePorts,
  shell,
} from './android-adb-shell.ts';

export {
  adb,
  chromePid,
  type DeviceKey,
  type DeviceKeyboardIdentity,
  type DeviceKeyMap,
  type DeviceLanguage,
  type DevicePanel,
  type DeviceRestoreState,
  GBOARD_EXPECTED_SETTINGS,
  GBOARD_IME,
  GBOARD_LAYOUTS,
  GBOARD_PACKAGE,
  isAlive,
  isEmulator,
  listSerials,
  openUrl,
  type PhoneItem,
  removePorts,
  requestedLanguages,
  shell,
  showChrome,
  sleep,
  type UiNode,
  waitForDevTools,
} from './android-adb-shell.ts';
export {
  clickText,
  createDeviceTouch,
  dismissChromePrompts,
  dumpApp,
  dumpWindows,
  pressBack,
} from './android-adb-ui.ts';

const stateRoot =
  process.platform === 'darwin'
    ? join(homedir(), 'Library/Caches/plate-proof/android')
    : join(homedir(), '.cache/plate-proof/android');

export const deviceStateDir = (serial: string) =>
  join(stateRoot, serial.replaceAll(/[^\w.-]/g, '_'));

export const restorePath = (serial: string) =>
  join(deviceStateDir(serial), 'restore.json');
export const lockPath = (serial: string) =>
  join(deviceStateDir(serial), 'lock.json');
export const keyMapPath = (serial: string) =>
  join(deviceStateDir(serial), 'keymap.json');

export const readJSON = <T>(path: string): T | null =>
  existsSync(path) ? (JSON.parse(readFileSync(path, 'utf-8')) as T) : null;

export const writeJSON = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

// Creates `path` only if it does not exist; false means someone holds it.
const createExclusive = (path: string, owner: number) => {
  try {
    writeFileSync(
      path,
      `${JSON.stringify({ owner, startedAt: new Date().toISOString() })}\n`,
      { flag: 'wx' }
    );
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
};

const readLockOwner = (serial: string, path: string) => {
  try {
    return readJSON<{ owner: number }>(path)?.owner ?? null;
  } catch {
    throw new Error(`Device ${serial} is being locked by another process.`);
  }
};

/**
 * Take the serial's lock with an exclusive create. Only `restore` passes
 * `takeOverStale`, because a dead owner can leave settings and ports behind.
 */
export const acquireSerialLock = (
  serial: string,
  { owner = process.pid, takeOverStale = false } = {}
) => {
  const path = lockPath(serial);

  mkdirSync(dirname(path), { recursive: true });
  if (createExclusive(path, owner)) return;

  const held = readLockOwner(serial, path);

  if (held === owner) return;
  if (held !== null && isAlive(held)) {
    throw new Error(`Device ${serial} is locked by process ${held}.`);
  }
  if (!takeOverStale) {
    throw new Error(
      `Device ${serial} has a stale lock from process ${held}; run tooling/device/android.mjs restore ${serial}.`
    );
  }

  // Takers hold this marker through the check and the replace, so one taker
  // never removes a lock another taker just created.
  const marker = `${path}.takeover`;

  if (!createExclusive(marker, owner)) {
    throw new Error(
      `Another process is recovering ${serial}; if none is, delete ${marker}.`
    );
  }
  try {
    const current = readLockOwner(serial, path);

    if (current === owner) return;
    if (current !== null && isAlive(current)) {
      throw new Error(`Device ${serial} is locked by process ${current}.`);
    }
    rmSync(path, { force: true });
    if (!createExclusive(path, owner)) {
      throw new Error(`Device ${serial} was locked by another process.`);
    }
  } finally {
    rmSync(marker, { force: true });
  }
};

export const hasLiveSerialLock = (serial: string) => {
  const held = readJSON<{ owner: number }>(lockPath(serial));

  return typeof held?.owner === 'number' && isAlive(held.owner);
};

export const releaseSerialLock = (serial: string, owner = process.pid) => {
  const held = readJSON<{ owner: number }>(lockPath(serial));

  if (held && held.owner !== owner) {
    throw new Error(
      `Device ${serial} is locked by process ${held.owner}, not ${owner}.`
    );
  }
  rmSync(lockPath(serial), { force: true });
};

// Restore file. Originals are recorded once; later records only add owned
// resources, so an interrupted run never overwrites what setup found.

export const readRestoreState = (serial: string) => {
  const saved = readJSON<
    DeviceRestoreState & { koreanLayoutsBefore?: string[] | null }
  >(restorePath(serial));

  if (!saved) return null;
  const { koreanLayoutsBefore, ...current } = saved;

  return {
    ...current,
    languageLayoutsBefore:
      current.languageLayoutsBefore ??
      (koreanLayoutsBefore
        ? [{ language: 'ko' as const, layouts: koreanLayoutsBefore }]
        : []),
  };
};

export const recordRestore = (
  serial: string,
  patch: Partial<DeviceRestoreState>
) => {
  const current: DeviceRestoreState = readRestoreState(serial) ?? {
    changedSettings: [],
    createdAt: new Date().toISOString(),
    forwards: [],
    languageLayoutsBefore: [],
    ownedTargets: [],
    reverses: [],
    selectedSubtype: shell(
      serial,
      'settings',
      'get',
      'secure',
      'selected_input_method_subtype'
    ),
    setupCompletedAt: null,
    zenMode: isEmulator(serial)
      ? null
      : shell(serial, 'settings', 'get', 'global', 'zen_mode'),
  };
  const union = <T>(left: T[], right: T[] = []) => [
    ...new Set([...left, ...right]),
  ];

  writeJSON(restorePath(serial), {
    ...current,
    languageLayoutsBefore: [
      ...current.languageLayoutsBefore,
      ...(patch.languageLayoutsBefore ?? []).filter(
        (entry) =>
          !current.languageLayoutsBefore.some(
            (known) => known.language === entry.language
          )
      ),
    ],
    changedSettings: [
      ...current.changedSettings,
      ...(patch.changedSettings ?? []).filter(
        (change) =>
          !current.changedSettings.some((known) => known.name === change.name)
      ),
    ],
    forwards: union(current.forwards, patch.forwards),
    ownedTargets: union(current.ownedTargets, patch.ownedTargets),
    reverses: union(current.reverses, patch.reverses),
    setupCompletedAt: patch.setupCompletedAt ?? current.setupCompletedAt,
  } satisfies DeviceRestoreState);
};

/** Forward a free host port to Chrome's DevTools socket and return it. */
export const forwardDevTools = (serial: string) => {
  const port = Number(
    adb(serial, [
      'forward',
      'tcp:0',
      'localabstract:chrome_devtools_remote',
    ]).trim()
  );

  recordRestore(serial, { forwards: [`tcp:${port}`] });
  return port;
};

// --no-rebind refuses a device port that another reverse already holds.
export const reversePort = (serial: string, port: number) => {
  const reverse = `tcp:${port}`;

  adb(serial, ['reverse', '--no-rebind', reverse, reverse]);
  recordRestore(serial, { reverses: [reverse] });
  return reverse;
};

export const recordOwnedTarget = (serial: string, targetId: string) => {
  recordRestore(serial, { ownedTargets: [targetId] });
};

/** Remove one run's forwards, reverses and closed targets while setup's state stays recorded. */
export const releaseRunResources = (
  serial: string,
  owned: { closedTargets: string[]; forwards: string[]; reverses: string[] }
) => {
  removePorts(serial, owned.forwards, owned.reverses);

  const current = readRestoreState(serial);

  if (!current) return;
  writeJSON(restorePath(serial), {
    ...current,
    forwards: current.forwards.filter(
      (value) => !owned.forwards.includes(value)
    ),
    ownedTargets: current.ownedTargets.filter(
      (value) => !owned.closedTargets.includes(value)
    ),
    reverses: current.reverses.filter(
      (value) => !owned.reverses.includes(value)
    ),
  } satisfies DeviceRestoreState);
};
