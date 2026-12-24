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
import { DialogDescription, DialogTitle } from '@/components/ui/dialog';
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
import {
  type BusinessInvoicePoFormInput,
  INVOICE_PO_LIMITS,
  validateBusinessInvoicePoForm,
} from './business-invoice-po-validation';
import { formatAnnualPrice, type PricingLocale } from './pricing-cta';

export const EMPTY_INVOICE_PO_FORM: BusinessInvoicePoFormInput = {
  acceptTerms: false,
  billingEmail: '',
  companyLegalName: '',
  poNumber: '',
  vatId: '',
};

const createLocalRequestKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;

export function BusinessInvoicePoSection({
  form,
  getRequestKey: controlledGetRequestKey,
  locale,
  onFormChange,
  onReferenceCodeChange,
  onRenewRequestKey,
  onSubmittingChange,
  referenceCode: controlledReferenceCode,
  submitting: controlledSubmitting,
}: {
  form: BusinessInvoicePoFormInput;
  getRequestKey?: () => string;
  locale: PricingLocale;
  onFormChange: React.Dispatch<
    React.SetStateAction<BusinessInvoicePoFormInput>
  >;
  onReferenceCodeChange?: React.Dispatch<React.SetStateAction<string | null>>;
  onRenewRequestKey?: () => void;
  onSubmittingChange?: React.Dispatch<React.SetStateAction<boolean>>;
  referenceCode?: string | null;
  submitting?: boolean;
}) {
  const t = COPY[locale];
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const { acceptTerms, billingEmail, companyLegalName, poNumber, vatId } = form;
  const [error, setError] = React.useState<string | null>(null);
  const [mailtoSentPo, setMailtoSentPo] = React.useState<string | null>(null);
  const [localReferenceCode, setLocalReferenceCode] = React.useState<
    string | null
  >(null);
  const localRequestKeyRef = React.useRef<string | null>(null);
  const [localSubmitting, setLocalSubmitting] = React.useState(false);
  const referenceCode =
    controlledReferenceCode !== undefined
      ? controlledReferenceCode
      : localReferenceCode;
  const setReferenceCode = onReferenceCodeChange ?? setLocalReferenceCode;
  const getRequestKey =
    controlledGetRequestKey ??
    (() => {
      localRequestKeyRef.current ??= createLocalRequestKey();
      return localRequestKeyRef.current;
    });
  const renewRequestKey =
    onRenewRequestKey ??
    (() => {
      localRequestKeyRef.current = createLocalRequestKey();
    });
  const submitting =
    controlledSubmitting !== undefined ? controlledSubmitting : localSubmitting;
  const setSubmitting = onSubmittingChange ?? setLocalSubmitting;
  const companyInputRef = React.useRef<HTMLInputElement>(null);
  const emailInputRef = React.useRef<HTMLInputElement>(null);
  const poInputRef = React.useRef<HTMLInputElement>(null);
  const vatInputRef = React.useRef<HTMLInputElement>(null);
  const termsCheckboxRef = React.useRef<HTMLButtonElement>(null);

  const updateForm = (patch: Partial<BusinessInvoicePoFormInput>) => {
    setError(null);
    setMailtoSentPo(null);
    setReferenceCode(null);
    renewRequestKey();
    onFormChange((current) => ({ ...current, ...patch }));
  };

  const stripeLive = PRICING_CHECKOUT_FLAGS.businessStripeHandoff;
  const validation = validateBusinessInvoicePoForm(form);
  const { firstInvalidField, invalidFields, showPeppolNote } = validation;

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
    const fieldRefs = {
      acceptTerms: termsCheckboxRef,
      billingEmail: emailInputRef,
      companyLegalName: companyInputRef,
      poNumber: poInputRef,
      vatId: vatInputRef,
    } as const;

    if (firstInvalidField) {
      setError(
        firstInvalidField === 'vatId' ? t.vatValidationError : t.validationError
      );
      fieldRefs[firstInvalidField].current?.focus();
      return null;
    }
    setError(null);
    return validation.normalized;
  };

  const handleCopyRequest = () => {
    if (!validate()) return;
    copyToClipboard(formattedBody);
  };

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || (stripeLive && referenceCode)) return;
    const payload = validate();
    if (!payload) return;

    if (!stripeLive) {
      setMailtoSentPo(payload.poNumber);
      window.location.href = mailtoHref;
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`${PLATE_API_URL}/billing/invoice-request`, {
        body: JSON.stringify({
          acceptTerms: payload.acceptTerms,
          billingEmail: payload.billingEmail,
          companyLegalName: payload.companyLegalName,
          poNumber: payload.poNumber,
          requestKey: getRequestKey(),
          ...(payload.vatId ? { vatId: payload.vatId } : {}),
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
      className="grid md:grid-cols-[18.5rem_minmax(0,1fr)]"
      data-business-invoice-po
      id="business-invoice"
    >
      <div className="flex flex-col border-b bg-muted/30 p-5 md:border-r md:border-b-0 md:p-6">
        <DialogTitle className="pr-8 text-base leading-snug tracking-tight text-balance md:pr-0">
          {t.heading}
        </DialogTitle>
        <DialogDescription className="mt-1.5 text-[13px] leading-relaxed text-pretty">
          {t.description}
        </DialogDescription>
        <p className="mt-4 text-3xl font-semibold tracking-tight tabular-nums">
          {formatAnnualPrice('business', locale)}
        </p>
        <dl className="mt-3 divide-y border-t text-xs">
          {t.facts.map((fact) => (
            <div
              key={fact.label}
              className="flex items-baseline justify-between gap-4 py-2"
            >
              <dt className="text-muted-foreground">{fact.label}</dt>
              <dd className="text-right font-medium">{fact.value}</dd>
            </div>
          ))}
        </dl>
        <Link
          className="mt-2 inline-flex items-center gap-1 self-start rounded-sm text-xs font-medium text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:min-h-8 md:mt-auto md:pt-2"
          href={hrefWithLocale('/docs/license', locale)}
        >
          {t.termsLink}
          <ArrowRightIcon aria-hidden className="size-3" />
        </Link>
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
              id="po-company-name"
              maxLength={INVOICE_PO_LIMITS.companyLegalNameMax}
              placeholder={t.companyLegalNamePlaceholder}
              required
              value={companyLegalName}
              onChange={(e) => updateForm({ companyLegalName: e.target.value })}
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
              id="po-billing-email"
              maxLength={INVOICE_PO_LIMITS.billingEmailMax}
              placeholder={t.billingEmailPlaceholder}
              required
              type="email"
              value={billingEmail}
              onChange={(e) => updateForm({ billingEmail: e.target.value })}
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
              id="po-number"
              maxLength={INVOICE_PO_LIMITS.poNumberMax}
              placeholder={t.poNumberPlaceholder}
              required
              value={poNumber}
              onChange={(e) => updateForm({ poNumber: e.target.value })}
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
              id="po-vat-id"
              maxLength={INVOICE_PO_LIMITS.vatIdMax}
              placeholder={t.vatIdPlaceholder}
              value={vatId}
              onChange={(e) => updateForm({ vatId: e.target.value })}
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
              className="mt-0.5"
              id="po-accept-terms"
              onCheckedChange={(checked) =>
                updateForm({ acceptTerms: checked === true })
              }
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
            disabled={submitting || (stripeLive && Boolean(referenceCode))}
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
        </div>
      </form>
    </div>
  );
}
