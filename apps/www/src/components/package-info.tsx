import type React from 'react';

export function PackageInfo({ children }: { children: React.ReactNode }) {
  return <div className="not-first:mt-12">{children}</div>;
}
