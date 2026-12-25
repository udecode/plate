// Keyboard calibration for the local Android device lane.
//
// Node loads this file directly through android.ts for tooling/device/*.mjs,
// so keep only erasable TypeScript and explicit .ts relative imports.

import { createServer } from 'node:http';

import {
  acquireSerialLock,
  adb,
  createDeviceTouch,
  type DeviceKeyMap,
  dumpWindows,
  GBOARD_PACKAGE,
  keyMapPath,
  openUrl,
  releaseRunResources,
  releaseSerialLock,
  removePorts,
  requestedLanguages,
  reversePort,
  sleep,
  writeJSON,
} from './android-adb.ts';
import {
  chromeContentTop,
  gboardVersion,
  keyboardShown,
  readKeyboard,
  screenSize,
  switchKeyboardLanguage,
} from './android-keyboard.ts';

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
