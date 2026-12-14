// Low-level local Android device access: adb, state/lock/restore files,
// real touch input, DevTools port forwarding, and UI hierarchy dumps.
//
// Node loads this file directly through android.ts for tooling/device/*.mjs,
// so keep only erasable TypeScript and explicit .ts relative imports.

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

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

/** The only input the lane can send: real touches through the device's input service. */
export const createDeviceTouch = (serial: string) => ({
  drag: async (
    from: [number, number],
    to: [number, number],
    { holdMs = 0, moves = 10 } = {}
  ) => {
    const event = (action: string, [x, y]: [number, number]) =>
      shell(
        serial,
        'input',
        'motionevent',
        action,
        String(Math.round(x)),
        String(Math.round(y))
      );

    event('DOWN', from);
    await sleep(holdMs);
    for (let move = 1; move <= moves; move += 1) {
      event('MOVE', [
        from[0] + ((to[0] - from[0]) * move) / moves,
        from[1] + ((to[1] - from[1]) * move) / moves,
      ]);
    }
    event('UP', to);
  },
  // Chrome takes two taps as a double tap only when the second lands 40 to
  // 300 ms after the first, so one shell runs both with a fixed gap.
  doubleTap: (x: number, y: number) => {
    const tap = ['input', 'tap', String(Math.round(x)), String(Math.round(y))];

    shell(serial, ...tap, '&&', 'sleep', '0.1', '&&', ...tap);
  },
  move: (from: [number, number], to: [number, number], ms = 300) => {
    shell(
      serial,
      'input',
      'swipe',
      ...[...from, ...to].map((value) => String(Math.round(value))),
      String(ms)
    );
  },
  press: (x: number, y: number, ms = 600) => {
    const point = [x, y].map((value) => String(Math.round(value)));

    shell(serial, 'input', 'swipe', ...point, ...point, String(ms));
  },
  tap: (x: number, y: number) => {
    shell(serial, 'input', 'tap', String(Math.round(x)), String(Math.round(y)));
  },
});

export const pressBack = (serial: string) => {
  shell(serial, 'input', 'keyevent', 'KEYCODE_BACK');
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

const parseNodes = (xml: string): UiNode[] =>
  [...xml.matchAll(/<node [^>]*>/g)].map(([tag]) => {
    const attr = (name: string) =>
      tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? '';
    const [x1, y1, x2, y2] = (attr('bounds')
      .match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/)
      ?.slice(1)
      .map(Number) ?? [0, 0, 0, 0]) as [number, number, number, number];

    return {
      bounds: [x1, y1, x2, y2],
      checkable: attr('checkable') === 'true',
      checked: attr('checked') === 'true',
      clickable: attr('clickable') === 'true',
      desc: attr('content-desc'),
      id: attr('resource-id'),
      pkg: attr('package'),
      text: attr('text').replaceAll('&amp;', '&'),
      x: (x1 + x2) / 2,
      y: (y1 + y2) / 2,
    };
  });

const dumpUi = (serial: string, windows: boolean) => {
  const path = windows
    ? '/sdcard/plate-proof-ui.xml'
    : '/sdcard/plate-proof-app.xml';
  const helper = process.env.PLATE_DEVICE_UI_DUMP_JAR;

  shell(serial, 'rm', '-f', path);
  if (helper) {
    if (!/^\/data\/local\/tmp\/[\w./-]+\.jar$/.test(helper)) {
      throw new Error('PLATE_DEVICE_UI_DUMP_JAR must name a device-local JAR.');
    }
    shell(
      serial,
      'env',
      `CLASSPATH=${helper}`,
      'app_process',
      '/system/bin',
      'WindowDump',
      path
    );
  } else {
    shell(
      serial,
      'uiautomator',
      'dump',
      ...(windows ? ['--windows'] : []),
      path
    );
  }

  const xml = adb(serial, ['exec-out', 'cat', path]);

  if (!xml.startsWith('<?xml') || !xml.includes('<node ')) {
    throw new Error('The device returned no readable UI hierarchy.');
  }
  return parseNodes(xml);
};

export const dumpApp = (serial: string) => dumpUi(serial, false);
export const dumpWindows = (serial: string) => dumpUi(serial, true);

export const clickText = async (
  serial: string,
  pattern: RegExp,
  wait = 1500
) => {
  const node = dumpApp(serial).find(
    (candidate) => pattern.test(candidate.text) || pattern.test(candidate.desc)
  );

  if (!node) throw new Error(`Setup could not find ${pattern} on screen.`);
  createDeviceTouch(serial).tap(node.x, node.y);
  await sleep(wait);
};

export const dismissChromePrompts = async (serial: string) => {
  const prompt = dumpApp(serial).find((node) => /^No thanks$/i.test(node.text));

  if (prompt) {
    createDeviceTouch(serial).tap(prompt.x, prompt.y);
    await sleep(1000);
  }
};
