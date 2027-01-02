export {
  type AABB,
  aabbContains,
  aabbExpand,
  boundsOf,
  polygonBounds,
  lineSide,
  segmentGap,
  aabbFromRect,
  rectFromAabb,
} from './geometry';
export { createSpatialTree } from './rtree';
export { snapBoundsMove, snapBoundsResize, type SnapGuide } from './snapping';
export { PenTrack, simulatedPressure, strokeOutline } from './stroke';
