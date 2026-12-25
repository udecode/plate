// Local-only Android device access for the device lane. Input is limited to
// real touches: tap, press and move. Nothing here can type text; guard.ts
// serves the DevTools endpoint that refuses every `Input.*` command.
//
// Node loads this file directly for tooling/device/android.mjs, so keep only
// erasable TypeScript and explicit .ts relative imports.

import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

import {
  acquireSerialLock,
  clickText,
  type DeviceLanguage,
  type DeviceRestoreState,
  GBOARD_EXPECTED_SETTINGS,
  GBOARD_IME,
  GBOARD_LAYOUTS,
  isAlive,
  isEmulator,
  lockPath,
  readJSON,
  readRestoreState,
  recordRestore,
  releaseSerialLock,
  removePorts,
  requestedLanguages,
  restorePath,
  shell,
  sleep,
  writeJSON,
} from './android-adb.ts';
import {
  addLanguage,
  flipSettings,
  readGboardSettings,
  removeAddedLanguage,
} from './android-gboard-settings.ts';
import { gboardVersion, readKeyMaps, screenSize } from './android-keyboard.ts';

export {
  acquireSerialLock,
  chromePid,
  createDeviceTouch,
  type DeviceKey,
  type DeviceKeyboardIdentity,
  type DeviceKeyMap,
  type DeviceLanguage,
  type DevicePanel,
  type DeviceRestoreState,
  deviceStateDir,
  dismissChromePrompts,
  forwardDevTools,
  hasLiveSerialLock,
  listSerials,
  openUrl,
  type PhoneItem,
  pressBack,
  readRestoreState,
  recordOwnedTarget,
  releaseRunResources,
  releaseSerialLock,
  requestedLanguages,
  reversePort,
  showChrome,
  waitForDevTools,
} from './android-adb.ts';
export {
  calibratedLanguages,
  chromeContentBounds,
  chromeContentTop,
  currentKeyMap,
  gboardVersion,
  keyboardIdentity,
  keyboardShown,
  listPhoneItems,
  readKeyboard,
  screenSize,
  selectedSubtype,
  switchKeyboardLanguage,
} from './android-keyboard.ts';
export { calibrateKeyboard } from './android-keyboard-calibrate.ts';

// Commands for tooling/device/android.mjs

export const setupDevice = async (
  serial: string,
  languages = requestedLanguages()
) => {
  acquireSerialLock(serial);

  try {
    return await setupLockedDevice(serial, languages);
  } finally {
    releaseSerialLock(serial);
  }
};

const setZenMode = async (serial: string, mode: string) => {
  if (shell(serial, 'settings', 'get', 'global', 'zen_mode') === mode) return;

  const modes: Record<string, string> = {
    '0': 'all',
    '1': 'priority',
    '2': 'none',
    '3': 'alarms',
  };

  // Android 9 prints this help without set_dnd and exits 255.
  const help = spawnSync(
    'adb',
    ['-s', serial, 'shell', 'cmd', 'notification', 'help'],
    {
      encoding: 'utf-8',
    }
  ).stdout;

  if (modes[mode] && help?.includes('set_dnd')) {
    shell(serial, 'cmd', 'notification', 'set_dnd', modes[mode]);
  } else if (mode === '0' || mode === '1') {
    shell(serial, 'am', 'start', '-a', 'android.settings.ZEN_MODE_SETTINGS');
    await sleep(1500);
    await clickText(serial, mode === '0' ? /^Regular$/ : /^DND$/);
  } else {
    throw new Error(`The device cannot set Do Not Disturb mode ${mode}.`);
  }
  if (shell(serial, 'settings', 'get', 'global', 'zen_mode') !== mode) {
    throw new Error(`The device did not enter Do Not Disturb mode ${mode}.`);
  }
};

const setupLockedDevice = async (
  serial: string,
  languages: DeviceLanguage[]
) => {
  recordRestore(serial, {});

  const ime = shell(
    serial,
    'settings',
    'get',
    'secure',
    'default_input_method'
  );

  if (ime !== GBOARD_IME) {
    throw new Error(`The default input method is ${ime}, not Gboard.`);
  }

  const changed = await flipSettings(
    serial,
    GBOARD_EXPECTED_SETTINGS,
    (change) => recordRestore(serial, { changedSettings: [change] })
  );

  const addedLanguages: DeviceLanguage[] = [];

  for (const language of languages) {
    if (await addLanguage(serial, language)) addedLanguages.push(language);
  }

  if (!isEmulator(serial)) {
    await setZenMode(serial, '1');
  }

  const settings = await readGboardSettings(serial);
  const mismatched = Object.entries(GBOARD_EXPECTED_SETTINGS).filter(
    ([name, expected]) => settings[name] !== expected
  );

  if (mismatched.length > 0) {
    throw new Error(
      `Gboard settings did not read back: ${mismatched.map(([name]) => name).join(', ')}.`
    );
  }

  shell(serial, 'input', 'keyevent', 'KEYCODE_HOME');
  recordRestore(serial, { setupCompletedAt: new Date().toISOString() });
  return {
    addedLanguages,
    changed,
    gboardVersion: gboardVersion(serial),
    settings,
  };
};

