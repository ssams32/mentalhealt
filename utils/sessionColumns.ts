export type SessionField =
    | 'counselor' | 'memberName' | 'gender' | 'age' | 'diagnosis' | 'diagnosisCode'
    | 'date' | 'type' | 'absent' | 'emergency' | 'problemArea' | 'needItem' | 'topic' | 'content'
    | 'division' | 'agency';

export type SessionColumns = Partial<Record<SessionField, string>>;

const TITLES: Record<SessionField, string[]> = {
    counselor: ['상담자'],
    memberName: ['회원명'],
    gender: ['성별'],
    age: ['나이'],
    diagnosis: ['진단명'],
    diagnosisCode: ['진단코드'],
    date: ['상담일자', '상담시작시간'],
    type: ['상담형태'],
    absent: ['부재여부'],
    emergency: ['응급개입'],
    problemArea: ['문제영역'],
    needItem: ['욕구항목'],
    topic: ['상담주제'],
    content: ['상담내용'],
    division: ['구분'],
    agency: ['관련기관'],
};
const REQUIRED: SessionField[] = ['counselor', 'memberName', 'type', 'date'];
const HEADER_SEARCH_ROWS = 20;

const normalize = (value: unknown) => String(value ?? '').replace(/\s/g, '');

/**
 * Column of each session field in a 개별상담내역 / 자원조정내역 sheet, found from the title row.
 * The two files, and the layouts MHIS has used for them over time, put the same titles in different
 * columns (the date is 상담시작시간 in one, 상담일자 before or after 관련기관 in the other), so titles
 * decide. `rows` are objects keyed by column letter. Returns null when no title row with 상담자,
 * 회원명, 상담형태 and a date title is found; the caller then falls back to fixed columns.
 */
export function resolveSessionColumns(rows: Record<string, unknown>[]): SessionColumns | null {
    for (const row of rows.slice(0, HEADER_SEARCH_ROWS)) {
        const columnOfTitle = new Map(Object.entries(row || {}).map(([column, value]) => [normalize(value), column]));
        const columns = Object.fromEntries(
            (Object.keys(TITLES) as SessionField[])
                .map(field => [field, TITLES[field].map(title => columnOfTitle.get(title)).find(Boolean)])
                .filter(([, column]) => column),
        ) as SessionColumns;
        if (REQUIRED.every(field => columns[field])) return columns;
    }
    return null;
}
