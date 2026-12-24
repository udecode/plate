import { definePlugin } from '../../core';
import { AuthoredPlugin } from '../plugin';

/** Opt-in plugin marking authored decision resolution and rewind support. */
export const AuthoredRewindPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [],
    key: 'authoredRewind',
    requires: [AuthoredPlugin],
  });
