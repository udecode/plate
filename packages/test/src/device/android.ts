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
  createDeviceTouch,
  type DeviceLanguage,
  type DeviceRestoreState,
  dumpApp,
  GBOARD_EXPECTED_SETTINGS,
  GBOARD_IME,
  GBOARD_LAYOUTS,
  GBOARD_PACKAGE,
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
  type UiNode,
  writeJSON,
} from './android-adb.ts';
import {
  gboardVersion,
  readKeyboard,
  readKeyMaps,
  screenSize,
  switchKeyboardLanguage,
} from './android-keyboard.ts';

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
  calibrateKeyboard,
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

// UI automation for setup only

const openGboardSettings = async (serial: string, section: RegExp) => {
  const activity = shell(serial, 'dumpsys', 'input_method')
    .split('\n')
    .find((line) => line.includes(`mId=${GBOARD_IME} `))
    ?.match(/mSettingsActivityName=(\S+)/)?.[1];

  if (!activity || activity === 'null') {
    throw new Error('Gboard declares no settings activity.');
  }
  shell(
    serial,
    'am',
    'start',
    '-f',
    '0x10008000',
    '-n',
    `${GBOARD_PACKAGE}/${activity}`
  );
  await sleep(2000);
  await clickText(serial, section);
};

// The switch beside each title, which a tap flips; tapping a title can open
// that setting's own page instead (Auto-correction does on Gboard 17).
const readSettingToggles = (nodes: UiNode[]) => {
  const titles = new Map<string, UiNode>();
  const switches = new Map<string, UiNode>();

  for (const node of nodes) {
    if (node.text in GBOARD_EXPECTED_SETTINGS && !titles.has(node.text)) {
      titles.set(node.text, node);
    }
  }
  for (const [name, title] of titles) {
    const toggle = nodes.find(
      (node) =>
        node.checkable &&
        node.y > title.bounds[1] - 40 &&
        node.y < title.bounds[3] + 140
    );

    if (toggle) switches.set(name, toggle);
  }

  return switches;
};

const findSettingToggle = async (serial: string, name: string) => {
  const [width, height] = screenSize(serial).split('x').map(Number);
  let nodes = dumpApp(serial);

  for (const direction of [1, -1]) {
    let previous = '';

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const toggle = readSettingToggles(nodes).get(name);

      if (toggle && toggle.bounds[1] < toggle.bounds[3]) return toggle;

      const position = JSON.stringify(
        nodes.map(({ bounds, desc, text }) => ({ bounds, desc, text }))
      );

      if (position === previous) break;
      previous = position;
      createDeviceTouch(serial).move(
        [width / 2, height * (direction === 1 ? 0.4 : 0.85)],
        [width / 2, height * (direction === 1 ? 0.85 : 0.4)]
      );
      await sleep(600);
      nodes = dumpApp(serial);
    }
  }
  throw new Error(`Gboard setting "${name}" is not on its settings screen.`);
};

const readGboardSettings = async (serial: string) => {
  await openGboardSettings(serial, /^Corrections & suggestions$/);

  const settings: Record<string, boolean> = {};

  for (const name of Object.keys(GBOARD_EXPECTED_SETTINGS)) {
    const toggle = await findSettingToggle(serial, name);

    settings[name] = toggle.checked;
  }
  return settings;
};

/**
 * Tap each setting whose toggle differs from `wanted`; returns what changed.
 * `beforeTap` runs before each tap, so setup can journal the original first.
 */
const flipSettings = async (
  serial: string,
  wanted: Record<string, boolean>,
  beforeTap?: (change: { from: boolean; name: string }) => void
) => {
  await openGboardSettings(serial, /^Corrections & suggestions$/);

  const changed: Array<{ name: string; from: boolean }> = [];

  for (const [name, value] of Object.entries(wanted)) {
    // A toggle can reflow the screen, so each tap reads fresh positions.
    const toggle = await findSettingToggle(serial, name);
    if (toggle.checked !== value) {
      const change = { from: toggle.checked, name };

      beforeTap?.(change);
      createDeviceTouch(serial).tap(toggle.x, toggle.y);
      await sleep(800);
      const updated = await findSettingToggle(serial, name);

      if (updated.checked !== value) {
        throw new Error(`Gboard setting "${name}" did not switch.`);
      }
      changed.push(change);
    }
  }

  return changed;
};

// Each language row carries "<language>, <layout>" as its description; its
// visible text splits the two across nodes.
const languageLayouts = async (serial: string, language: DeviceLanguage) => {
  await openGboardSettings(serial, /^Languages$/);
  const prefix = GBOARD_LAYOUTS[language].row.split(', ')[0];

  return dumpApp(serial)
    .map((node) => node.desc)
    .filter((desc) => desc.startsWith(`${prefix}, `));
};

const addLanguage = async (serial: string, language: DeviceLanguage) => {
  const before = await languageLayouts(serial, language);

  if (before.includes(GBOARD_LAYOUTS[language].row)) return false;

  recordRestore(serial, {
    languageLayoutsBefore: [{ language, layouts: before }],
  });
  await clickText(serial, /^Add keyboard$/, 2500);
  await clickText(serial, /^Search language$/);
  await switchKeyboardLanguage(serial, 'en');

  const keyboard = readKeyboard(serial);
  const names = {
    en: { query: 'english', title: /^English \(US\)$/ },
    ja: { query: 'japanese', title: /^日本語$/ },
    ko: { query: 'korean', title: /^한국어$/ },
    zh: { query: 'chinese', title: /^简体中文$/ },
  };

  for (const letter of names[language].query) {
    const key = keyboard[letter];

    if (!key) {
      throw new Error(`Gboard has no "${letter}" key to search languages.`);
    }
    createDeviceTouch(serial).tap(key.x, key.y);
    await sleep(300);
  }

  await sleep(1500);
  await clickText(serial, names[language].title, 2500);
  if (language === 'ja') {
    if (before.length === 0) await clickText(serial, /^12 キー$/);
    await clickText(serial, /^QWERTY$/);
  }
  await clickText(serial, /^Done$/, 2500);
  const after = await languageLayouts(serial, language);

  if (
    !after.includes(GBOARD_LAYOUTS[language].row) ||
    before.some((row) => !after.includes(row))
  ) {
    throw new Error(
      `Gboard did not add ${GBOARD_LAYOUTS[language].row} while preserving its original layouts.`
    );
  }
  return true;
};

// The journal records the layouts before setup adds a language, so an interrupted
// setup or restore finds nothing, or only some layouts, left to remove.
const removeAddedLanguage = async (
  serial: string,
  language: DeviceLanguage,
  before: string[]
) => {
  const layouts = await languageLayouts(serial, language);
  const added = layouts.filter((desc) => !before.includes(desc));

  if (added.length === 0) return;
  await clickText(serial, /^Edit$/i);
  for (const node of dumpApp(serial).filter((row) =>
    added.includes(row.desc)
  )) {
    createDeviceTouch(serial).tap(node.x, node.y);
    await sleep(800);
  }
  await clickText(serial, /^Remove$/i);
};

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
