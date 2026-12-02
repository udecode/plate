import type { Metadata } from 'next';

import { AccountPageClient } from './account-page';

export const metadata: Metadata = {
  description:
    'Sign in with GitHub, Google, or an email code to manage your Plate Founding Plus, Pro, or Business account, billing, org GitHub seats, and API keys.',
  robots: {
    follow: false,
    index: false,
  },
  title: 'Account',
};

export default function AccountPage() {
  return <AccountPageClient />;
}
