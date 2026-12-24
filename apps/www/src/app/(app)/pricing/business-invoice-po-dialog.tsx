'use client';

import * as React from 'react';

import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useOverlayOpen } from '@/hooks/use-overlay-open';
import { useRestoreFocus } from '@/hooks/use-restore-focus';

import {
  BusinessInvoicePoSection,
  EMPTY_INVOICE_PO_FORM,
} from './business-invoice-po-section';
import type { PricingLocale } from './pricing-cta';

const INVOICE_HASH = '#business-invoice';

const IDLE_TIMEOUT_MS = 500;

function onIdle(callback: () => void) {
  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback !== 'function') {
    const id = window.setTimeout(callback, IDLE_TIMEOUT_MS);
    return () => window.clearTimeout(id);
  }

  const id = window.requestIdleCallback(callback, { timeout: IDLE_TIMEOUT_MS });
  return () => window.cancelIdleCallback(id);
}

export function useBusinessInvoiceDialog() {
  const [open, setOpen] = useOverlayOpen();

  React.useEffect(() => {
    const syncWithHash = () => {
      if (window.location.hash === INVOICE_HASH) setOpen(true);
    };

    // An open dialog marks the rest of the page aria-hidden. Before the site
    // header hydrates, that change is a hydration mismatch.
    const cancelInitialSync = onIdle(syncWithHash);
    window.addEventListener('hashchange', syncWithHash);

    return () => {
      cancelInitialSync();
      window.removeEventListener('hashchange', syncWithHash);
    };
  }, [setOpen]);

  const onOpenChange = (next: boolean) => {
    setOpen(next);

    if (!next && window.location.hash === INVOICE_HASH) {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + window.location.search
      );
    }
  };

  return { onOpenChange, open };
}

const createInvoiceRequestKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;

export function BusinessInvoicePoDialog({
  locale,
  onOpenChange,
  open,
}: {
  locale: PricingLocale;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // Held here so an accidental close keeps what the buyer typed and their PO reference.
  const [form, setForm] = React.useState(EMPTY_INVOICE_PO_FORM);
  const [referenceCode, setReferenceCode] = React.useState<string | null>(null);
  const requestKeyRef = React.useRef<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const restoreFocus = useRestoreFocus();

  const getRequestKey = () => {
    requestKeyRef.current ??= createInvoiceRequestKey();
    return requestKeyRef.current;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90dvh] gap-0 overflow-y-auto overscroll-contain p-0 sm:max-w-3xl"
        {...restoreFocus}
      >
        <BusinessInvoicePoSection
          form={form}
          getRequestKey={getRequestKey}
          locale={locale}
          onFormChange={setForm}
          onReferenceCodeChange={setReferenceCode}
          onRenewRequestKey={() => {
            requestKeyRef.current = createInvoiceRequestKey();
          }}
          onSubmittingChange={setSubmitting}
          referenceCode={referenceCode}
          submitting={submitting}
        />
      </DialogContent>
    </Dialog>
  );
}
