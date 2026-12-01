import type { Metadata } from 'next';

import { AccountPageClient } from '@/app/(app)/account/account-page';

export const metadata: Metadata = {
  description:
    'Sign in with GitHub to manage your Plate Founding Plus, Pro, or Business account, org GitHub seats, and API keys.',
  robots: {
    follow: false,
    index: false,
  },
  title: 'Account',
};

export default function CnAccountPage() {
  return <AccountPageClient />;
}
