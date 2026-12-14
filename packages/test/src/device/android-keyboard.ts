// Gboard inspection, layout switching, Chrome content bounds, key-map storage,
// and keyboard calibration for the local Android device lane.
//
// Node loads this file directly through android.ts for tooling/device/*.mjs,
// so keep only erasable TypeScript and explicit .ts relative imports.

import { createServer } from 'node:http';

import {
  acquireSerialLock,
  adb,
  createDeviceTouch,
  type DeviceKey,
  type DeviceKeyboardIdentity,
  type DeviceKeyMap,
  type DeviceLanguage,
  type DevicePanel,
  dumpWindows,
  GBOARD_LAYOUTS,
  GBOARD_PACKAGE,
  keyMapPath,
  openUrl,
  type PhoneItem,
  readJSON,
  releaseRunResources,
  releaseSerialLock,
  removePorts,
  requestedLanguages,
  reversePort,
  shell,
  sleep,
  writeJSON,
} from './android-adb.ts';

export const gboardVersion = (serial: string) =>
  shell(serial, 'dumpsys', 'package', GBOARD_PACKAGE).match(
    /versionName=(\S+)/
  )?.[1] ?? 'unknown';

export const selectedSubtype = (serial: string) =>
  shell(serial, 'settings', 'get', 'secure', 'selected_input_method_subtype');

export const keyboardShown = (serial: string) =>
  shell(serial, 'dumpsys', 'input_method').includes('mInputShown=true');

export const screenSize = (serial: string) =>
  shell(serial, 'wm', 'size').match(/(\d+x\d+)\s*$/)?.[1] ?? 'unknown';

/** Screen y of Chrome's page top: the bottom of its toolbar container. */
export const chromeContentTop = (serial: string) => {
  const container = dumpWindows(serial).find(
    (node) => node.id === 'com.android.chrome:id/control_container'
  );

  return container?.bounds[3] ?? 0;
};

export const listPhoneItems = (serial: string): PhoneItem[] =>
  dumpWindows(serial)
    .filter(
      (node) =>
        node.clickable &&
        (node.text || node.desc) &&
        (node.pkg !== 'com.android.chrome' ||
          node.id.startsWith('com.android.chrome:id/')) &&
        (node.pkg !== GBOARD_PACKAGE ||
          !/:id\/(?:[A-Z]\d\d|key_pos_(?!header_).*)$/.test(node.id))
    )
    .map(({ bounds: [x1, y1, x2, y2], desc, text }) => ({
      box: [x1, y1, x2 - x1, y2 - y1],
      name: text || desc,
    }));

export const chromeContentBounds = (serial: string) => {
  const nodes = dumpWindows(serial);
  const content = nodes.find(
    (node) => node.id === 'com.android.chrome:id/compositor_view_holder'
  );
  const toolbar = nodes.find(
    (node) => node.id === 'com.android.chrome:id/control_container'
  );

  if (!content) throw new Error('Chrome has no native content rectangle.');

  return {
    bottom: Math.min(
      content.bounds[3],
      ...nodes
        .filter(
          (node) =>
            node.pkg === GBOARD_PACKAGE &&
            node.clickable &&
            node.desc &&
            node.bounds[2] > node.bounds[0] &&
            node.bounds[3] > node.bounds[1]
        )
        .map((node) => node.bounds[1])
    ),
    left: content.bounds[0],
    minTop: content.bounds[1],
    right: content.bounds[2],
    top: toolbar?.bounds[3] ?? content.bounds[1],
  };
};

/**
 * A strip chip, such as a clipboard suggestion, labels a child of its
 * clickable node, so `unclickable` also reads labeled nodes that cannot be
 * clicked.
 */
export const readKeyboard = (serial: string, { unclickable = false } = {}) => {
  const keys: Record<string, DeviceKey> = {};

  for (const node of dumpWindows(serial)) {
    if (
      node.pkg !== GBOARD_PACKAGE ||
      (!unclickable && !node.clickable) ||
      !node.desc ||
      node.bounds[2] <= node.bounds[0] ||
      node.bounds[3] <= node.bounds[1]
    ) {
      continue;
    }

    const label = /^[a-z]$/i.test(node.desc)
      ? node.desc.toLowerCase()
      : node.desc;

    if (!keys[label] || /:id\/(?:[A-D]\d{2}|key_pos_\w+)$/.test(node.id)) {
      keys[label] = { bounds: node.bounds, x: node.x, y: node.y };
    }
  }

  return keys;
};

