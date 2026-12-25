import * as platejs from 'platejs';
import { readEditorSchemaContract } from 'platejs/compiler';

import { createEditorArbitrary } from '../arbitrary';
import { type KernelLawRunOptions, runKernelLawEngine } from './engine';

export const runKernelLaws = (
  plugins: readonly platejs.Plugin[],
  options: KernelLawRunOptions = {}
) =>
  runKernelLawEngine(
    { ...platejs, createEditorArbitrary, readEditorSchemaContract },
    plugins,
    options
  );
