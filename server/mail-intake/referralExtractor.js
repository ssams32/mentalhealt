import { classifyReferralPath, toKstDateString } from '../../shared/referralDomain.js';

export { classifyReferralPath };

const FIELD_LABELS = {
    requesterPhone: ['의뢰자연락처', '의뢰기관연락처', '담당자연락처', '기관연락처', '의뢰자전화', '기관전화번호', '기관전화'],
    phone: ['대상자연락처', '대상자휴대폰', '본인연락처', '연락처', '휴대폰', '휴대전화', '핸드폰', '전화번호'],
    name: ['대상자성명', '대상자명', '내담자명', '성명', '이름', '대상자', '내담자'],
    birthDate: ['생년월일', '주민등록번호', '주민번호'],
    age: ['만나이', '나이', '연령'],
    gender: ['성별'],
    address: ['실거주지', '거주지', '주소'],
    agency: ['의뢰기관명', '의뢰기관', '소속기관', '기관명'],
    requesterName: ['의뢰자성명', '의뢰담당자', '의뢰자', '의뢰인', '담당자', '작성자'],
    requestDate: ['의뢰일자', '의뢰날짜', '의뢰일', '작성일자', '작성일', '접수일'],
    reason: ['의뢰사유', '의뢰내용', '주호소', '주요문제', '주문제', '의뢰목적', '요청사항'],
};
const STOP_LABELS = ['보호자연락처', '보호자', '관계', '비고', '특이사항', '서명', '진단명', '기타사항', '첨부'];
const MULTI_VALUE_FIELDS = new Set(['address', 'reason']);
const MAX_FOLLOWING_LINES = 10;
const MAX_TABLE_ROW_EVIDENCE = 80;
const REQUIRED_FOR_REVIEW = ['name', 'phone', 'age', 'gender', 'address', 'agency', 'reason'];

const HIGH_PRIORITY_LABELS = new Set([
    '대상자성명',
    '대상자명',
    '내담자명',
    '대상자',
    '내담자',
    '대상자연락처',
    '대상자휴대폰',
    '본인연락처',
]);

const LABELS = [
    ...Object.entries(FIELD_LABELS).flatMap(([field, labels]) =>
        labels.map(label => ({ field, label, priority: HIGH_PRIORITY_LABELS.has(label) ? 2 : 1 }))
    ),
    ...STOP_LABELS.map(label => ({ field: null, label, priority: 1 })),
]
    .sort((a, b) => b.label.length - a.label.length)
    .map(entry => ({ ...entry, pattern: new RegExp([...entry.label].join('\\s*'), 'y') }));

const RRN = /(\d{2})(\d{2})(\d{2})\s*-\s*([1-8])\d{6}/;
const maskRrn = (text) => text.replace(/(\d{6})\s*-\s*([1-8])\d{6}/g, '$1-*******');

function resolveQualifiedEntry(entry, qualifierInner) {
    const compact = String(qualifierInner || '').replace(/\s+/g, '');
    let field = entry.field;
    let priority = entry.priority ?? 1;
    if (field === 'phone') {
        if (/보호자/.test(compact)) field = null;
        else if (/의뢰자|담당자|기관/.test(compact)) field = 'requesterPhone';
        else if (/본인|대상자|내담자/.test(compact)) priority = 2;
    } else if (field === 'name') {
        if (/보호자/.test(compact)) field = null;
        else if (/의뢰자|담당자|작성자/.test(compact)) field = 'requesterName';
        else if (/본인|대상자|내담자/.test(compact)) priority = 2;
    } else if (field && /본인|대상자|내담자/.test(compact)) {
        priority = 2;
    }
    return { ...entry, field, priority };
}

