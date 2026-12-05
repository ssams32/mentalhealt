import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, X, ChevronRight } from 'lucide-react';
import {
    APP_VERSION,
    RELEASE_NOTES,
    RELEASE_NOTES_PREVIEW_LIMIT,
    RELEASE_NOTES_START_NOTICE,
    getLatestReleaseNote,
} from '../../utils/releaseNotes';

const ReleaseNotesCard: React.FC = () => {
    const [isModalOpen, setIsModalOpen] = useState(false);
    const latest = getLatestReleaseNote();
    const previewChanges = latest.changes.slice(0, RELEASE_NOTES_PREVIEW_LIMIT);
    const remainingCount = Math.max(0, latest.changes.length - previewChanges.length);

    useEffect(() => {
        if (!isModalOpen) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setIsModalOpen(false);
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isModalOpen]);

    return (
        <>
            <section
                aria-label="업데이트 내역"
                className="bg-white rounded-[var(--card-radius-lg)] border border-slate-200/80 shadow-sm p-5 sm:p-6 mb-[var(--space-5)]"
            >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                            <History size={18} />
                        </div>
                        <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-base font-black text-slate-900">업데이트 내역</h3>
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700">
                                    v{APP_VERSION}
                                </span>
                                <span className="text-xs font-medium text-slate-400">{latest.date}</span>
                            </div>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={() => setIsModalOpen(true)}
                        className="inline-flex items-center justify-center gap-1 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-700 text-xs font-bold text-slate-700 transition-colors shrink-0 self-start sm:self-auto"
                    >
                        전체 내역 보기
                        <ChevronRight size={14} />
                    </button>
                </div>

                <ul className="space-y-2 text-sm text-slate-700">
                    {previewChanges.map((item, idx) => (
                        <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 mt-2 shrink-0" />
                            <span className="break-words">{item}</span>
                        </li>
                    ))}
                </ul>

                {remainingCount > 0 && (
                    <div className="mt-4 pt-3 border-t border-slate-100">
                        <button
                            type="button"
                            onClick={() => setIsModalOpen(true)}
                            className="text-xs font-bold text-indigo-600 hover:text-indigo-800 transition-colors"
                        >
                            외 {remainingCount}건의 변경 내역 더 보기
                        </button>
                    </div>
                )}
            </section>

            {isModalOpen && createPortal(
                <div
                    className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="release-notes-modal-title"
                    onClick={() => setIsModalOpen(false)}
                >
                    <div
                        className="w-full max-w-xl max-h-[85vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-100">
                            <div className="flex items-center gap-2.5 min-w-0">
                                <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                                    <History size={16} />
                                </div>
                                <div className="min-w-0">
                                    <h2 id="release-notes-modal-title" className="text-base font-black text-slate-900 truncate">
                                        전체 업데이트 내역
                                    </h2>
                                    <p className="text-xs font-medium text-slate-400">현재 버전 v{APP_VERSION}</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsModalOpen(false)}
                                aria-label="닫기"
                                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="overflow-y-auto custom-scrollbar px-5 py-5 space-y-6">
                            {RELEASE_NOTES.map((note) => (
                                <article key={note.version} className="space-y-3">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700">
                                            v{note.version}
                                        </span>
                                        <span className="text-xs font-medium text-slate-400">{note.date}</span>
                                    </div>
                                    <ul className="space-y-2 text-sm text-slate-700">
                                        {note.changes.map((item, idx) => (
                                            <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                                                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 mt-2 shrink-0" />
                                                <span className="break-words">{item}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </article>
                            ))}

                            <p className="text-xs font-medium text-slate-400 text-center pt-4 border-t border-slate-100">
                                {RELEASE_NOTES_START_NOTICE}
                            </p>
                        </div>

                        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex justify-end">
                            <button
                                type="button"
                                onClick={() => setIsModalOpen(false)}
                                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors"
                            >
                                닫기
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </>
    );
};

export default ReleaseNotesCard;
