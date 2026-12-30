import './plite-host.css';
import type { ReactNode } from 'react';

export const metadata = {
  title: 'Plite Device Host',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