function labelAt(text, index, atCellStart) {
    for (const entry of LABELS) {
        entry.pattern.lastIndex = index;
        if (!entry.pattern.test(text)) continue;
        const after = text.slice(entry.pattern.lastIndex);
        const qualMatch = after.match(/^\s*(?:\(([^()\r\n]{1,24})\)|\[([^\[\]\r\n]{1,24})\])/);
        if (qualMatch) {
            const inner = (qualMatch[1] ?? qualMatch[2] ?? '').trim();
            const afterQual = after.slice(qualMatch[0].length);
            const hasColonAfter = /^\s*[:：]/.test(afterQual);
            const validCellStartQualifier = atCellStart && !/\d{3,}/.test(inner) && /^($|[\s:：])/.test(afterQual);
            if (hasColonAfter || validCellStartQualifier) {
                const resolved = resolveQualifiedEntry(entry, inner);
                return { ...resolved, end: entry.pattern.lastIndex + qualMatch[0].length };
            }
        }
        const bounded = atCellStart ? /^($|[\s:：(])/.test(after) : /^\s*[:：]/.test(after);
        if (bounded) return { ...entry, end: entry.pattern.lastIndex };
    }
    return null;
}

function cleanSegmentSpan(span) {
    let trimmed = span.replace(/[\s,;/(]+$/, '').trim();
    const opens = (trimmed.match(/\(/g) || []).length;
    let closes = (trimmed.match(/\)/g) || []).length;
    while (closes > opens && trimmed.endsWith(')')) {
        trimmed = trimmed.slice(0, -1).trimEnd();
        closes -= 1;
    }
    return trimmed;
}

function cellSegments(cell) {
    const marks = [];
    for (let i = 0; i < cell.length; i += 1) {
        const atStart = i === 0;
        if (!atStart && !/[\s,;/(]/.test(cell[i - 1])) continue;
        const found = labelAt(cell, i, atStart);
        if (found) {
            marks.push({ start: i, ...found });
            i = found.end - 1;
        }
    }
    const segments = [];
    const lead = cell.slice(0, marks[0]?.start ?? cell.length).trim();
    if (lead) segments.push({ field: undefined, rest: lead, raw: lead });
    const inMultiSegmentCell = (lead ? 1 : 0) + marks.length > 1;
    marks.forEach((mark, k) => {
        const nextStart = marks[k + 1]?.start ?? cell.length;
        const raw = cleanSegmentSpan(cell.slice(mark.start, nextStart));
        const rest = cell.slice(mark.end, nextStart).replace(/^\s*[:：]?\s*/, '').replace(/[\s,;/]+$/, '');
        segments.push({ field: mark.field, priority: mark.priority ?? 1, isLabel: true, rest, raw, inMultiSegmentCell });
    });
    return segments;
}

function tokenizeLine(line) {
    const raw = line.trim();
    const withoutHeading = raw.replace(/^#+\s*/, '');
    if (/^\|?\s*:?-{3,}/.test(withoutHeading)) {
        return { raw, isTable: false, isSeparator: true, hasGrid: false, rawCells: [], items: [] };
    }
    const isTable = withoutHeading.startsWith('|');
    const hasTabs = !isTable && withoutHeading.includes('\t');
    const rawCells = isTable
        ? withoutHeading.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
        : hasTabs
            ? withoutHeading.split('\t').map(cell => cell.trim())
            : [];
    const cells = (isTable ? rawCells : withoutHeading.split('\t').map(cell => cell.trim())).filter(Boolean);
    return { raw, isTable, isSeparator: false, hasGrid: isTable || hasTabs, rawCells, items: cells.flatMap(cellSegments) };
}

const tokenize = (text) => text.split('\n').map(tokenizeLine);

function valueFor(lines, lineIndex, itemIndex, field) {
    const items = lines[lineIndex].items;
    const parts = items[itemIndex].rest ? [items[itemIndex].rest] : [];
    let j = itemIndex + 1;
    while (j < items.length && !items[j].isLabel && (MULTI_VALUE_FIELDS.has(field) || parts.length === 0)) {
        parts.push(items[j].rest);
        j += 1;
    }
    if (parts.length > 0) return { value: parts.join(' '), lastLine: lineIndex, lastItem: j - 1 };
    if (itemIndex !== items.length - 1) return null;

    const following = [];
    let k = lineIndex + 1;
    while (k < lines.length && following.length < MAX_FOLLOWING_LINES) {
        const next = lines[k].items;
        if (next.length === 0 || next[0].isLabel) break;
        following.push(next.map(item => item.rest).join(' '));
        k += 1;
        if (!MULTI_VALUE_FIELDS.has(field)) break;
    }
    return following.length > 0 ? { value: following.join('\n'), lastLine: k - 1, lastItem: itemIndex } : null;
}

function evidenceTextFor(lines, lineIndex, itemIndex, found) {
    const firstLine = lines[lineIndex];
    const item = firstLine.items[itemIndex];
    if (
        firstLine.isTable
        && firstLine.raw.length <= MAX_TABLE_ROW_EVIDENCE
        && !item.inMultiSegmentCell
        && found.lastLine === lineIndex
    ) {
        return firstLine.raw;
    }
    const matchedItems = firstLine.items.slice(itemIndex, found.lastItem + 1).map(entry => entry.raw);
    const firstLineSpan = firstLine.isTable && !item.inMultiSegmentCell
        ? `| ${matchedItems.join(' | ')} |`
        : matchedItems.join(' ');
    if (found.lastLine === lineIndex) return firstLineSpan;
    const followingLines = lines.slice(lineIndex + 1, found.lastLine + 1).map(line => line.raw);
    return [firstLineSpan, ...followingLines].join('\n');
}

function isValidDate(y, m, d) {
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function parseDate(text) {
    const m = text.match(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
    if (!m) return undefined;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return isValidDate(y, mo, d) ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : undefined;
}

function parsePhone(text) {
    const m = text.match(/(0\d{1,2})[\s.\-)]*(\d{3,4})[\s.\-]*(\d{4})(?!\d)/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
}

const parsePersonName = (text) => text.match(/[가-힣]{2,5}/)?.[0];

const NORMALIZERS = {
    name: (v) => ({ name: parsePersonName(v) }),
    phone: (v) => ({ phone: parsePhone(v) }),
    requesterPhone: (v) => ({ requesterPhone: parsePhone(v) }),
    requesterName: (v) => ({ requesterName: parsePersonName(v), requesterPhone: parsePhone(v) }),
    gender: (v) => ({ gender: { 남: '남성', 여: '여성' }[v.trim()[0]] }),
    age: (v) => {
        const age = Number(v.match(/\d{1,3}/)?.[0]);
        return { age: age > 0 && age <= 120 ? age : undefined };
    },
    birthDate: (v) => {
        const rrn = v.match(RRN);
        if (rrn) {
            const [, yy, mm, dd, digit] = rrn;
            const century = ['3', '4', '7', '8'].includes(digit) ? 2000 : 1900;
            const y = century + Number(yy);
            return {
                birthDate: isValidDate(y, Number(mm), Number(dd)) ? `${y}-${mm}-${dd}` : undefined,
                gender: Number(digit) % 2 === 1 ? '남성' : '여성',
            };
        }
        return { birthDate: parseDate(v) };
    },
    address: (v) => ({ address: v.replace(/\s+/g, ' ').trim() || undefined }),
    agency: (v) => ({ agency: v.replace(/\([^)]*\)/g, '').replace(/0\d{1,2}[\s.\-)]*\d{3,4}[\s.\-]*\d{4}/g, '').replace(/[\s,;/]+$/, '').trim() || undefined }),
    requestDate: (v) => ({ requestDate: parseDate(v) }),
    reason: (v) => ({ reason: v.split('\n').map(line => line.trim()).filter(Boolean).join('\n') || undefined }),
};

function ageOn(birthDate, onDate) {
    const [by, bm, bd] = birthDate.split('-').map(Number);
    const [y, m, d] = onDate.split('-').map(Number);
    return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}


function parsePureHeaderCell(cellText) {
    const trimmed = String(cellText || '').trim();
    if (!trimmed) return { kind: 'empty' };
    const segs = cellSegments(trimmed);
    if (segs.length === 1 && segs[0].isLabel && !segs[0].rest) {
        return { kind: 'label', field: segs[0].field, priority: segs[0].priority ?? 1, headerText: trimmed };
    }
    if (!/\d/.test(trimmed) && /^(?:연번|번호|순번|구분|비고|no\.?)$/i.test(trimmed)) {
        return { kind: 'meta', headerText: trimmed };
    }
    return { kind: 'other' };
}

function parseHorizontalHeaderColumns(line) {
    if (!line?.hasGrid || !Array.isArray(line.rawCells) || line.rawCells.length < 2) return null;
    const cols = line.rawCells.map(parsePureHeaderCell);
    if (cols.some(col => col.kind === 'other')) return null;
    const labelCols = cols.filter(col => col.kind === 'label');
    if (labelCols.length < 2 || !labelCols.some(col => col.field)) return null;
    return cols;
}

function extractHorizontalTableMatches(lines) {
    const matches = [];
    const consumedLines = new Set();
    for (let i = 0; i < lines.length; i += 1) {
        if (consumedLines.has(i)) continue;
        const cols = parseHorizontalHeaderColumns(lines[i]);
        if (!cols) continue;
        let k = i + 1;
        while (k < lines.length && lines[k].isSeparator) k += 1;
        if (k >= lines.length) continue;
        const valLine = lines[k];
        if (!valLine.hasGrid || valLine.rawCells.length < 2) continue;
        if (parseHorizontalHeaderColumns(valLine)) continue;
        const rowMatches = [];
        const limit = Math.min(cols.length, valLine.rawCells.length);
        for (let c = 0; c < limit; c += 1) {
            const col = cols[c];
            if (col.kind !== 'label' || !col.field) continue;
            const rawVal = String(valLine.rawCells[c] || '').trim();
            if (!rawVal) continue;
            const cellSegs = cellSegments(rawVal);
            if (cellSegs.length === 1 && cellSegs[0].isLabel && !cellSegs[0].rest) continue;
            const evidenceText = lines[i].isTable
                ? `| ${col.headerText} | ${rawVal} |`
                : `${col.headerText}\t${rawVal}`;
            rowMatches.push({
                field: col.field,
                priority: col.priority,
                rawValue: rawVal,
                evidenceText,
            });
        }
        if (rowMatches.length > 0) {
            consumedLines.add(i);
            consumedLines.add(k);
            matches.push(...rowMatches);
        }
    }
    return { matches, consumedLines };
}

export function extractReferral({ documents, receivedAt }) {
    const fields = {};
    const evidence = {};
    const priorities = {};
    const applyNormalized = (labelField, rawValue, itemPriority, source, evidenceText) => {
        const sourceText = maskRrn(evidenceText).slice(0, 300);
        for (const [field, value] of Object.entries(NORMALIZERS[labelField](rawValue))) {
            if (value === undefined) continue;
            const currentPriority = priorities[field] ?? 0;
            if (fields[field] !== undefined && itemPriority <= currentPriority) continue;
            fields[field] = typeof value === 'string' ? maskRrn(value) : value;
            evidence[field] = { source, text: sourceText };
            priorities[field] = itemPriority;
        }
    };
    for (const { source, text } of documents) {
        const lines = tokenize(text || '');
        const horizontal = extractHorizontalTableMatches(lines);
        for (const m of horizontal.matches) {
            applyNormalized(m.field, m.rawValue, m.priority, source, m.evidenceText);
        }
        lines.forEach((line, lineIndex) => {
            if (horizontal.consumedLines.has(lineIndex)) return;
            line.items.forEach((item, itemIndex) => {
                if (!item.isLabel || !item.field) return;
                const found = valueFor(lines, lineIndex, itemIndex, item.field);
                if (!found) return;
                applyNormalized(
                    item.field,
                    found.value,
                    item.priority ?? 1,
                    source,
                    evidenceTextFor(lines, lineIndex, itemIndex, found),
                );
            });
        });
    }
    if (!fields.requestDate && receivedAt) {
        fields.requestDate = toKstDateString(receivedAt);
        evidence.requestDate = { source: 'mail', text: '메일 받은 날짜' };
    }
    if (fields.age === undefined && fields.birthDate) {
        fields.age = ageOn(fields.birthDate, fields.requestDate || toKstDateString(new Date()));
        evidence.age = evidence.birthDate;
    }
    const referralPath = classifyReferralPath(fields.agency);
    if (referralPath) fields.referralPath = referralPath;
    return { fields, evidence, needsCheck: REQUIRED_FOR_REVIEW.filter(field => fields[field] === undefined) };
}
