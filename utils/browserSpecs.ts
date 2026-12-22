export interface BrowserFacts {
    userAgent: string;
    cores?: number;
    renderer: string | null;
}

export interface BrowserSpecs {
    os: string;
    cpu: string;
    graphics: string;
    isPhone: boolean;
}

const WINDOWS_BY_NT: Record<string, string> = { '10.0': 'Windows 10 또는 11', '6.3': 'Windows 8.1', '6.2': 'Windows 8', '6.1': 'Windows 7' };

const OS_SIGNS: Array<[RegExp, (found: RegExpExecArray) => string]> = [
    [/Windows NT (\d+\.\d+)/, found => WINDOWS_BY_NT[found[1]] || 'Windows'],
    [/Android/, () => 'Android'],
    [/iPhone|iPad|iPod/, () => 'iOS'],
    [/Mac OS X/, () => 'macOS'],
    [/Linux|X11/, () => 'Linux'],
];

const ANGLE_WRAPPER = /^ANGLE \([^,]*,\s*(.+?),[^,]*\)$/;
const DRIVER_DETAILS = /\s+(\(0x[0-9A-Fa-f]+\)\s+)?(Direct3D|OpenGL|Vulkan|Metal).*$/;

function graphicsName(renderer: string | null): string {
    if (!renderer) return '';
    const inner = ANGLE_WRAPPER.exec(renderer);
    return (inner ? inner[1] : renderer).replace(DRIVER_DETAILS, '').trim();
}

/** What a browser can honestly tell about the computer it runs on: the system, the core count and the graphics card. */
export function specsFrom(facts: BrowserFacts): BrowserSpecs {
    const sign = OS_SIGNS.map(([pattern, name]) => { const found = pattern.exec(facts.userAgent); return found ? name(found) : ''; }).find(Boolean) || '';
    return {
        os: sign,
        cpu: facts.cores ? `논리 코어 ${facts.cores}개` : '',
        graphics: graphicsName(facts.renderer),
        isPhone: sign === 'Android' || sign === 'iOS',
    };
}
