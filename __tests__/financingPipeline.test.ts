import { describeListingFit } from '../src/utils/financingPipeline';
import { PipelineListing } from '../src/types';

function makeListing(overrides: Partial<PipelineListing> = {}): PipelineListing {
    return {
        id: 'l1',
        financingType: 'working_capital',
        grade: 'A',
        band: 'Excellent',
        score: 90,
        dscr: 1.8,
        dscrStatus: 'healthy',
        status: 'active',
        optedInAt: '2026-01-01T00:00:00.000Z',
        ...overrides,
    };
}

describe('describeListingFit', () => {
    it('says nothing about a forward projection when none is attached', () => {
        const fit = describeListingFit(makeListing(), '₦');
        expect(fit.reasons.some(r => r.toLowerCase().includes('projected'))).toBe(false);
    });

    it('flags a narrowing projection distinctly from a holding one', () => {
        const narrowing = describeListingFit(makeListing({ projectedDscr: 1.1, projectedDscrHorizonMonths: 6 }), '₦');
        expect(narrowing.reasons.some(r => r.includes('narrow') && r.includes('1.10x'))).toBe(true);

        const holding = describeListingFit(makeListing({ projectedDscr: 1.82, projectedDscrHorizonMonths: 6 }), '₦');
        expect(holding.reasons.some(r => r.includes('hold') && r.includes('1.82x'))).toBe(true);
    });

    it('downgrades a strong tier to moderate when the projection falls into danger territory', () => {
        const strong = describeListingFit(makeListing(), '₦');
        expect(strong.tier).toBe('strong');

        const downgraded = describeListingFit(makeListing({ projectedDscr: 0.9, projectedDscrHorizonMonths: 6 }), '₦');
        expect(downgraded.tier).toBe('moderate');
    });

    it('also downgrades a strong tier when the projection merely drops out of the healthy band, not only into danger', () => {
        // 1.1x is below DSCR_THRESHOLDS.healthy (1.25) but above .warning (1.0)
        // -- "warning" territory, not "danger". A listing shouldn't keep
        // reading as 'strong' just because the projection hasn't yet fallen
        // all the way to a breach.
        const downgraded = describeListingFit(makeListing({ projectedDscr: 1.1, projectedDscrHorizonMonths: 6 }), '₦');
        expect(downgraded.tier).toBe('moderate');
    });

    it('never downgrades a tier that is already caution or moderate', () => {
        const caution = describeListingFit(makeListing({ dscr: 0.8, dscrStatus: 'danger', projectedDscr: 0.5, projectedDscrHorizonMonths: 6 }), '₦');
        expect(caution.tier).toBe('caution');
    });
});