export const doctorDevice = (serial: string) => {
  const languages = requestedLanguages();
  const problems: string[] = [];
  const restore = readRestoreState(serial);
  const lock = readJSON<{ owner: number }>(lockPath(serial));
  const version = gboardVersion(serial);
  const maps = readKeyMaps(serial);

  if (lock && !isAlive(lock.owner)) {
    problems.push(
      `stale lock from process ${lock.owner}; run restore before another run`
    );
  }
  if (!restore?.setupCompletedAt) {
    problems.push('setup has not finished on this device; run setup');
  }
  if (
    shell(serial, 'settings', 'get', 'secure', 'default_input_method') !==
    GBOARD_IME
  ) {
    problems.push('the default input method is not Gboard');
  }
  if (maps.length === 0) {
    problems.push('no calibrated key map; run calibrate');
  } else if (maps.some((map) => map.gboardVersion !== version)) {
    problems.push(
      `Gboard is ${version}, but the key map was calibrated on ${maps[0]?.gboardVersion}; run calibrate`
    );
  } else if (maps.some((map) => map.screen !== screenSize(serial))) {
    problems.push(
      'the screen size differs from the calibrated one; run calibrate'
    );
  }
  for (const language of languages) {
    const expected = GBOARD_LAYOUTS[language];

    if (
      !maps.some(
        (map) =>
          map.language === language &&
          map.panel === 'letters' &&
          map.languageTag === expected.languageTag &&
          map.variant === expected.variant &&
          map.letterLabels?.length >= 20
      )
    ) {
      problems.push(
        `no current calibrated ${language} letter map; run calibrate`
      );
    }
  }

  return {
    gboardVersion: version,
    lockOwner: lock?.owner ?? null,
    ok: problems.length === 0,
    problems,
    restorePending: restore,
    serial,
  };
};

/**
 * Undo setup and owned resources recorded in the restore file, then delete it.
 * A target `closeTarget` cannot close stays recorded, and the call throws.
 */
export const restoreDevice = async (
  serial: string,
  closeTarget?: (targetId: string) => Promise<void>
) => {
  acquireSerialLock(serial, { takeOverStale: true });

  const restore = readRestoreState(serial);

  if (!restore) {
    releaseSerialLock(serial);
    return { restored: false };
  }

  const unclosed: string[] = [];

  for (const targetId of restore.ownedTargets) {
    try {
      await closeTarget?.(targetId);
    } catch {
      unclosed.push(targetId);
    }
  }
  removePorts(serial, restore.forwards, restore.reverses);
  if (restore.changedSettings.length > 0) {
    await flipSettings(
      serial,
      Object.fromEntries(
        restore.changedSettings.map(({ from, name }) => [name, from])
      )
    );
  }
  for (const entry of restore.languageLayoutsBefore) {
    await removeAddedLanguage(serial, entry.language, entry.layouts);
  }

  shell(
    serial,
    'settings',
    'put',
    'secure',
    'selected_input_method_subtype',
    restore.selectedSubtype
  );
  if (restore.zenMode !== null) {
    await setZenMode(serial, restore.zenMode);
  }
  shell(serial, 'input', 'keyevent', 'KEYCODE_HOME');
  if (unclosed.length > 0) {
    writeJSON(restorePath(serial), {
      ...restore,
      changedSettings: [],
      languageLayoutsBefore: [],
      forwards: [],
      ownedTargets: unclosed,
      reverses: [],
      setupCompletedAt: null,
    } satisfies DeviceRestoreState);
    releaseSerialLock(serial);
    throw new Error(
      `Restored ${serial} except Chrome targets ${unclosed.join(', ')}; close them, or rerun restore with --force-stop-chrome.`
    );
  }
  rmSync(restorePath(serial), { force: true });
  releaseSerialLock(serial);
  return { restored: true, state: restore };
};
