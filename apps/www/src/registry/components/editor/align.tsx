import { TextAlignPlugin } from 'platejs/react';

import { alignConfig } from './align-config';

export const AlignKit = [TextAlignPlugin.configure(alignConfig)] as const;
