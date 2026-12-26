import { estimateQuotedRate } from '../src/utils/rateEstimate';
import { computeFinancingFit, FinancingFitInput } from '../src/utils/financingFit';
import { FinancingProduct } from '../src/types';

const currency = '₦';

const product: FinancingProduct = {
    id: 'p1',
    lenderName: 'Sample Bank',
    lenderType: 'bank',
    productType: 'asset_financing',
    productName: 'Equipment Financing',
    description: 'Test product',
    minAmount: 1_000_000,
    maxAmount: 10_000_000,
    minTermMonths: 12,
    maxTermMonths: 36,
    interestRateMinPct: 12,
    interestRateMaxPct: 20,
    eligibility: {
        minMonthlyRevenue: 500_000,
        minBusinessAgeMonths: 12,
        minDSCR: 1.25,
        eligibleIndustries: ['manufacturing'],
        maxDebtToRevenueRatio: 0.5,
        minTransactionHistoryMonths: 6,
    },
};

const strongInput: FinancingFitInput = {
    avgMonthlyRevenue: 1_000_000,
    annualRevenue: 12_000_000,
    businessAgeMonths: 24,
    dscr: 2.0,
    industry: 'manufacturing',
    existingDebt: 1_000_000,
    transactionHistoryMonths: 12,
    economicInsights: [],
};

describe('estimateQuotedRate', () => {
    it('estimates the bottom of the range for a business meeting every criterion (fitScore 100)', () => {
        const fit = computeFinancingFit(product, strongInput, currency);
        expect(fit.fitScore).toBe(100);
        const estimate = estimateQuotedRate(product, fit);
        expect(estimate).not.toBeNull();
        expect(estimate!.estimatedRatePct).toBe(12);
        expect(estimate!.rangeMinPct).toBe(12);
        expect(estimate!.rangeMaxPct).toBe(20);
    });

    it('estimates higher in the range for a weaker (but still eligible) fit', () => {
        const weakInput: FinancingFitInput = {
            ...strongInput,
            avgMonthlyRevenue: 100_000, // below minimum
            businessAgeMonths: 3,        // below minimum
            industry: 'retail',          // not eligible industry
        };
        const fit = computeFinancingFit(product, weakInput, currency);
        expect(fit.verdict).not.toBe('not_eligible');
        expect(fit.fitScore).toBeLessThan(100);
        const estimate = estimateQuotedRate(product, fit);
        expect(estimate).not.toBeNull();
        expect(estimate!.estimatedRatePct).toBeGreaterThan(12);
        expect(estimate!.estimatedRatePct).toBeLessThanOrEqual(20);
    });

    it('returns null for a not_eligible verdict -- nothing to price when the business cannot cover existing debt service', () => {
        const cantPayInput: FinancingFitInput = { ...strongInput, dscr: 0.6 };
        const fit = computeFinancingFit(product, cantPayInput, currency);
        expect(fit.verdict).toBe('not_eligible');
        expect(estimateQuotedRate(product, fit)).toBeNull();
    });

    it('returns the flat rate for a product with no real range (min === max)', () => {
        const flatProduct: FinancingProduct = { ...product, interestRateMinPct: 15, interestRateMaxPct: 15 };
        const fit = computeFinancingFit(flatProduct, strongInput, currency);
        const estimate = estimateQuotedRate(flatProduct, fit);
        expect(estimate).not.toBeNull();
        expect(estimate!.estimatedRatePct).toBe(15);
        expect(estimate!.note).toContain('flat rate');
    });

    it('rounds the estimate to the nearest half-point and never outside the published range', () => {
        const midInput: FinancingFitInput = {
            ...strongInput,
            avgMonthlyRevenue: 100_000, // one unmet criterion among several -- a middling fitScore
        };
        const fit = computeFinancingFit(product, midInput, currency);
        const estimate = estimateQuotedRate(product, fit);
        expect(estimate).not.toBeNull();
        expect(estimate!.estimatedRatePct % 0.5).toBeCloseTo(0, 5);
        expect(estimate!.estimatedRatePct).toBeGreaterThanOrEqual(product.interestRateMinPct);
        expect(estimate!.estimatedRatePct).toBeLessThanOrEqual(product.interestRateMaxPct);
    });
});
