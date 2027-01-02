import { BOOK_DEMO_OG_ALT, renderBookDemoOgImage } from './og-card';

export const alt = BOOK_DEMO_OG_ALT;
export const size = { height: 628, width: 1200 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return renderBookDemoOgImage();
}
