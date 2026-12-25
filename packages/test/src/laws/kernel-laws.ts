import * as platejs from 'platejs';
import { readEditorSchemaContract } from 'platejs/compiler';
import { htmlDeserialize, htmlSerialize } from 'platejs/html';

import { createEditorArbitrary } from '../arbitrary';
import { type KernelLawRunOptions, runKernelLawEngine } from './engine';

export const runKernelLaws = (
  plugins: readonly platejs.Plugin[],
  options: KernelLawRunOptions = {}
) =>
  runKernelLawEngine(
    {
      ...platejs,
      createEditorArbitrary,
      htmlDeserialize,
      htmlSerialize,
      readEditorSchemaContract,
    },
    plugins,
    options
  );
