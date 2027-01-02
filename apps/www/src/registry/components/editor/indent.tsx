'use client';

import { IndentPlugin } from 'platejs';

import { indentConfig } from './indent-config';

export const IndentKit = [IndentPlugin.configure(indentConfig)];
