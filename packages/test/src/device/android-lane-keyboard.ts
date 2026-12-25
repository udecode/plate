import {
  calibratedLanguages,
  type createDeviceTouch,
  currentKeyMap,
  type DeviceKeyMap,
  type DeviceLanguage,
  type DevicePanel,
  keyboardIdentity,
  keyboardShown,
  readKeyboard,
  switchKeyboardLanguage,
} from './android';
import type { DeviceDriver, DeviceKeyboard } from './lane-runtime';
import type { DeviceWitnessKey } from './witness';

const KOREAN_KEYS: Record<string, string> = {
  ㄱ: '기역',
  ㄴ: '니은',
  ㄷ: '디귿',
  ㄹ: '리을',
  ㅁ: '미음',
  ㅂ: '비읍',
  ㅅ: '시옷',
  ㅇ: '이응',
  ㅈ: '지읒',
  ㅊ: '치읓',
  ㅋ: '키읔',
  ㅌ: '티읕',
  ㅍ: '피읖',
  ㅎ: '히읗',
  ㅏ: '아',
  ㅐ: '애',
  ㅑ: '야',
  ㅓ: '어',
  ㅔ: '에',
  ㅕ: '여',
  ㅗ: '오',
  ㅛ: '요',
  ㅜ: '우',
  ㅠ: '유',
  ㅡ: '으',
  ㅣ: '이',
};

const SYMBOL_KEYS: Record<string, string> = {
  '!': 'Exclamation',
  '#': 'Number sign',
  '&': '&amp;',
  "'": 'Apostrophe',
  '(': 'Left parenthesis',
  ')': 'Right parenthesis',
  '+': 'Plus',
  '-': 'Dash',
  '/': 'slash',
  ':': 'Colon',
  ';': 'Semicolon',
  '?': 'Question mark',
  _: 'underline',
};

const STRIP_CHROME =
  /^(Open features menu|Use voice typing|Settings|Clipboard|Theme settings)$|emoji$/;

const keyProduced = (
  controls: DeviceKeyMap['controls'],
  label: string
): DeviceWitnessKey => {
  if (label === controls.backspace) return 'Backspace';
  return label === controls.enter ? 'Enter' : 'Unidentified';
};

