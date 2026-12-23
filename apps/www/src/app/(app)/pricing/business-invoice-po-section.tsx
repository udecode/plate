'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  PLATE_API_URL,
  PLATE_SALES_EMAIL,
  PRICING_CHECKOUT_FLAGS,
} from '@/lib/pricing';
import { hrefWithLocale } from '@/lib/withLocale';

import { COPY } from './business-invoice-po-copy';
import { formatAnnualPrice, type PricingLocale } from './pricing-cta';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VAT_ID_RE = /^[A-Z0-9][A-Z0-9 .\-/]{2,39}$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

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
  const companyInputRef = React.useRef<HTMLInputElement>(null);
  const emailInputRef = React.useRef<HTMLInputElement>(null);
  const poInputRef = React.useRef<HTMLInputElement>(null);
  const vatInputRef = React.useRef<HTMLInputElement>(null);
  const termsCheckboxRef = React.useRef<HTMLButtonElement>(null);

  const clearFeedback = () => {
    if (error) setError(null);
    if (mailtoSentPo) setMailtoSentPo(null);
    if (referenceCode) setReferenceCode(null);
  };

  const stripeLive = PRICING_CHECKOUT_FLAGS.businessStripeHandoff;
  const trimmedCompany = companyLegalName.trim();
  const trimmedEmail = billingEmail.trim();
  const trimmedPo = poNumber.trim();
  const trimmedVat = vatId.trim();
  const normalizedVat = trimmedVat.toUpperCase();
  const showPeppolNote = isBelgianVat(trimmedVat);
  const invalidFields = {
    acceptTerms: !acceptTerms,
    billingEmail:
      !trimmedEmail ||
      trimmedEmail.length > 254 ||
      hasControlChar(trimmedEmail) ||
      !EMAIL_RE.test(trimmedEmail),
    companyLegalName:
      trimmedCompany.length < 2 ||
      trimmedCompany.length > 160 ||
      hasControlChar(trimmedCompany),
    poNumber:
      trimmedPo.length < 1 ||
      trimmedPo.length > 80 ||
      hasControlChar(trimmedPo),
    vatId:
      trimmedVat.length > 0 &&
      (hasControlChar(trimmedVat) || !VAT_ID_RE.test(normalizedVat)),
  };

  const formattedBody = React.useMemo(
    () =>
      [
        'Plate Business - Prepaid Annual Invoice & PO Request ($4,990/yr)',
        '',
        `Company legal name: ${companyLegalName.trim()}`,
        `Billing email: ${billingEmail.trim()}`,
        `PO number: ${poNumber.trim()}`,
        `VAT / Tax ID: ${vatId.trim() || 'N/A'}`,
        `Belgian B2B Peppol e-invoice needed: ${showPeppolNote ? 'Yes (BE VAT)' : 'No'}`,
        'Plan: Plate Business Annual ($4,990/yr excl. VAT, 1 org unlimited devs & own apps)',
        'Terms: Standard click-through Plate Business Terms accepted (prepaid; access provisions on cleared payment; async default).',
      ].join('\n'),
    [billingEmail, companyLegalName, poNumber, showPeppolNote, vatId]
  );

  const mailtoHref = React.useMemo(() => {
    const subject = `Plate Business Prepaid Annual Invoice ($4,990/yr)${poNumber.trim() ? ` - PO ${poNumber.trim()}` : ''}`;
    return `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(formattedBody)}`;
  }, [formattedBody, poNumber]);

  const validate = () => {
    const firstInvalidRef = invalidFields.companyLegalName
      ? companyInputRef
      : invalidFields.billingEmail
        ? emailInputRef
        : invalidFields.poNumber
          ? poInputRef
          : invalidFields.vatId
            ? vatInputRef
            : invalidFields.acceptTerms
              ? termsCheckboxRef
              : null;

    if (firstInvalidRef) {
      setError(
        firstInvalidRef === vatInputRef
          ? t.vatValidationError
          : t.validationError
      );
      firstInvalidRef.current?.focus();
      return false;
    }
    setError(null);
    return true;
  };

  const handleCopyRequest = () => {
    if (!validate()) return;
    copyToClipboard(formattedBody);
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
      className="mt-10 grid scroll-mt-24 overflow-hidden rounded-xl border bg-card lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]"
      data-business-invoice-po
      id="business-invoice"
    >
      <div className="border-b bg-muted/30 p-5 md:p-6 lg:border-r lg:border-b-0">
        <h3 className="text-base font-semibold tracking-tight text-balance">
          {t.heading}
        </h3>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">
          {t.description}
        </p>
        <p className="mt-5 text-3xl font-semibold tracking-tight tabular-nums">
          {formatAnnualPrice('business', locale)}
        </p>
        <dl className="mt-4 divide-y border-t text-xs *:last:pb-0">
          {t.facts.map((fact) => (
            <div
              key={fact.label}
              className="flex items-baseline justify-between gap-4 py-2.5"
            >
              <dt className="text-muted-foreground">{fact.label}</dt>
              <dd className="text-right font-medium">{fact.value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <form className="flex flex-col" noValidate onSubmit={handleSubmit}>
        <div className="grid gap-4 p-5 sm:grid-cols-2 md:p-6">
          <div className="space-y-2">
            <Label className="text-xs" htmlFor="po-company-name">
              {t.companyLegalName}
            </Label>
            <Input
              ref={companyInputRef}
              aria-describedby={error ? 'po-form-error' : undefined}
              aria-invalid={Boolean(error && invalidFields.companyLegalName)}
              className="scroll-mt-24"
              id="po-company-name"
              maxLength={160}
              placeholder={t.companyLegalNamePlaceholder}
              required
              value={companyLegalName}
              onChange={(e) => {
                clearFeedback();
                setCompanyLegalName(e.target.value);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label className="text-xs" htmlFor="po-billing-email">
              {t.billingEmail}
            </Label>
            <Input
              ref={emailInputRef}
              aria-describedby={error ? 'po-form-error' : undefined}
              aria-invalid={Boolean(error && invalidFields.billingEmail)}
              className="scroll-mt-24"
              id="po-billing-email"
              maxLength={254}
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
          <div className="space-y-2">
            <Label className="text-xs" htmlFor="po-number">
              {t.poNumber}
            </Label>
            <Input
              ref={poInputRef}
              aria-describedby={error ? 'po-form-error' : undefined}
              aria-invalid={Boolean(error && invalidFields.poNumber)}
              className="scroll-mt-24"
              id="po-number"
              maxLength={80}
              placeholder={t.poNumberPlaceholder}
              required
              value={poNumber}
              onChange={(e) => {
                clearFeedback();
                setPoNumber(e.target.value);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label className="text-xs" htmlFor="po-vat-id">
              {t.vatId}
            </Label>
            <Input
              ref={vatInputRef}
              aria-describedby={error ? 'po-form-error' : undefined}
              aria-invalid={Boolean(error && invalidFields.vatId)}
              className="scroll-mt-24"
              id="po-vat-id"
              maxLength={40}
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

          <div className="relative flex items-start gap-2.5 sm:col-span-2">
            <Checkbox
              ref={termsCheckboxRef}
              aria-describedby={error ? 'po-form-error' : undefined}
              aria-invalid={Boolean(error && invalidFields.acceptTerms)}
              checked={acceptTerms}
              className="mt-0.5 scroll-mt-24"
              id="po-accept-terms"
              onCheckedChange={(checked) => {
                clearFeedback();
                setAcceptTerms(checked === true);
              }}
            />
            <Label
              className="text-xs leading-relaxed font-normal text-muted-foreground"
              htmlFor="po-accept-terms"
            >
              {t.acceptTerms}
            </Label>
          </div>

          {error && (
            <p
              className="text-xs font-medium text-destructive sm:col-span-2"
              id="po-form-error"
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
        </div>

        <div className="mt-auto flex flex-wrap items-center gap-2 border-t px-5 py-4 md:px-6">
          <Button
            className="w-full sm:w-auto"
            disabled={submitting}
            type="submit"
          >
            {submitting
              ? t.submitting
              : stripeLive
                ? t.submitApi
                : t.emailSubmit}
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
          </Button>
          <Button
            className="w-full sm:w-auto"
            type="button"
            variant="outline"
            onClick={handleCopyRequest}
          >
            {isCopied ? (
              <CheckIcon aria-hidden className="size-3.5" />
            ) : (
              <CopyIcon aria-hidden className="size-3.5" />
            )}
            {isCopied ? t.copied : t.copyButton}
          </Button>
          <Link
            className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:py-2 sm:ml-auto"
            href={hrefWithLocale('/docs/license', locale)}
          >
            {t.termsLink}
            <ArrowRightIcon aria-hidden className="size-3" />
          </Link>
        </div>
      </form>
    </div>
  );
}
