export const SUICIDE_MAIL_KEYWORDS = Object.freeze([
    '자살시도',
    '시도자유가족',
]);

export const SUICIDE_BEREAVED_KEYWORDS = Object.freeze([
    '자살유족',
    '자살유가족',
    '시도자유족',
    '유가족',
]);

export const DEFAULT_SUICIDE_MATCH_KEYWORDS = Object.freeze([
    ...SUICIDE_MAIL_KEYWORDS,
    ...SUICIDE_BEREAVED_KEYWORDS,
]);

const compactText = (value) => String(value ?? '').replace(/\s+/g, '');

export function hasSuicideKeyword(text, keywords = DEFAULT_SUICIDE_MATCH_KEYWORDS) {
    const target = compactText(text);
    if (!target) return false;
    return keywords.some((kw) => {
        const needle = compactText(kw);
        return needle.length > 0 && target.includes(needle);
    });
}

export function matchSuicideKeywords({ subject = '', documents = [] } = {}, keywords = DEFAULT_SUICIDE_MATCH_KEYWORDS) {
    const normalizedKeywords = keywords
        .map((kw) => ({ raw: kw, compact: compactText(kw) }))
        .filter((kw) => kw.compact.length > 0);
    if (normalizedKeywords.length === 0) {
        return { matched: false, matchedKeywords: [], matchedSources: [] };
    }

    const targets = [
        { source: '메일 제목', text: subject },
        ...(Array.isArray(documents) ? documents : []).map((doc) => ({
            source: doc?.source || '첨부 문서',
            text: doc?.text || '',
        })),
    ];

    const matchedKeywords = new Set();
    const matchedSources = new Set();

    for (const target of targets) {
        const normalizedTarget = compactText(target.text);
        if (!normalizedTarget) continue;
        for (const kw of normalizedKeywords) {
            if (normalizedTarget.includes(kw.compact)) {
                matchedKeywords.add(kw.raw);
                matchedSources.add(target.source);
            }
        }
    }

    return {
        matched: matchedKeywords.size > 0,
        matchedKeywords: Array.from(matchedKeywords),
        matchedSources: Array.from(matchedSources),
    };
}
