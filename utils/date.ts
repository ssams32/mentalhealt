const kstDateFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

export function toKSTDateString(date: Date): string {
    return kstDateFormat.format(date);
}

const kstMinuteFormat = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
});

export function toKSTMinuteString(date: Date): string {
    return kstMinuteFormat.format(date);
}

export function todayKST(): string {
    return toKSTDateString(new Date());
}

export function formatLocalDateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

const isValidYMD = (year: number, month: number, day: number): boolean => {
    if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const check = new Date(year, month - 1, day);
    return check.getFullYear() === year && check.getMonth() === month - 1 && check.getDate() === day;
};

const formatYMD = (year: number, month: number, day: number): string | null =>
    isValidYMD(year, month, day)
        ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
        : null;

const excelSerialToDateKey = (serial: number): string | null => {
    if (!Number.isFinite(serial) || serial <= 0 || serial > 2958465) return null;
    const utcMs = (Math.floor(serial) - 25569) * 86400000;
    const utcDate = new Date(utcMs);
    return Number.isNaN(utcDate.getTime()) ? null : utcDate.toISOString().slice(0, 10);
};

/**
 * Normalizes an Excel cell value (serial number, Date, or string) into a `YYYY-MM-DD` key
 * without timezone drift (e.g. Excel serial 46235 stays `'2026-08-01'` in `TZ=Asia/Seoul`).
 */
export function parseExcelDateKey(raw: unknown): string | null {
    if (raw == null || raw === '') return null;
    if (raw instanceof Date) {
        return Number.isNaN(raw.getTime()) ? null : formatLocalDateKey(raw);
    }
    if (typeof raw === 'number') {
        return excelSerialToDateKey(raw);
    }

    const text = String(raw).trim();
    if (!text) return null;

    const compactMatch = text.match(/^(\d{4})(\d{2})(\d{2})(?:\D|$)/);
    if (compactMatch) {
        return formatYMD(Number(compactMatch[1]), Number(compactMatch[2]), Number(compactMatch[3]));
    }

    const delimitedMatch = text.match(/(\d{4})[.\-/\s년]+(\d{1,2})[.\-/\s월]+(\d{1,2})/);
    if (delimitedMatch) {
        return formatYMD(Number(delimitedMatch[1]), Number(delimitedMatch[2]), Number(delimitedMatch[3]));
    }

    if (/^\d+(?:\.\d+)?$/.test(text)) {
        return excelSerialToDateKey(Number(text));
    }

    const fallback = new Date(text);
    return Number.isNaN(fallback.getTime()) ? null : formatLocalDateKey(fallback);
}
