import { definePlugin } from '../core';

/** Opt-in plugin marking authored suggestion remapping and proposed-edit planning support. */
export const AuthoredRemapPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [],
    key: 'authoredRemap',
  });
