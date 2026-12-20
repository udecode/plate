import { createHighlightDecorationDriver } from './highlights';

// A direct re-export makes bundlers load the lazy mount driver on startup.
export default createHighlightDecorationDriver;
