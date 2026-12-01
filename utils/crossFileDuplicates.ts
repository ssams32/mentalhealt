/**
 * Tells whether a row repeats one already counted from an earlier file. Exports with overlapping
 * periods hold the same sessions, so a key found n times in one file and m times in another is
 * counted max(n, m) times. Rows must be fed file by file, in file order.
 */
export function createCrossFileDuplicateCheck(): (fileIndex: number, key: string) => boolean {
    const countsByKey = new Map<string, number[]>();
    return (fileIndex, key) => {
        const counts = countsByKey.get(key) ?? [];
        countsByKey.set(key, counts);
        counts[fileIndex] = (counts[fileIndex] || 0) + 1;
        return counts.some((count, index) => index < fileIndex && count >= counts[fileIndex]);
    };
}
