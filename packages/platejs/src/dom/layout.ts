// What a layout of pages takes from the view. It stays out of the `platejs/dom` barrel, so nobody else loads it.
export { type ViewportPolicy, type VirtualRows, virtual } from '../kernel/view';
export {
  ancestors,
  blockAt,
  ends,
  onPaper,
  placeAt,
  required,
  type Sketch,
  type SketchSpec,
  sketch,
} from '../kernel/view/parts';
