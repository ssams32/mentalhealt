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
