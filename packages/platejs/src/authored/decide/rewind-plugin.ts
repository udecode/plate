import { AuthoredPolicyPort, definePlugin } from '../../core';
import type { AuthoredApi, AuthoredRewindResult } from '../contracts';
import { AuthoredPlugin } from '../plugin';
import type {
  AuthoredChange,
  AuthoredDecision,
  AuthoredResult,
  AuthoredRewindTarget,
} from '../types';
import { resolveAuthoredDecisions } from './resolve';

/** Opt-in plugin exposing authored decision resolution and rewind helpers on `editor.api.authoredRewind` and `tx.authoredRewind`. */
export const AuthoredRewindPlugin =
  /*#__PURE__*/
  definePlugin({
    api: ({ editor }) => {
      const getPort = () =>
        editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;
      return {
        canRewind: (target?: AuthoredRewindTarget): boolean =>
          getPort()?.canRewind?.(target) ?? false,
        rewind: (target?: AuthoredRewindTarget): AuthoredRewindResult =>
          getPort()?.rewind?.(target) ?? { status: 'empty' },
      };
    },
    commands: ({ editor }) => ({
      decide: (input: AuthoredDecision | readonly AuthoredDecision[]) =>
        resolveAuthoredDecisions(editor, AuthoredPlugin, input, 'decide'),
      withdraw: (
        changes: readonly AuthoredChange[]
      ): AuthoredResult | undefined =>
        resolveAuthoredDecisions(
          editor,
          AuthoredPlugin,
          { action: 'reject', changes },
          'withdraw'
        ),
    }),
    dependencies: [AuthoredPlugin],
    key: 'authoredRewind',
  });
