export const SOFTWARE_KINDS = ['OS', 'ANTIVIRUS', 'HWP', 'OFFICE', 'OTHER'] as const;
export type SoftwareKind = typeof SOFTWARE_KINDS[number];

export const KIND_LABEL: Record<SoftwareKind, string> = {
    OS: '운영체제',
    ANTIVIRUS: '백신',
    HWP: '한글',
    OFFICE: 'MS 오피스',
    OTHER: '기타',
};

export interface SoftwareLicense {
    id: string;
    kind: SoftwareKind;
    name: string;
    version: string | null;
    seats: number | null;
    purchasedOn?: string | null;
    expiresOn: string | null;
    vendor?: string | null;
    notes?: string | null;
    hasProductKey?: boolean;
    productKey?: string | null;
}

export interface SoftwarePc {
    id: string;
    name: string;
    userName?: string | null;
    place?: string | null;
    model?: string | null;
    os?: string | null;
    cpu?: string | null;
    memory?: string | null;
    storage?: string | null;
    graphics?: string | null;
    purchasedOn?: string | null;
    notes?: string | null;
    computerName?: string | null;
    detectedAt?: string | null;
    detectedBy?: string | null;
}

export interface SoftwareInstall { id: string; licenseId: string; pcId: string; installedOn?: string | null; notes?: string | null; }

export type Expiry = 'none' | 'ok' | 'soon' | 'expired';

const EXPIRY_SOON_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** Seats used and left, and how close the licence is to its end, on the given day (YYYY-MM-DD). */
export function licenseState(license: SoftwareLicense, installed: number, today: string) {
    const daysLeft = license.expiresOn ? daysBetween(today, license.expiresOn) : null;
    const expiry: Expiry = daysLeft === null ? 'none' : daysLeft < 0 ? 'expired' : daysLeft <= EXPIRY_SOON_DAYS ? 'soon' : 'ok';
    const remaining = license.seats === null ? null : license.seats - installed;
    return { installed, remaining, over: remaining !== null && remaining < 0, expiry, daysLeft };
}

export const softwareLabel = (license: Pick<SoftwareLicense, 'name' | 'version'>): string =>
    [license.name, license.version].filter(Boolean).join(' ');

export interface InstalledItem { installId: string; license: SoftwareLicense; }
export interface PcRow<P extends { id: string; name: string; os?: string | null }> {
    pc: P;
    byKind: Record<SoftwareKind, InstalledItem[]>;
    cells: Record<SoftwareKind, string>;
    lacksAntivirus: boolean;
}

/** Each computer with what is installed on it, by kind; computers in name order. */
export function pcRows<P extends { id: string; name: string; os?: string | null }>(pcs: P[], licenses: SoftwareLicense[], installs: SoftwareInstall[]): PcRow<P>[] {
    const licenseById = new Map(licenses.map(license => [license.id, license]));
    return [...pcs].sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true })).map(pc => {
        const items = installs.filter(install => install.pcId === pc.id && licenseById.has(install.licenseId))
            .map(install => ({ installId: install.id, license: licenseById.get(install.licenseId) as SoftwareLicense }));
        const byKind = Object.fromEntries(SOFTWARE_KINDS.map(kind => [kind, items.filter(item => item.license.kind === kind)])) as Record<SoftwareKind, InstalledItem[]>;
        const lacksAntivirus = byKind.ANTIVIRUS.length === 0;
        const detectedOs = typeof pc.os === 'string' ? pc.os.trim() : '';
        const cells = Object.fromEntries(SOFTWARE_KINDS.map(kind => {
            const installedText = byKind[kind].map(item => softwareLabel(item.license)).join(', ');
            if (installedText) return [kind, installedText];
            if (kind === 'OS' && detectedOs) return [kind, detectedOs];
            if (kind === 'ANTIVIRUS' && lacksAntivirus) return [kind, '없음'];
            return [kind, '-'];
        })) as Record<SoftwareKind, string>;
        return { pc, byKind, cells, lacksAntivirus };
    });
}

const OS_FAMILY_WORDS: Array<[string, string[]]> = [['Windows', ['windows', '윈도']], ['macOS', ['mac', '맥']]];

/** The operating-system licence a detected system most likely is: the only one of its family in the ledger, or none. */
export function licenseForDetectedOs(detectedOs: string, licenses: SoftwareLicense[]): string | null {
    const family = OS_FAMILY_WORDS.find(([name]) => detectedOs.startsWith(name));
    const candidates = family ? licenses.filter(license => license.kind === 'OS' && family[1].some(word => license.name.toLowerCase().includes(word))) : [];
    return candidates.length === 1 ? candidates[0].id : null;
}

/** Everything that needs someone's attention on the given day. */
export function softwareAlerts<P extends { id: string; name: string; os?: string | null }>(pcs: P[], licenses: SoftwareLicense[], installs: SoftwareInstall[], today: string) {
    const states = licenses.map(license => ({ license, state: licenseState(license, installs.filter(install => install.licenseId === license.id).length, today) }));
    return {
        expired: states.filter(({ state }) => state.expiry === 'expired').map(({ license }) => license),
        expiringSoon: states.filter(({ state }) => state.expiry === 'soon').map(({ license }) => license),
        overInstalled: states.filter(({ state }) => state.over).map(({ license }) => license),
        pcsWithoutAntivirus: pcRows(pcs, licenses, installs).filter(row => row.lacksAntivirus).map(row => row.pc),
    };
}
