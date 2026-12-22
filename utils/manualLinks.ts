export interface ManualLinkItem {
    id: 'user' | 'admin';
    label: string;
    shortLabel: string;
    href: string;
    target: '_blank';
    rel: 'noopener noreferrer';
    adminOnly: boolean;
}

export const USER_MANUAL_URL = 'https://ssams32.github.io/mentalhealt-manual/#part2';
export const ADMIN_MANUAL_URL = 'https://ssams32.github.io/mentalhealt-manual/#part3';

export const MANUAL_LINKS: readonly ManualLinkItem[] = [
    {
        id: 'user',
        label: '사용자 매뉴얼',
        shortLabel: '사용자',
        href: USER_MANUAL_URL,
        target: '_blank',
        rel: 'noopener noreferrer',
        adminOnly: false,
    },
    {
        id: 'admin',
        label: '관리자 매뉴얼',
        shortLabel: '관리자',
        href: ADMIN_MANUAL_URL,
        target: '_blank',
        rel: 'noopener noreferrer',
        adminOnly: true,
    },
];

export const getVisibleManualLinks = (role?: string | null): ManualLinkItem[] =>
    MANUAL_LINKS.filter((link) => !link.adminOnly || role === 'admin');
