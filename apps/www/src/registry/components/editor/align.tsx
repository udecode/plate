import { TextAlignPlugin } from 'platejs';

import { alignConfig } from './align-config';

export const AlignKit = [TextAlignPlugin.configure(alignConfig)] as const;
