import type { Metadata } from 'next';

import { AccountPageClient } from '@/app/(app)/account/account-page';

export const metadata: Metadata = {
  description:
    '使用 GitHub 登录以管理你的 Plate Founding Plus、Pro 或 Business 账户、团队 GitHub 席位、账单门户与 API 密钥。',
  robots: {
    follow: false,
    index: false,
  },
  title: '账户',
};

export default function CnAccountPage() {
  return <AccountPageClient locale="cn" />;
}
