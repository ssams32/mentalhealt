import React from 'react';
import { BookOpen, ShieldCheck, ExternalLink } from 'lucide-react';
import { User } from '../../types';
import { getVisibleManualLinks } from '../../utils/manualLinks';

interface ManualLinksBarProps {
    currentUser: User;
}

const ManualLinksBar: React.FC<ManualLinksBarProps> = ({ currentUser }) => {
    const links = getVisibleManualLinks(currentUser.role);

    if (links.length === 0) return null;

    return (
        <nav aria-label="매뉴얼 바로가기" className="flex flex-wrap items-center gap-2">
            {links.map((link) => {
                const Icon = link.id === 'admin' ? ShieldCheck : BookOpen;

                return (
                    <a
                        key={link.id}
                        href={link.href}
                        target={link.target}
                        rel={link.rel}
                        title={`${link.label} (새 탭에서 열기)`}
                        className="inline-flex items-center gap-2 px-3 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 text-xs font-medium transition-colors whitespace-nowrap"
                    >
                        <Icon size={14} className="shrink-0" aria-hidden="true" />
                        <span className="hidden sm:inline">{link.label}</span>
                        <span className="sm:hidden">{link.shortLabel}</span>
                        <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
                    </a>
                );
            })}
        </nav>
    );
};

export default ManualLinksBar;