/** Gboard's current entry, independent of Android's selected-subtype setting. */
export const keyboardIdentity = (serial: string): DeviceKeyboardIdentity => {
  const current = shell(serial, 'dumpsys', 'input_method').match(
    /\[CurrentInputMethodEntryNotification[^\]]*\]([\s\S]*?)\[\/CurrentInputMethodEntryNotification/
  )?.[1];
  const languageTag = current?.match(/^\s+languageTag = (\S+)$/m)?.[1];
  const variant = current?.match(/^\s+variant = (\S+)$/m)?.[1];
  const subtypeHashCode = current?.match(
    /^\s+subtypeHashCode = (-?\d+)$/m
  )?.[1];
  const inline = current?.match(
    /(?:^|_)enable_chinese_inline_composing_cn=(true|false)(?:_|$)/m
  )?.[1];

  if (!languageTag || !variant || !subtypeHashCode) {
    throw new Error(
      'Gboard did not report a current language, layout and subtype identity.'
    );
  }
  return {
    chineseInlineComposing: inline ? inline === 'true' : null,
    languageTag,
    subtypeHashCode,
    variant,
  };
};

const languageFor = (
  identity: DeviceKeyboardIdentity
): DeviceLanguage | null => {
  for (const language of ['en', 'ko', 'ja', 'zh'] as const) {
    const expected = GBOARD_LAYOUTS[language];

    if (
      identity.languageTag === expected.languageTag &&
      identity.variant === expected.variant
    ) {
      return language;
    }
  }
  return null;
};

/** Tap the navigation bar's input method key until Gboard shows `language`. */
export const switchKeyboardLanguage = async (
  serial: string,
  language: DeviceLanguage
) => {
  const visited: string[] = [];

  for (;;) {
    const keys = readKeyboard(serial);
    const identity = keyboardIdentity(serial);
    const layout = `${identity.languageTag}/${identity.variant}`;

    if (languageFor(identity) === language) return identity;
    // Android's switch button first jumps to the language typed last, then
    // walks the enabled order, so the start can come round before the target.
    if (visited.includes(layout, 1)) break;
    visited.push(layout);

    const switcher =
      keys['Switch input method'] ??
      keys['Next language'] ??
      keys['다음 언어'] ??
      keys['次の言語'] ??
      keys['下一种语言'];

    if (!switcher) throw new Error('Gboard shows no language key.');
    createDeviceTouch(serial).tap(switcher.x, switcher.y);
    await sleep(1200);
  }

  throw new Error(
    `Gboard did not switch to ${language}; its language key went through ${visited.join(', ')}.`
  );
};

export const readKeyMaps = (serial: string) =>
  readJSON<DeviceKeyMap[]>(keyMapPath(serial)) ?? [];

export const calibratedLanguages = (serial: string) => [
  ...new Set(readKeyMaps(serial).map((map) => map.language)),
];

/** Look up the calibrated map for the keyboard Gboard shows now; fails on a miss. */
export const currentKeyMap = (
  serial: string,
  language: DeviceLanguage,
  panel: DevicePanel = 'letters'
) => {
  const version = gboardVersion(serial);
  const screen = screenSize(serial);
  const identity = keyboardIdentity(serial);
  const map = readKeyMaps(serial).find(
    (candidate) =>
      candidate.language === language &&
      candidate.panel === panel &&
      candidate.gboardVersion === version &&
      candidate.screen === screen &&
      candidate.languageTag === identity.languageTag &&
      candidate.variant === identity.variant &&
      candidate.subtype === identity.subtypeHashCode &&
      candidate.letterLabels?.length > 0
  );

  if (map) return map;

  const calibrated = readKeyMaps(serial).filter(
    (candidate) =>
      candidate.language === language &&
      candidate.gboardVersion === version &&
      candidate.screen === screen
  );
  if (languageFor(identity) !== language) {
    throw new Error(
      `Gboard shows ${identity.languageTag}/${identity.variant}, not ${language}; switch with device.keyboard.use('${language}').`
    );
  }
  throw new Error(
    calibrated.length > 0
      ? `Gboard ${language} has no current calibrated ${panel} panel; run tooling/device/android.mjs calibrate ${serial}.`
      : `No calibrated ${language} key map for Gboard ${version} on ${screen}; run tooling/device/android.mjs calibrate ${serial}.`
  );
};

