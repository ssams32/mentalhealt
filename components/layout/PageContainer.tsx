
import React from 'react';

interface PageContainerProps {
    title: React.ReactNode;
    subtitle: string;
    children: React.ReactNode;
    headerContent?: React.ReactNode;
}

const PageContainer: React.FC<PageContainerProps> = ({ title, subtitle, children, headerContent }) => {
    return (
        <div className="h-full flex flex-col bg-slate-50">
            <header className="flex-none px-4 py-3 md:px-6 bg-white sticky top-0 z-20 border-b border-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-baseline gap-3">
                        <h1 className="text-xl font-bold text-slate-900 tracking-tight">{title}</h1>
                        {subtitle && <p className="hidden md:block text-xs font-medium text-slate-500">{subtitle}</p>}
                    </div>
                    {headerContent}
                </div>
            </header>
            <div className="flex-1 overflow-y-auto px-4 py-4 md:px-6 pb-24 md:pb-6 space-y-5 relative">
                {children}
            </div>
        </div>
    );
};

export default PageContainer;
