// ADB execution, device/Gboard contract types, and stateless Chrome/port shell
// commands for the local Android device lane.
//
// Node loads this file directly through android.ts for tooling/device/*.mjs,
// so keep only erasable TypeScript and explicit .ts relative imports.

import { execFileSync } from 'node:child_process';

export const GBOARD_PACKAGE = 'com.google.android.inputmethod.latin';
export const GBOARD_IME = `${GBOARD_PACKAGE}/com.android.inputmethod.latin.LatinIME`;

// Gboard settings the lane expects, by their settings-screen title.
export const GBOARD_EXPECTED_SETTINGS: Record<string, boolean> = {
  'Auto-capitalization': true,
  'Auto-correction': true,
  'Suggestion strip': true,
  'Word suggestions': true,
};

export type DeviceLanguage = 'en' | 'ja' | 'ko' | 'zh';

export const GBOARD_LAYOUTS = {
  en: { languageTag: 'en-US', variant: 'qwerty', row: 'English (US), QWERTY' },
  ja: {
    languageTag: 'ja-JP',
    variant: 'japanese_qwerty',
    row: '日本語, QWERTY',
  },
  ko: {
    languageTag: 'ko-KR',
    variant: 'korean_two_bulsik',
    row: '한국어, 두벌식',
  },
  zh: { languageTag: 'zh-CN', variant: 'qwerty', row: '简体中文, 拼音' },
};

export type DeviceKeyboardIdentity = {
  chineseInlineComposing: boolean | null;
  languageTag: string;
  subtypeHashCode: string;
  variant: string;
};

export const requestedLanguages = (): DeviceLanguage[] => {
  const values = process.env.PLATE_DEVICE_LANGUAGES?.split(',') ?? ['en', 'ko'];
  const languages: DeviceLanguage[] = [];

  for (const value of values) {
    if (value !== 'en' && value !== 'ko' && value !== 'ja' && value !== 'zh') {
      throw new Error(
        `Unsupported device language "${value}"; use en, ko, ja or zh.`
      );
    }
    if (languages.includes(value)) {
      throw new Error(`Device language "${value}" is requested twice.`);
    }
    languages.push(value);
  }
  return languages;
};

export type DevicePanel = 'letters' | 'symbols';

export type DeviceKey = {
  bounds: [number, number, number, number];
  x: number;
  y: number;
};

export type DeviceKeyMap = {
  controls: { backspace: string; enter: string; space: string };
  gboardVersion: string;
  language: DeviceLanguage;
  languageTag: string;
  letterLabels: string[];
  panel: DevicePanel;
  screen: string;
  subtype: string;
  variant: string;
  keys: Record<string, DeviceKey>;
};

export type DeviceRestoreState = {
  languageLayoutsBefore: Array<{ language: DeviceLanguage; layouts: string[] }>;
  changedSettings: Array<{ name: string; from: boolean }>;
  createdAt: string;
  forwards: string[];
  ownedTargets: string[];
  reverses: string[];
  selectedSubtype: string;
  /** Set when setup finished; calibrate and run ports also create this file. */
  setupCompletedAt: string | null;
  zenMode: string | null;
};

export type PhoneItem = { box: [number, number, number, number]; name: string };

export type UiNode = {
  checked: boolean;
  checkable: boolean;
  clickable: boolean;
  desc: string;
  id: string;
  pkg: string;
  text: string;
  bounds: [number, number, number, number];
  x: number;
  y: number;
};

export const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export const adb = (serial: string, args: string[]) =>
  execFileSync('adb', ['-s', serial, ...args], {
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });

export const shell = (serial: string, ...args: string[]) =>
  adb(serial, ['shell', ...args]).trim();

export const listSerials = () =>
  execFileSync('adb', ['devices'], { encoding: 'utf-8' })
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === 'device')
    .map(([serial]) => serial);

export const isEmulator = (serial: string) =>
  serial.startsWith('emulator-') ||
  shell(serial, 'getprop', 'ro.kernel.qemu') === '1';

const devToolsAnswers = (port: number) =>
  fetch(`http://127.0.0.1:${port}/json/version`).then(
    (response) => response.ok,
    () => false
  );

export const waitForDevTools = async (port: number) => {
  for (let tries = 0; tries < 30; tries += 1) {
    if (await devToolsAnswers(port)) return;
    await sleep(1000);
  }
  throw new Error('Chrome did not open its DevTools socket within 30 s.');
};

// pidof exits 1 when Chrome is not running.
export const chromePid = (serial: string) => {
  try {
    return shell(serial, 'pidof', 'com.android.chrome');
  } catch {
    return '';
  }
};

// A port another step already removed is not an error.
export const removePorts = (
  serial: string,
  forwards: string[],
  reverses: string[]
) => {
  for (const forward of forwards) {
    try {
      adb(serial, ['forward', '--remove', forward]);
    } catch {
      // adb already dropped it with the device connection.
    }
  }
  for (const reverse of reverses) {
    try {
      adb(serial, ['reverse', '--remove', reverse]);
    } catch {
      // adb already dropped it with the device connection.
    }
  }
};

export const openUrl = (serial: string, url: string) => {
  shell(
    serial,
    'am',
    'start',
    '-a',
    'android.intent.action.VIEW',
    '-d',
    url,
    'com.android.chrome'
  );
};

/** Bring Chrome to the front, since Android freezes a background Chrome and its DevTools socket. */
export const showChrome = (serial: string) => {
  shell(
    serial,
    'am',
    'start',
    '-W',
    '-n',
    'com.android.chrome/com.google.android.apps.chrome.Main'
  );
};
