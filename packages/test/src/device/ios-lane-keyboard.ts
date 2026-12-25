import type { DeviceLanguage } from './android';
import type { IosRunner, RunnerCommand, RunnerReply } from './ios';
import type { DeviceDriver } from './lane-runtime';
import type { DeviceWitnessKey } from './witness';

const NAMED_KEYS: Record<string, { key: DeviceWitnessKey; label: string }> = {
  ' ': { key: ' ', label: 'space' },
  '&': { key: '&', label: 'ampersand' },
  '\b': { key: 'Backspace', label: 'delete' },
  '\n': { key: 'Enter', label: 'Return' },
};

const IOS_LANGUAGES: readonly DeviceLanguage[] = ['en', 'ja', 'ko', 'zh'];

const IOS_DELETE_LABELS: Record<string, DeviceLanguage> = {
  delete: 'en',
  削除: 'ja',
  삭제: 'ko',
  删除: 'zh',
};

const iosKeyboardLanguage = (
  deleteLabel: string | undefined
): DeviceLanguage | null =>
  deleteLabel && Object.hasOwn(IOS_DELETE_LABELS, deleteLabel)
    ? IOS_DELETE_LABELS[deleteLabel]
    : null;

const describeIosKeyboard = (deleteLabel: string | undefined) => {
  const known = iosKeyboardLanguage(deleteLabel);

  if (known) return known;
  return deleteLabel ? `unknown (${deleteLabel})` : 'unknown (no delete key)';
};

export const createIosKeyboard =
  ({
    checkReply,
    runner,
    showSoftKeyboard,
  }: {
    checkReply: (reply: RunnerReply) => RunnerReply;
    runner: IosRunner;
    showSoftKeyboard?: () => Promise<void>;
  }): DeviceDriver['keyboard'] =>
  ({ gesture }) => {
    const send = async (command: RunnerCommand) =>
      checkReply(await runner.send(command));

    const restoreSoftKeyboard = async () => {
      if (!showSoftKeyboard) return false;
      await showSoftKeyboard();
      for (const deadline = Date.now() + 2000; Date.now() < deadline;) {
        const reply = await send({ action: 'keyboard' });

        if (reply.shown) return true;
        await new Promise((resolveWait) => {
          setTimeout(resolveWait, 100);
        });
      }
      return false;
    };

    const sendKeyboard = async (command: RunnerCommand) => {
      const reply = await runner.send(command);

      if (!reply.ok && reply.minimized && (await restoreSoftKeyboard())) {
        return checkReply(await runner.send(command));
      }
      return checkReply(reply);
    };

    const tapKey = (label: string, key: DeviceWitnessKey) =>
      gesture({ key, kind: 'key', label }, async () => {
        const { label: tapped = label } = await sendKeyboard({
          action: 'key',
          label,
        });

        return tapped === label
          ? undefined
          : { key: tapped, kind: 'key', label: tapped };
      });

    // A key on another panel is two switches away at most. Each switch is a
    // step of its own, because the one to the symbols panel sits where Shift
    // does and sends Shift's keydown.
    const press = async (label: string, key: DeviceWitnessKey) => {
      for (let switches = 0; switches < 2; switches++) {
        const { panelSwitch } = await sendKeyboard({ action: 'find', label });

        if (!panelSwitch) break;
        await tapKey(panelSwitch, panelSwitch === 'symbols' ? 'Shift' : null);
      }
      await tapKey(label, key);
    };

    return {
      candidates: async () => {
        const { candidates = [] } = await sendKeyboard({
          action: 'candidates',
        });

        return candidates;
      },
      languages: IOS_LANGUAGES,
      forgetPage: () => {},
      shown: async () => {
        const { shown } = await send({ action: 'keyboard' });

        return shown === true;
      },
      strip: async (candidate) => {
        const { candidates = [] } = await sendKeyboard({
          action: 'candidates',
        });
        const label = candidates.find((word) =>
          typeof candidate === 'string'
            ? word === candidate
            : candidate.test(word)
        );

        if (label === undefined) {
          throw new Error(
            `The suggestion strip shows ${candidates.join(', ') || 'nothing'}, not ${candidate}.`
          );
        }

        await gesture({ kind: 'strip', label }, async () => {
          await sendKeyboard({ action: 'candidate', label });
        });

        return label;
      },
      tap: async (label) => {
        const named = Object.values(NAMED_KEYS).find(
          (entry) => entry.label === label
        );

        await press(label, named?.key ?? (label.length === 1 ? label : null));
      },
      type: async (text) => {
        for (const character of text) {
          const named = NAMED_KEYS[character];

          await press(named?.label ?? character, named?.key ?? character);
        }
      },
      use: async (language) => {
        const seen: string[] = [];

        for (let taps = 0; taps <= IOS_LANGUAGES.length; taps++) {
          let reply = await send({ action: 'keyboard' });

          if (
            !reply.shown &&
            reply.minimized &&
            (await restoreSoftKeyboard())
          ) {
            reply = await send({ action: 'keyboard' });
          }

          const { deleteLabel, shown } = reply;

          if (!shown) {
            throw new Error('Show the keyboard before switching its language.');
          }
          if (iosKeyboardLanguage(deleteLabel) === language) return;
          seen.push(describeIosKeyboard(deleteLabel));
          if (taps === IOS_LANGUAGES.length) break;
          await sendKeyboard({ action: 'nextKeyboard' });
        }
        throw new Error(
          `The iPhone keyboard never switched to ${language}; passed ${seen.join(', ')}.`
        );
      },
    };
  };
