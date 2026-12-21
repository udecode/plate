'use client';

import {
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
  FileSpreadsheetIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  PLATE_API_URL,
  PLATE_SALES_EMAIL,
  PRICING_CHECKOUT_FLAGS,
} from '@/lib/pricing';

import type { PricingLocale } from './pricing-deliverables';

const COPY = {
  cn: {
    acceptTerms:
      '我同意标准 Plate Business 年度商业许可条款（$4,990/年预付，无销售电话；款项到账清算后立即开通 plate-plus 与 pk_plate_* 权限）。',
    badge: '预付年付发票 + PO · $4,990/年',
    billingEmail: '账单接收邮箱',
    billingEmailPlaceholder: 'ap@company.com',
    companyLegalName: '公司法定全称',
    companyLegalNamePlaceholder: 'Acme Inc.',
    copied: '已复制 PO 申请单',
    copyButton: '复制申请内容',
    description:
      '无需销售电话或定制合同。填写采购单号（PO）与税号即可按标准点击条款申请 $4,990/年预付年度发票；款项清算到账后开通权限。如需 Net-30 账期、定制 MSA/DPA 或 OEM 授权，请联系 Enterprise。',
    emailSubmit: '生成邮件发送发票 / PO 申请',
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
      '请完整填写公司法定全称、有效账单邮箱、PO 单号并勾选同意标准条款。',
    vatId: 'VAT / 税号（可选）',
    vatIdPlaceholder: '例如 BE0123.456.789 或 DE123456789',
  },
  en: {
    acceptTerms:
      'I accept the standard Plate Business Annual Terms ($4,990/yr prepaid, zero sales calls; plate-plus and pk_plate_* access provisions only after payment clears).',
    badge: 'Prepaid Annual Invoice & PO · $4,990/yr',
    billingEmail: 'Billing / AP email',
    billingEmailPlaceholder: 'ap@company.com',
    companyLegalName: 'Company legal name',
    companyLegalNamePlaceholder: 'Acme Corp',
    copied: 'Copied PO request',
    copyButton: 'Copy request',
    description:
      'Skip sales calls and redlines. Request a prepaid $4,990/yr Business invoice with your PO number and VAT ID under standard click-through Terms. Access provisions strictly on cleared payment. Net-30 credit terms, custom MSA/DPA, and OEM stay in Enterprise.',
    emailSubmit: 'Open pre-filled Invoice & PO email',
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
      'Enter company legal name, a valid billing email, PO number, and accept the standard Terms.',
    vatId: 'VAT / Tax ID (optional)',
    vatIdPlaceholder: 'e.g. BE0123.456.789 or DE123456789',
  },
} as const;

function isBelgianVat(value: string): boolean {
  const compact = value.trim().replace(/[\s.-]+/g, '');
  return /^BE(?:[01]\d{9}|\d{9})$/i.test(compact);
}

