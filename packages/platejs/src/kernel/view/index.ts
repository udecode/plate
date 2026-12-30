import { mount as engineMount } from '../engine/view';
import type { Mount } from './types';

export type {
  ContentSlice,
  Coverage,
  Decoration,
  ForeignSurfaceRegistry,
  InputIntent,
  Mount,
  MountedView,
  MountOptions,
  NodeView,
  RowCounts,
  Transfer,
  ViewHooks,
  ViewportPolicy,
} from './types';

const mount: Mount = engineMount;

export { mount };
