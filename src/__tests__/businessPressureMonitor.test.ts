import { computeBusinessPressureMonitor } from '../utils/businessPressureMonitor';
import { DiagnosisResult, RootCauseAnalysis } from '../utils/financialDiagnosisEngine';
import { ProductPriceTrendSignal } from '../utils/productPriceTrend';
import { ExternalFactorsPanel } from '../utils/externalFactorsPanel';

const diag = (overrides: Partial<RootCauseAnalysis>): RootCauseAnalysis => ({
    id: 'test-diagnosis',
    problem: 'Test problem',
    severity: 'warning',
    rootCause: 'Test root cause',
    impact: 'Test impact',
    financialImpact: 1000,
    opportunity: 'Test opportunity',
    dimension: 'profitability',
    ...overrides,
});

function makeDiagnosisResult(diagnoses: RootCauseAnalysis[], healthStatus: DiagnosisResult['healthStatus'] = 'warning'): DiagnosisResult {
    return {
        overallHealth: 60,
        healthStatus,
        band: 'Moderate',
        categories: [],
        metrics: {} as any,
        diagnoses,
        topOpportunities: [],
        topActionImpacts: [],
        improvementProjection: null,
        narrativeSummary: '',
        healthSummary: { overallInterpretation: '', biggestConcern: null, biggestStrength: null },
    } as unknown as DiagnosisResult;
}

function makeTrend(overrides: Partial<ProductPriceTrendSignal>): ProductPriceTrendSignal {
    return {
        itemId: 'i1',
        itemName: 'Test Item',
        category: 'Grocery',
        currentWindowUnitsSold: 5,
        priorWindowUnitsSold: 10,
        volumeChangePct: -50,
        currentAvgSellingPrice: 1200,
        priorAvgSellingPrice: 1000,
        priceChangePct: 20,
        currentAvgCostPerUnit: 900,
        priorAvgCostPerUnit: 900,
        costChangePct: 0,
        currentMarginPct: 25,
        priorMarginPct: 10,
        marginChangePct: 15,
        pattern: 'price-increase-drove-volume-down',
        summary: 'test summary',
        ...overrides,
    };
}

describe('computeBusinessPressureMonitor', () => {
    it('reports a positive baseline when nothing is flagged', () => {
        const result = computeBusinessPressureMonitor({
            diagnosis: makeDiagnosisResult([], 'healthy'),
            productTrends: [],
        });
        expect(result.headlineStatus).toBe('healthy');
        expect(result.whatIsHappening).toHaveLength(1);
        expect(result.whatIsHappening[0]).toMatch(/no major sales or cost pressure/i);
        expect(result.slowMovingStockValue).toBe(0);
        expect(result.slowMovingStockNote).toMatch(/healthy pace/i);
        expect(result.receivablesTiedUp).toBe(0);
    });

    it('pulls slow-moving-inventory and slow-paying-customers financialImpact directly, without recomputing', () => {
        const result = computeBusinessPressureMonitor({
            diagnosis: makeDiagnosisResult([
                diag({ id: 'slow-moving-inventory', impact: '₦450,000 trapped in slow stock', financialImpact: 450000, dimension: 'inventory' }),
                diag({ id: 'slow-paying-customers', impact: '₦200,000 tied up in receivables', financialImpact: 200000, dimension: 'liquidity' }),
            ]),
            productTrends: [],
        });
        expect(result.slowMovingStockValue).toBe(450000);
        expect(result.slowMovingStockNote).toBe('₦450,000 trapped in slow stock');
        expect(result.receivablesTiedUp).toBe(200000);
        expect(result.receivablesNote).toBe('₦200,000 tied up in receivables');
    });

    it('surfaces declining-revenue and expenses-outgrowing-revenue impact lines when flagged', () => {
        const result = computeBusinessPressureMonitor({
            diagnosis: makeDiagnosisResult([
                diag({ id: 'declining-revenue', impact: 'Revenue down 18% vs last period', dimension: 'profitability' }),
                diag({ id: 'expenses-outgrowing-revenue', impact: 'Costs up 12% while revenue fell', dimension: 'profitability' }),
            ], 'critical'),
            productTrends: [],
        });
        expect(result.whatIsHappening).toContain('Revenue down 18% vs last period');
        expect(result.whatIsHappening).toContain('Costs up 12% while revenue fell');
        expect(result.headlineStatus).toBe('critical');
    });

    it('flags the sales-value-vs-sales-volume trap when revenue looks fine but a price rise cost volume', () => {
        const result = computeBusinessPressureMonitor({
            diagnosis: makeDiagnosisResult([]), // no declining-revenue diagnosis -- revenue looks steady
            productTrends: [makeTrend({ itemName: 'Ankara Fabric', pattern: 'price-increase-drove-volume-down' })],
        });
        const trapLine = result.whatIsHappening.find(l => l.includes('Ankara Fabric'));
        expect(trapLine).toBeDefined();
        expect(trapLine).toMatch(/price increase, not more customers/i);
    });

    it('does not add the sales-value-vs-volume line when declining-revenue is already flagged (would be redundant)', () => {
        const result = computeBusinessPressureMonitor({
            diagnosis: makeDiagnosisResult([diag({ id: 'declining-revenue', impact: 'Revenue down 10%' })]),
            productTrends: [makeTrend({ pattern: 'price-increase-drove-volume-down' })],
        });
        expect(result.whatIsHappening.some(l => l.includes('"stable" revenue'))).toBe(false);
    });

    it('caps productsToWatch to concerning patterns only, excluding healthy-growth and null-pattern items', () => {
        const result = computeBusinessPressureMonitor({
            diagnosis: makeDiagnosisResult([]),
            productTrends: [
                makeTrend({ itemId: 'a', pattern: 'cost-inflation-squeeze' }),
                makeTrend({ itemId: 'b', pattern: 'healthy-growth' }),
                makeTrend({ itemId: 'c', pattern: null }),
                makeTrend({ itemId: 'd', pattern: 'demand-decline' }),
            ],
        });
        expect(result.productsToWatch.map(p => p.itemId).sort()).toEqual(['a', 'd']);
    });

    it('passes through externalFactors.summarySentence verbatim when provided, and null when not', () => {
        const withExternal = computeBusinessPressureMonitor({
            diagnosis: makeDiagnosisResult([]),
            productTrends: [],
            externalFactors: { items: [], summarySentence: 'Fuel costs are rising and corroborated by your own transactions.' } as ExternalFactorsPanel,
        });
        expect(withExternal.externalPressureNote).toBe('Fuel costs are rising and corroborated by your own transactions.');

        const withoutExternal = computeBusinessPressureMonitor({ diagnosis: makeDiagnosisResult([]), productTrends: [] });
        expect(withoutExternal.externalPressureNote).toBeNull();
    });
});
