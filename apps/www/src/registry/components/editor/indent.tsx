'use client';

import { IndentPlugin } from 'platejs/react';

import { indentConfig } from './indent-config';

export const IndentKit = [IndentPlugin.configure(indentConfig)];
