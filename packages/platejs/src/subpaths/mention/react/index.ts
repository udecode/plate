import { BaseMentionPlugin } from '../../../features/mention';
import { toReactPlugin } from '../../react';

/** React plugin for inline mention elements. */
export const MentionPlugin = toReactPlugin(BaseMentionPlugin);
