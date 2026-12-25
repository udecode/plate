// Gboard Settings UI automation for Android device setup and restore.
//
// Node loads this file directly through android.ts for tooling/device/*.mjs,
// so keep only erasable TypeScript and explicit .ts relative imports.

import {
  clickText,
  createDeviceTouch,
  type DeviceLanguage,
  dumpApp,
  GBOARD_EXPECTED_SETTINGS,
  GBOARD_IME,
  GBOARD_LAYOUTS,
  GBOARD_PACKAGE,
  recordRestore,
  shell,
  sleep,
  type UiNode,
} from './android-adb.ts';
import {
  readKeyboard,
  screenSize,
  switchKeyboardLanguage,
} from './android-keyboard.ts';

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

export const readGboardSettings = async (serial: string) => {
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
export const flipSettings = async (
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

export const addLanguage = async (serial: string, language: DeviceLanguage) => {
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
export const removeAddedLanguage = async (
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