export function BusinessInvoicePoSection({
  locale,
}: {
  locale: PricingLocale;
}) {
  const t = COPY[locale];
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [companyLegalName, setCompanyLegalName] = React.useState('');
  const [billingEmail, setBillingEmail] = React.useState('');
  const [poNumber, setPoNumber] = React.useState('');
  const [vatId, setVatId] = React.useState('');
  const [acceptTerms, setAcceptTerms] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [mailtoSentPo, setMailtoSentPo] = React.useState<string | null>(null);
  const [referenceCode, setReferenceCode] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const clearFeedback = () => {
    if (error) setError(null);
    if (mailtoSentPo) setMailtoSentPo(null);
    if (referenceCode) setReferenceCode(null);
  };

  const stripeLive = PRICING_CHECKOUT_FLAGS.businessStripeHandoff;
  const showPeppolNote = isBelgianVat(vatId);

  const formattedBody = React.useMemo(
    () =>
      [
        'Plate Business — Prepaid Annual Invoice & PO Request ($4,990/yr)',
        '',
        `Company legal name: ${companyLegalName.trim() || '[Company legal name]'}`,
        `Billing email: ${billingEmail.trim() || '[ap@company.com]'}`,
        `PO number: ${poNumber.trim() || '[PO-2026-001]'}`,
        `VAT / Tax ID: ${vatId.trim() || 'N/A'}`,
        `Belgian B2B Peppol e-invoice needed: ${showPeppolNote ? 'Yes (BE VAT)' : 'No'}`,
        'Plan: Plate Business Annual ($4,990/yr excl. VAT, 1 org unlimited devs & own apps)',
        acceptTerms
          ? 'Terms: Standard click-through Plate Business Terms accepted (prepaid; access provisions on cleared payment; zero sales calls).'
          : 'Terms: Pending buyer confirmation of standard Plate Business Terms (https://platejs.org/terms).',
      ].join('\n'),
    [
      acceptTerms,
      billingEmail,
      companyLegalName,
      poNumber,
      showPeppolNote,
      vatId,
    ]
  );

  const mailtoHref = React.useMemo(() => {
    const subject = `Plate Business Prepaid Annual Invoice ($4,990/yr)${poNumber.trim() ? ` — PO ${poNumber.trim()}` : ''}`;
    return `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(formattedBody)}`;
  }, [formattedBody, poNumber]);

  const validate = () => {
    if (
      companyLegalName.trim().length < 2 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(billingEmail.trim()) ||
      poNumber.trim().length < 1 ||
      !acceptTerms
    ) {
      setError(t.validationError);
      return false;
    }
    setError(null);
    return true;
  };

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!validate()) return;

    if (!stripeLive) {
      setMailtoSentPo(poNumber.trim());
      window.location.href = mailtoHref;
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`${PLATE_API_URL}/billing/invoice-request`, {
        body: JSON.stringify({
          acceptTerms: true,
          billingEmail: billingEmail.trim(),
          companyLegalName: companyLegalName.trim(),
          poNumber: poNumber.trim(),
          ...(vatId.trim() ? { vatId: vatId.trim() } : {}),
        }),
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        referenceCode?: string;
      };
      if (!response.ok || !data.referenceCode) {
        setError(data.error ?? t.validationError);
        return;
      }
      setReferenceCode(data.referenceCode);
    } catch {
      setError(t.validationError);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="mt-6 scroll-mt-24 rounded-xl border bg-card p-5"
      data-business-invoice-po
      id="business-invoice"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-2xl">
          <p className="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
            <FileSpreadsheetIcon aria-hidden className="size-3.5" />
            {t.badge}
          </p>
          <h3 className="mt-1.5 text-base font-semibold tracking-tight">
            {t.heading}
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t.description}
          </p>
        </div>
        <Link
          className="shrink-0 text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
          href="/docs/license"
        >
          {t.termsLink}
        </Link>
      </div>

      <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={handleSubmit}>
        <div className="space-y-1.5">
          <Label className="text-xs" htmlFor="po-company-name">
            {t.companyLegalName}
          </Label>
          <Input
            id="po-company-name"
            placeholder={t.companyLegalNamePlaceholder}
            required
            value={companyLegalName}
            onChange={(e) => {
              clearFeedback();
              setCompanyLegalName(e.target.value);
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs" htmlFor="po-billing-email">
            {t.billingEmail}
          </Label>
          <Input
            id="po-billing-email"
            placeholder={t.billingEmailPlaceholder}
            required
            type="email"
            value={billingEmail}
            onChange={(e) => {
              clearFeedback();
              setBillingEmail(e.target.value);
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs" htmlFor="po-number">
            {t.poNumber}
          </Label>
          <Input
            id="po-number"
            placeholder={t.poNumberPlaceholder}
            required
            value={poNumber}
            onChange={(e) => {
              clearFeedback();
              setPoNumber(e.target.value);
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs" htmlFor="po-vat-id">
            {t.vatId}
          </Label>
          <Input
            id="po-vat-id"
            placeholder={t.vatIdPlaceholder}
            value={vatId}
            onChange={(e) => {
              clearFeedback();
              setVatId(e.target.value);
            }}
          />
        </div>

        {showPeppolNote && (
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground sm:col-span-2">
            {t.peppolNote}
          </p>
        )}

        <label className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground sm:col-span-2">
          <input
            checked={acceptTerms}
            className="mt-0.5 size-4 shrink-0 rounded border-input"
            type="checkbox"
            onChange={(e) => {
              clearFeedback();
              setAcceptTerms(e.target.checked);
            }}
          />
          <span>{t.acceptTerms}</span>
        </label>

        {error && (
          <p
            className="text-xs font-medium text-rose-600 sm:col-span-2 dark:text-rose-400"
            role="alert"
          >
            {error}
          </p>
        )}

        {mailtoSentPo && (
          <p
            className="rounded-md border border-emerald-600/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 sm:col-span-2 dark:text-emerald-300"
            role="status"
          >
            {t.mailtoOpened(mailtoSentPo, PLATE_SALES_EMAIL)}
          </p>
        )}

        {referenceCode && (
          <p
            className="rounded-md border border-emerald-600/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 sm:col-span-2 dark:text-emerald-300"
            role="status"
          >
            {t.successPrefix}
            <code className="font-mono font-semibold">{referenceCode}</code>
            {t.successSuffix}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1 sm:col-span-2">
          <Button disabled={submitting} size="sm" type="submit">
            {submitting
              ? t.submitting
              : stripeLive
                ? t.submitApi
                : t.emailSubmit}
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
          </Button>
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => copyToClipboard(formattedBody)}
          >
            {isCopied ? (
              <CheckIcon aria-hidden className="size-3.5" />
            ) : (
              <CopyIcon aria-hidden className="size-3.5" />
            )}
            {isCopied ? t.copied : t.copyButton}
          </Button>
        </div>
      </form>
    </div>
  );
}
