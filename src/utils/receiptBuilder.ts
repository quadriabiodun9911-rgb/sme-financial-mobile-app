import { ExportData } from './pdfExport';

export interface ReceiptLine {
    name: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
}

export interface ReceiptInput {
    businessName: string;
    currency: string;
    date: string;
    lines: ReceiptLine[];
    subtotal: number;
    discountAmount: number;
    total: number;
    paymentMethod: string;
    // Only set for a credit sale (nothing collected now) or a deposit
    // (partial collection) -- a full cash/bank/pos sale leaves both
    // undefined, since there's nothing outstanding to call out.
    amountPaid?: number;
    amountOutstanding?: number;
    customerName?: string;
}

// Turns a completed Checkout sale into the same ExportData shape every other
// export in this app already produces (Business Passport, Lender Summary,
// Funding Readiness Pack) -- so it goes through the one real generatePDF/
// sharePDF pipeline instead of a bespoke receipt renderer.
export function buildReceiptExportData(input: ReceiptInput): ExportData {
    const { currency } = input;
    const fmt = (n: number) => `${currency}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const summary: { label: string; value: string | number }[] = [
        { label: 'Subtotal', value: fmt(input.subtotal) },
    ];
    if (input.discountAmount > 0) summary.push({ label: 'Discount', value: `-${fmt(input.discountAmount)}` });
    summary.push({ label: 'Total', value: fmt(input.total) });
    summary.push({ label: 'Payment Method', value: input.paymentMethod });
    if (input.amountPaid !== undefined) summary.push({ label: 'Amount Paid', value: fmt(input.amountPaid) });
    if (input.amountOutstanding !== undefined && input.amountOutstanding > 0) {
        summary.push({ label: 'Balance Due', value: fmt(input.amountOutstanding) });
    }
    if (input.customerName) summary.push({ label: 'Customer', value: input.customerName });

    return {
        title: `${input.businessName} — Receipt`,
        date: input.date,
        sections: [
            {
                name: 'Items',
                data: input.lines.map(line => ({
                    label: `${line.name} × ${line.quantity}`,
                    value: fmt(line.lineTotal),
                })),
            },
        ],
        summary,
    };
}