export const createAndroidKeyboard =
  ({
    serial,
    touch,
  }: {
    serial: string;
    touch: ReturnType<typeof createDeviceTouch>;
  }): DeviceDriver['keyboard'] =>
  ({ gesture, steps, trace }) => {
    let language: DeviceLanguage = 'en';
    let pinyinCandidatePending = false;

    const externalPinyin = () => {
      const identity = keyboardIdentity(serial);

      return (
        identity.languageTag === 'zh-CN' &&
        identity.variant === 'qwerty' &&
        identity.chineseInlineComposing === false
      );
    };

    const keyMap = (): DeviceKeyMap => currentKeyMap(serial, language);

    const confirmKeyboard = () => {
      if (!keyboardShown(serial)) {
        throw new Error(
          'The soft keyboard is not shown; touch the editor first.'
        );
      }

      const map = keyMap();
      const visible = readKeyboard(serial);

      if (!map.letterLabels.every((label) => visible[label])) {
        throw new Error(
          `Gboard does not show the ${language} letter panel; switch with device.keyboard.use('${language}').`
        );
      }

      return map;
    };

    const tapKey = async (
      map: DeviceKeyMap,
      label: string,
      produces: DeviceWitnessKey
    ) => {
      const key = map.keys[label];

      if (!key) {
        throw new Error(`The ${language} key map has no "${label}" key.`);
      }

      const pinyin = language === 'zh' && externalPinyin();
      const silentLetter = pinyin && /^[a-z]$/.test(label);
      let dismissesPredictions = false;

      if (
        pinyin &&
        pinyinCandidatePending &&
        label === map.controls.backspace
      ) {
        const visible = readKeyboard(serial);
        const letterTop = Math.min(
          ...map.letterLabels.map((letter) => visible[letter]?.bounds[1] ?? 0)
        );

        dismissesPredictions =
          !visible['打开功能菜单'] &&
          Object.entries(visible).some(
            ([candidate, bounds]) =>
              /^\p{Script=Han}+$/u.test(candidate) &&
              bounds.bounds[3] <= letterTop
          );
      }
      pinyinCandidatePending = false;

      await gesture(
        {
          key: silentLetter || dismissesPredictions ? null : produces,
          kind: 'key',
          label,
        },
        () => touch.tap(key.x, key.y)
      );
      if (dismissesPredictions && !readKeyboard(serial)['打开功能菜单']) {
        throw new Error(
          'Gboard Pinyin did not dismiss its prediction strip after Backspace.'
        );
      }
    };

    const switchPanel = async (target: DevicePanel) => {
      const from = currentKeyMap(
        serial,
        language,
        target === 'symbols' ? 'letters' : 'symbols'
      );

      await tapKey(
        from,
        target === 'symbols' ? 'Symbol keyboard' : 'Letter keyboard',
        null
      );

      const visible = readKeyboard(serial);
      const shown =
        target === 'symbols'
          ? Boolean(visible['@'])
          : keyMap().letterLabels.every((label) => visible[label]);

      if (!shown) {
        throw new Error(`Gboard did not show its ${target} panel.`);
      }

      return target;
    };

    const readStripCandidates = () => {
      const nodes = readKeyboard(serial, { unclickable: true });
      const map = currentKeyMap(serial, language);
      const letterTops = map.letterLabels.map((label) => {
        const key = nodes[label];

        if (!key) {
          throw new Error(
            `Gboard ${language} is missing its calibrated "${label}" letter key.`
          );
        }
        return key.bounds[1];
      });

      if (letterTops.length === 0) {
        throw new Error('Strip taps need calibrated letter keys.');
      }

      const letterTop = Math.min(...letterTops);

      return Object.entries(nodes).filter(
        ([label, key]) =>
          key.bounds[3] <= letterTop && !STRIP_CHROME.test(label)
      );
    };

    const strip: DeviceKeyboard['strip'] = async (candidate) => {
      const shown = readStripCandidates();
      const match = shown.find(([label]) =>
        typeof candidate === 'string'
          ? label === candidate
          : candidate.test(label)
      );

      if (!match) {
        throw new Error(
          `The suggestion strip shows ${shown.map(([label]) => label).join(', ') || 'nothing'}, not ${candidate}.`
        );
      }

      const [label, key] = match;

      await gesture({ kind: 'strip', label }, () => touch.tap(key.x, key.y));
      pinyinCandidatePending = false;
      if (language === 'zh' && externalPinyin()) {
        const step = steps().at(-1);
        const events = await trace();

        pinyinCandidatePending = events.some(
          (event) =>
            step &&
            event.seq >= step.seqStart &&
            event.seq < step.seqEnd &&
            event.isTrusted &&
            (event.type === 'beforeinput' || event.type === 'input') &&
            event.inputType === 'insertText' &&
            Boolean(event.data)
        );
      }
      return label;
    };

    return {
      candidates: async () => readStripCandidates().map(([label]) => label),
      languages: calibratedLanguages(serial),
      forgetPage: () => {
        pinyinCandidatePending = false;
      },
      shown: async () => keyboardShown(serial),
      strip,
      tap: async (label) => {
        const map = confirmKeyboard();

        await tapKey(map, label, keyProduced(map.controls, label));
      },
      type: async (text) => {
        const letters = confirmKeyboard();
        const named: Record<string, string> = {
          ...(language === 'ko' ? KOREAN_KEYS : {}),
          ' ': letters.controls.space,
          '\b': letters.controls.backspace,
          '\n': letters.controls.enter,
        };
        let panel: DevicePanel = 'letters';

        for (const character of text) {
          const label = named[character] ?? character;

          if (letters.keys[label]) {
            if (panel === 'symbols') panel = await switchPanel('letters');
            await tapKey(letters, label, keyProduced(letters.controls, label));
            continue;
          }

          const symbols = currentKeyMap(serial, language, 'symbols');
          const symbol = [SYMBOL_KEYS[character], character].find(
            (name) => name && symbols.keys[name]
          );

          if (!symbol) {
            throw new Error(
              `Gboard ${language} has no key for "${character}".`
            );
          }
          if (panel === 'letters') panel = await switchPanel('symbols');
          await tapKey(symbols, symbol, 'Unidentified');
          panel = readKeyboard(serial)['@'] ? 'symbols' : 'letters';
        }

        if (panel === 'symbols') await switchPanel('letters');
      },
      use: async (next) => {
        if (!keyboardShown(serial)) {
          throw new Error('Show the keyboard before switching its language.');
        }

        const identity = await switchKeyboardLanguage(serial, next);

        language = next;
        pinyinCandidatePending = false;
        if (keyMap().subtype !== identity.subtypeHashCode) {
          throw new Error(
            `Gboard selected subtype ${identity.subtypeHashCode} for ${next}.`
          );
        }
      },
    };
  };
