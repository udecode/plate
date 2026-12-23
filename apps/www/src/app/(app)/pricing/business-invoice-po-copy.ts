export const COPY = {
  cn: {
    acceptTerms:
      '我同意标准 Plate Business 年度商业许可条款（$4,990/年预付，默认异步采购，无需强制销售电话；款项到账清算后才开通私有仓库与 API 密钥权限）。',
    billingEmail: '账单接收邮箱',
    billingEmailPlaceholder: 'ap@company.com',
    companyLegalName: '公司法定全称',
    companyLegalNamePlaceholder: 'Acme Inc.',
    copied: '已复制 PO 申请单',
    copyButton: '复制申请内容',
    description:
      '填写采购单号（PO）与税号即可申请发票，默认异步处理，按需可选 15 分钟尽调沟通。',
    emailSubmit: '生成邮件发送发票 / PO 申请',
    facts: [
      { label: '计费', value: '预付年付，不含税' },
      { label: '条款', value: '标准点击条款' },
      { label: '开通', value: '款项清算到账后' },
      { label: 'Net-30、MSA/DPA、OEM', value: 'Enterprise' },
    ],
    heading: 'Business 预付年度发票与采购单（PO）',
    mailtoOpened: (po: string, email: string) =>
      `已尝试打开邮件草稿（PO ${po} → ${email}）。如果浏览器未自动唤起邮件客户端，请点击下方「复制申请内容」并发送至 ${email}。`,
    peppolNote:
      '检测到比利时企业 VAT 税号：UDECODE SRL 支持比利时 B2B 结构化电子发票（Peppol）。',
    poNumber: '采购单号（PO）',
    poNumberPlaceholder: 'PO-2026-04990',
    submitApi: '提交预付发票与 PO 申请',
    submitting: '正在提交…',
    successPrefix: '已登记预付发票申请（参考编号：',
    successSuffix:
      '）。权限将在发票款项清算（invoice.paid）后开通，未付款发票不会提前授予访问权限。',
    termsLink: '查看标准条款与许可',
    validationError:
      '请完整填写公司法定全称（2-160 字符）、有效账单邮箱、PO 单号（1-80 字符）并勾选同意标准条款。',
    vatId: 'VAT / 税号（可选）',
    vatIdPlaceholder: '例如 BE0123456789',
    vatValidationError:
      'VAT / 税号需为 3-40 位字母、数字、空格、点、连字符或斜杠。',
  },
  en: {
    acceptTerms:
      'I accept the standard Plate Business Annual Terms ($4,990/yr prepaid, async default with no required sales calls; private repo and API key access starts only after payment clears).',
    billingEmail: 'Billing / AP email',
    billingEmailPlaceholder: 'ap@company.com',
    companyLegalName: 'Company legal name',
    companyLegalNamePlaceholder: 'Acme Corp',
    copied: 'Copied PO request',
    copyButton: 'Copy request',
    description:
      'Send your PO number and VAT ID to get an invoice. Async default (no redlines or required calls; optional 15-min diligence call).',
    emailSubmit: 'Open pre-filled Invoice & PO email',
    facts: [
      { label: 'Billing', value: 'Prepaid annually, excl. VAT' },
      { label: 'Terms', value: 'Standard click-through' },
      { label: 'Access', value: 'Once payment clears' },
      { label: 'Net-30, MSA/DPA, OEM', value: 'Enterprise' },
    ],
    heading: 'Prepaid annual invoice & Purchase Order (PO)',
    mailtoOpened: (po: string, email: string) =>
      `Opened email draft for PO ${po} to ${email}. Using webmail with no local mail app? Click "Copy request" below and send it to ${email}.`,
    peppolNote:
      'Belgian VAT detected: UDECODE SRL issues domestic Belgian B2B invoices in Peppol structured e-invoicing format.',
    poNumber: 'Purchase Order (PO) number',
    poNumberPlaceholder: 'PO-2026-04990',
    submitApi: 'Request prepaid invoice ($4,990/yr)',
    submitting: 'Submitting…',
    successPrefix: 'Prepaid invoice request recorded (ref ',
    successSuffix:
      '). Access activates only once invoice payment clears (invoice.paid); unpaid invoices never provision access early.',
    termsLink: 'Standard Terms & License',
    validationError:
      'Enter a company legal name (2-160 chars), valid billing email, PO number (1-80 chars), and accept the standard Terms.',
    vatId: 'VAT / Tax ID (optional)',
    vatIdPlaceholder: 'BE0123456789',
    vatValidationError:
      'VAT / Tax ID must be 3-40 characters using only letters, digits, spaces, dots, hyphens, or slashes.',
  },
} as const;
