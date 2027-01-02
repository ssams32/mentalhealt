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
                className="bg-white rounded-lg border border-slate-200 p-5"
            >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="inline-flex items-center gap-2 text-slate-900">
                            <History size={16} className="shrink-0" />
                            <h3 className="text-sm font-semibold">업데이트 내역</h3>
                        </span>
                        <span className="inline-flex items-center px-2 py-1 rounded text-xs font-semibold bg-slate-100 text-slate-700 tabular-nums">
                            v{APP_VERSION}
                        </span>
                        <span className="text-xs font-normal text-slate-500 tabular-nums">{latest.date}</span>
                    </div>

                    <button
                        type="button"
                        onClick={() => setIsModalOpen(true)}
                        className="inline-flex items-center justify-center gap-1 px-3 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors shrink-0 self-start sm:self-auto"
                    >
                        <span>전체 내역 보기</span>
                        <ChevronRight size={14} className="shrink-0" />
                    </button>
                </div>

                <ul className="space-y-2 text-xs text-slate-600">
                    {previewChanges.map((item, idx) => (
                        <li key={idx} className="flex items-start gap-2 leading-relaxed">
                            <span className="w-1 h-1 rounded bg-slate-400 mt-2 shrink-0" />
                            <span className="break-words">{item}</span>
                        </li>
                    ))}
                </ul>

                {remainingCount > 0 && (
                    <div className="mt-4 pt-3 border-t border-slate-100">
                        <button
                            type="button"
                            onClick={() => setIsModalOpen(true)}
                            className="text-xs font-semibold text-teal-700 hover:text-teal-900 transition-colors"
                        >
                            외 {remainingCount}건 더 보기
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
                        className="w-full max-w-xl max-h-[85vh] bg-white rounded-lg shadow-md border border-slate-200 flex flex-col overflow-hidden"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
                            <div className="min-w-0">
                                <div className="flex items-center gap-2 text-slate-900">
                                    <History size={16} className="shrink-0" />
                                    <h2 id="release-notes-modal-title" className="text-base font-semibold truncate">
                                        전체 업데이트 내역
                                    </h2>
                                </div>
                                <p className="text-xs font-normal text-slate-500 mt-1 tabular-nums">현재 버전 v{APP_VERSION}</p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setIsModalOpen(false)}
                                aria-label="닫기"
                                className="p-2 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors shrink-0"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="overflow-y-auto custom-scrollbar p-5 space-y-6">
                            {RELEASE_NOTES.map((note) => (
                                <article key={note.version} className="space-y-3">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="inline-flex items-center px-2 py-1 rounded text-xs font-semibold bg-slate-100 text-slate-700 tabular-nums">
                                            v{note.version}
                                        </span>
                                        <span className="text-xs font-normal text-slate-500 tabular-nums">{note.date}</span>
                                    </div>
                                    <ul className="space-y-2 text-xs text-slate-600">
                                        {note.changes.map((item, idx) => (
                                            <li key={idx} className="flex items-start gap-2 leading-relaxed">
                                                <span className="w-1 h-1 rounded bg-slate-400 mt-2 shrink-0" />
                                                <span className="break-words">{item}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </article>
                            ))}

                            <p className="text-xs font-normal text-slate-500 text-center pt-4 border-t border-slate-100">
                                {RELEASE_NOTES_START_NOTICE}
                            </p>
                        </div>

                        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end">
                            <button
                                type="button"
                                onClick={() => setIsModalOpen(false)}
                                className="px-4 py-2 rounded bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors"
                            >
                                닫기
                            </button>
                        </div>
                    </div>
                </div>,
                document.body,
            )}
        </>
    );
};

export default ReleaseNotesCard;
