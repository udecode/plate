export const INVOICE_PO_LIMITS = {
  billingEmailMax: 254,
  companyLegalNameMax: 160,
  companyLegalNameMin: 2,
  poNumberMax: 80,
  poNumberMin: 1,
  vatIdMax: 40,
} as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VAT_ID_RE = /^[A-Z0-9][A-Z0-9 .\-/]{2,39}$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isBelgianVatId(vatId: string | null | undefined): boolean {
  if (!vatId) return false;
  const compact = vatId.trim().replace(/[\s.-]+/g, '');
  return /^BE(?:[01]\d{9}|\d{9})$/i.test(compact);
}

export type BusinessInvoicePoField =
  | 'acceptTerms'
  | 'billingEmail'
  | 'companyLegalName'
  | 'poNumber'
  | 'vatId';

export type BusinessInvoicePoFormInput = Readonly<{
  acceptTerms: boolean;
  billingEmail: string;
  companyLegalName: string;
  poNumber: string;
  vatId: string;
}>;

export type BusinessInvoicePoNormalizedPayload = Readonly<{
  acceptTerms: true;
  billingEmail: string;
  companyLegalName: string;
  poNumber: string;
  vatId: string | null;
}>;

export type BusinessInvoicePoValidationResult = Readonly<{
  firstInvalidField: BusinessInvoicePoField | null;
  invalidFields: Record<BusinessInvoicePoField, boolean>;
  normalized: BusinessInvoicePoNormalizedPayload | null;
  showPeppolNote: boolean;
  valid: boolean;
}>;

const FIELD_ORDER: readonly BusinessInvoicePoField[] = [
  'companyLegalName',
  'billingEmail',
  'poNumber',
  'vatId',
  'acceptTerms',
];

export function validateBusinessInvoicePoForm(
  input: BusinessInvoicePoFormInput
): BusinessInvoicePoValidationResult {
  const companyLegalName = input.companyLegalName.trim();
  const billingEmail = input.billingEmail.trim().toLowerCase();
  const poNumber = input.poNumber.trim();
  const trimmedVat = input.vatId.trim();
  const normalizedVat = trimmedVat.length > 0 ? trimmedVat.toUpperCase() : null;

  const invalidFields: Record<BusinessInvoicePoField, boolean> = {
    acceptTerms: !input.acceptTerms,
    billingEmail:
      !billingEmail ||
      billingEmail.length > INVOICE_PO_LIMITS.billingEmailMax ||
      hasControlChar(billingEmail) ||
      !EMAIL_RE.test(billingEmail),
    companyLegalName:
      companyLegalName.length < INVOICE_PO_LIMITS.companyLegalNameMin ||
      companyLegalName.length > INVOICE_PO_LIMITS.companyLegalNameMax ||
      hasControlChar(companyLegalName),
    poNumber:
      poNumber.length < INVOICE_PO_LIMITS.poNumberMin ||
      poNumber.length > INVOICE_PO_LIMITS.poNumberMax ||
      hasControlChar(poNumber),
    vatId:
      normalizedVat !== null &&
      (hasControlChar(trimmedVat) || !VAT_ID_RE.test(normalizedVat)),
  };

  const firstInvalidField =
    FIELD_ORDER.find((field) => invalidFields[field]) ?? null;
  const valid = firstInvalidField === null;

  return {
    firstInvalidField,
    invalidFields,
    normalized: valid
      ? {
          acceptTerms: true,
          billingEmail,
          companyLegalName,
          poNumber,
          vatId: normalizedVat,
        }
      : null,
    showPeppolNote: isBelgianVatId(trimmedVat),
    valid,
  };
}
