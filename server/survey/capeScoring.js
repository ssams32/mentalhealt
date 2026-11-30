export const CAPE15_FREQUENCY_CUTOFF_MEAN = 1.47;

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * Reads a stored CAPE-15 result written by any Track A version.
 * The judgement recorded at submission time wins, so earlier submissions keep the result they were given;
 * only when none was recorded is it derived from the frequency mean (CAPE-P15, items scored 1–4).
 */
export function readCape15(data) {
    const freqSum = finite(data.freqSum ?? data.frequencySum);
    const frequencyMean = finite(data.freqMean ?? data.frequencyMean) ?? (freqSum === null ? null : freqSum / 15);
    const distressMean = finite(data.distressMean);
    const recorded = typeof data.isAboveCutoff === 'boolean' ? data.isAboveCutoff
        : typeof data.riskFlag === 'boolean' ? data.riskFlag
            : null;
    const isAboveCutoff = recorded ?? (frequencyMean !== null && frequencyMean >= CAPE15_FREQUENCY_CUTOFF_MEAN);
    return {
        frequencyMean,
        distressMean,
        isAboveCutoff,
        frequencyMeanText: frequencyMean === null ? '-' : frequencyMean.toFixed(2),
        distressMeanText: distressMean === null ? '해당 없음' : distressMean.toFixed(2),
        hasResult: recorded !== null || frequencyMean !== null,
    };
}