// Closes the tabs an intent opened at `url` through DevTools' HTTP endpoint,
// since an intent-opened tab has no target id the lane recorded. A failure
// only warns, so the caller's cleanup and its original error still run.
const closeTabsAt = async (serial: string, url: string) => {
  let port: string | null = null;

  try {
    port = adb(serial, [
      'forward',
      'tcp:0',
      'localabstract:chrome_devtools_remote',
    ]).trim();

    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    const tabs = (await response.json()) as Array<{ id: string; url: string }>;

    for (const tab of tabs.filter((candidate) => candidate.url === url)) {
      await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`);
    }
  } catch (error) {
    process.stderr.write(
      `Could not close the tab at ${url}: ${error instanceof Error ? error.message : String(error)}\n`
    );
  } finally {
    if (port) removePorts(serial, [`tcp:${port}`], []);
  }
};

const CALIBRATION_PAGE =
  '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><textarea autofocus style="width:90vw;height:30vh"></textarea>';

/** Record a key map for each lane language. The keyboard must show for a text field. */
export const calibrateKeyboard = async (
  serial: string,
  languages = requestedLanguages(),
  port = 8790
) => {
  acquireSerialLock(serial);

  const calibrationURL = `http://localhost:${port}/?calibrate=${Date.now()}`;

  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(CALIBRATION_PAGE);
  });

  let reversed = false;

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    reversePort(serial, port);
    reversed = true;
    openUrl(serial, calibrationURL);
    await sleep(2500);

    const width = Number(screenSize(serial).split('x')[0]);

    // The calibration textarea fills the top of the page. On a cold boot
    // Chrome can take the first tap before Gboard answers it.
    for (let tap = 0; tap < 2 && !keyboardShown(serial); tap += 1) {
      createDeviceTouch(serial).tap(width / 2, chromeContentTop(serial) + 80);
      await sleep(1500);
    }

    if (!keyboardShown(serial)) {
      throw new Error('The keyboard did not open on the calibration page.');
    }

    // Gboard announces a newly added language in a banner over the keys.
    const banner = dumpWindows(serial).find(
      (node) => node.pkg === GBOARD_PACKAGE && node.text === 'OK'
    );

    if (banner) {
      createDeviceTouch(serial).tap(banner.x, banner.y);
      await sleep(800);
    }

    const maps: DeviceKeyMap[] = [];

    for (const language of languages) {
      const identity = await switchKeyboardLanguage(serial, language);
      const letters = readKeyboard(serial);
      const mainLetters =
        language === 'ko'
          ? '비읍 지읒 디귿 기역 시옷 요 여 야 애 에 미음 니은 이응 리을 히읗 오 어 아 이 키읔 티읕 치읓 피읖 유 우 으'.split(
              ' '
            )
          : [...'abcdefghijklmnopqrstuvwxyz'];
      const letterLabels = mainLetters.filter((label) => letters[label]);
      const nodes = dumpWindows(serial);
      const control = (id: string) => {
        const label = nodes.find(
          (node) =>
            node.pkg === GBOARD_PACKAGE &&
            node.id === `${GBOARD_PACKAGE}:id/${id}`
        )?.desc;

        if (!label || !letters[label]) {
          throw new Error(`Gboard ${language} has no ${id} control.`);
        }
        return label;
      };

      if (letterLabels.length < 20) {
        throw new Error(`Gboard ${language} did not show its letter keys.`);
      }
      const entry = {
        controls: {
          backspace: control('key_pos_del'),
          enter: control('key_pos_ime_action'),
          space: control('key_pos_space'),
        },
        gboardVersion: gboardVersion(serial),
        language,
        screen: screenSize(serial),
        languageTag: identity.languageTag,
        letterLabels,
        subtype: identity.subtypeHashCode,
        variant: identity.variant,
      };

      maps.push({ ...entry, keys: letters, panel: 'letters' });

      if (language === 'en') {
        const toSymbols = letters['Symbol keyboard'];

        if (!toSymbols) throw new Error('Gboard shows no symbol key.');
        createDeviceTouch(serial).tap(toSymbols.x, toSymbols.y);
        await sleep(1200);

        const symbols = readKeyboard(serial);
        const toLetters = symbols['Letter keyboard'];

        if (!symbols['@'] || !toLetters) {
          throw new Error('Gboard did not open its symbol panel.');
        }
        maps.push({ ...entry, keys: symbols, panel: 'symbols' });
        createDeviceTouch(serial).tap(toLetters.x, toLetters.y);
        await sleep(1200);
      }
    }

    await switchKeyboardLanguage(serial, 'en');
    writeJSON(keyMapPath(serial), maps);
    return maps;
  } finally {
    if (reversed) await closeTabsAt(serial, calibrationURL);
    server.closeAllConnections();
    server.close();
    releaseRunResources(serial, {
      closedTargets: [],
      forwards: [],
      reverses: reversed ? [`tcp:${port}`] : [],
    });
    releaseSerialLock(serial);
  }
};
