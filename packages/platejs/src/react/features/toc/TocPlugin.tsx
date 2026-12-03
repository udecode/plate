import { BaseTocPlugin, tocHeadingsIndex } from '../../../features/toc/lib';
import { toReactPlugin } from '../../core';

/** React table of contents plugin adapted from `BaseTocPlugin`. */
export const TocPlugin = toReactPlugin(BaseTocPlugin);

export { tocHeadingsIndex };
