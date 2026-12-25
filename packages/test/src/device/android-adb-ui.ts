// Real touch input and Android UI hierarchy inspection for the local Android
// device lane.
//
// Node loads this file directly through android.ts for tooling/device/*.mjs,
// so keep only erasable TypeScript and explicit .ts relative imports.

import { adb, shell, sleep, type UiNode } from './android-adb-shell.ts';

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
