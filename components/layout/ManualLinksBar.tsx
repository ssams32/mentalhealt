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
        <header
            aria-label="매뉴얼 바로가기"
            className="flex-none bg-white/95 backdrop-blur-sm border-b border-slate-200/80 px-3 py-1.5 md:px-6 md:py-2 z-20"
        >
            <div className="flex flex-wrap items-center justify-end gap-1.5 md:gap-2">
                {links.map((link) => {
                    const Icon = link.id === 'admin' ? ShieldCheck : BookOpen;
                    const toneClass =
                        link.id === 'admin'
                            ? 'text-slate-700 bg-slate-100/90 border-slate-200 hover:bg-slate-800 hover:text-white hover:border-slate-800'
                            : 'text-indigo-700 bg-indigo-50/80 border-indigo-200/80 hover:bg-indigo-600 hover:text-white hover:border-indigo-600';

                    return (
                        <a
                            key={link.id}
                            href={link.href}
                            target={link.target}
                            rel={link.rel}
                            title={`${link.label} (새 탭에서 열기)`}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 md:px-3 md:py-1.5 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap ${toneClass}`}
                        >
                            <Icon size={14} className="shrink-0" aria-hidden="true" />
                            <span className="hidden sm:inline">{link.label}</span>
                            <span className="sm:hidden">{link.shortLabel}</span>
                            <ExternalLink size={12} className="shrink-0 opacity-70" aria-hidden="true" />
                        </a>
                    );
                })}
            </div>
        </header>
    );
};

export default ManualLinksBar;
