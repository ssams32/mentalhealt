import React, { useEffect, useMemo, useState } from 'react';
import {
    ChevronLeft,
    ChevronRight,
    ExternalLink,
    FileText,
    Image as ImageIcon,
    Paperclip,
    ZoomIn,
    ZoomOut,
} from 'lucide-react';
import { isAllowedPreviewUrl } from '../../utils/previewUrlGuard';

export interface MailAttachmentItem {
    id?: string;
    name: string;
    url?: string;
    type?: string;
    size?: number;
    pageCount?: number;
    uploadedAt?: string;
}

export type MailAttachmentKind = 'pdf' | 'image' | 'external';
export type MailDraftFieldValues = Record<string, string>;

const PDF_EXT_RE = /\.pdf(?:$|[?#])/i;
const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|bmp)(?:$|[?#])/i;
const IMAGE_MIME_RE = /^image\/(?:jpeg|jpg|png|gif|webp|bmp)$/i;

export function getMailAttachmentKey(att: MailAttachmentItem): string {
    return String(att.url || att.id || att.name || '');
}

export function classifyMailAttachmentKind(att?: MailAttachmentItem | null): MailAttachmentKind {
    if (!att || !att.url || !isAllowedPreviewUrl(att.url)) {
        return 'external';
    }
    const mime = String(att.type || '').trim().toLowerCase();
    const name = String(att.name || '').trim();
    const url = String(att.url || '').trim();

    if (mime === 'application/pdf' || PDF_EXT_RE.test(name) || PDF_EXT_RE.test(url)) {
        return 'pdf';
    }
    if (IMAGE_MIME_RE.test(mime) || IMAGE_EXT_RE.test(name) || IMAGE_EXT_RE.test(url)) {
        return 'image';
    }
    return 'external';
}

export function isPreviewableMailAttachment(att?: MailAttachmentItem | null): boolean {
    return classifyMailAttachmentKind(att) !== 'external';
}

export function findFirstPreviewableAttachment(
    attachments?: readonly MailAttachmentItem[] | null,
): MailAttachmentItem | null {
    if (!Array.isArray(attachments)) return null;
    for (const att of attachments) {
        if (isPreviewableMailAttachment(att)) {
            return att;
        }
    }
    return null;
}

export function resolveActiveMailAttachment(
    attachments?: readonly MailAttachmentItem[] | null,
    selectedKey?: string | null,
): MailAttachmentItem | null {
    if (!Array.isArray(attachments) || attachments.length === 0) return null;
    if (selectedKey) {
        const matched = attachments.find(
            (att) => getMailAttachmentKey(att) === selectedKey && isPreviewableMailAttachment(att),
        );
        if (matched) return matched;
    }
    return findFirstPreviewableAttachment(attachments);
}

export function deriveAgeFromBirthDateInput(
    rawValue: unknown,
    referenceYear?: number,
): string | null {
    const digits = String(rawValue ?? '').replace(/[^0-9]/g, '');
    if (digits.length !== 8) return null;
    const year = parseInt(digits.slice(0, 4), 10);
    const month = parseInt(digits.slice(4, 6), 10);
    const day = parseInt(digits.slice(6, 8), 10);
    const currentYear =
        referenceYear ??
        Number(
            new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Seoul',
                year: 'numeric',
            }).format(new Date()),
        );
    if (!Number.isFinite(year) || year < 1900 || year > currentYear || month < 1 || month > 12) {
        return null;
    }
    const maxDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day < 1 || day > maxDays) return null;
    const age = currentYear - year;
    if (age < 0 || age > 130) return null;
    return String(age);
}

export function applyMailDraftFieldChange(
    prevDraft: MailDraftFieldValues | undefined,
    item: Record<string, any> | null | undefined,
    field: string,
    value: string,
): MailDraftFieldValues {
    const nextDraft: MailDraftFieldValues = {
        ...(prevDraft || {}),
        [field]: value,
    };
    if (field === 'birthDate') {
        const existingAge =
            nextDraft.age !== undefined
                ? nextDraft.age
                : item?.age !== undefined && item?.age !== null
                    ? String(item.age)
                    : '';
        if (!existingAge.trim()) {
            const derivedAge = deriveAgeFromBirthDateInput(value);
            if (derivedAge !== null) {
                nextDraft.age = derivedAge;
            }
        }
    }
    return nextDraft;
}

export function mergeMailDraftIntoItem<T extends Record<string, any>>(
    item: T,
    draft?: MailDraftFieldValues | null,
): T {
    if (!draft) return item;
    const entries = Object.entries(draft);
    if (entries.length === 0) return item;

    const merged: Record<string, any> = { ...item };
    for (const [field, rawValue] of entries) {
        const trimmed = typeof rawValue === 'string' ? rawValue.trim() : rawValue;
        merged[field] = trimmed;
        if (field === 'agency' && 'requestAgency' in merged) {
            merged.requestAgency = trimmed;
        }
        if (field === 'requesterName' && 'requestorName' in merged) {
            merged.requestorName = trimmed;
        }
        if (field === 'requesterPhone' && 'agencyPhone' in merged) {
            merged.agencyPhone = trimmed;
        }
    }
    return merged as T;
}

export function normalizePositivePageCount(value: unknown): number | null {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(num) || num < 1) return null;
    return num;
}

export function stripUrlFragment(rawUrl: string): string {
    const hashIndex = rawUrl.indexOf('#');
    return hashIndex === -1 ? rawUrl : rawUrl.slice(0, hashIndex);
}

export function buildPdfMetaUrl(rawUrl?: string | null): string | null {
    if (!rawUrl || !isAllowedPreviewUrl(rawUrl)) return null;
    const base = stripUrlFragment(rawUrl.trim());
    if (!base.startsWith('/attachments/')) return null;
    return `${base}${base.includes('?') ? '&' : '?'}meta=1`;
}

export function buildPdfViewerSrc(rawUrl: string, page: number, hasNavigated: boolean): string {
    const safePage = Number.isInteger(page) && page >= 1 ? page : 1;
    if (!hasNavigated && safePage === 1) {
        return rawUrl;
    }
    return `${stripUrlFragment(rawUrl)}#page=${safePage}`;
}

export function buildPdfNewTabHref(rawUrl: string, page: number): string {
    const safePage = Number.isInteger(page) && page >= 1 ? page : 1;
    if (safePage <= 1) {
        return rawUrl;
    }
    return `${stripUrlFragment(rawUrl)}#page=${safePage}`;
}

interface MailDocumentViewerProps {
    attachments?: readonly MailAttachmentItem[] | null;
    selectedKey?: string | null;
    onSelectAttachment?: (att: MailAttachmentItem) => void;
}

const MailDocumentViewer: React.FC<MailDocumentViewerProps> = ({
    attachments = [],
    selectedKey = null,
    onSelectAttachment,
}) => {
    const safeList = useMemo(() => (Array.isArray(attachments) ? attachments : []), [attachments]);
    const previewableList = useMemo(
        () => safeList.filter((att) => isPreviewableMailAttachment(att)),
        [safeList],
    );
    const externalOpenableList = useMemo(
        () =>
            safeList.filter(
                (att) =>
                    !isPreviewableMailAttachment(att) &&
                    Boolean(att?.url && isAllowedPreviewUrl(att.url)) &&
                    !/\.eml(?:$|[?#])/i.test(String(att.url || att.name || '')),
            ),
        [safeList],
    );

    const activeAttachment = useMemo(
        () => resolveActiveMailAttachment(safeList, selectedKey),
        [safeList, selectedKey],
    );
    const activeKind = classifyMailAttachmentKind(activeAttachment);
    const activeKey = activeAttachment ? getMailAttachmentKey(activeAttachment) : '';

    const [zoom, setZoom] = useState(1);
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const [pdfNavState, setPdfNavState] = useState<{
        attachmentKey: string;
        page: number;
        navigated: boolean;
    }>({ attachmentKey: '', page: 1, navigated: false });
    const [pdfMetaState, setPdfMetaState] = useState<{
        attachmentKey: string;
        pageCount: number | null;
        unknownLength: boolean;
    }>({ attachmentKey: '', pageCount: null, unknownLength: false });

    useEffect(() => {
        setZoom(1);
        setFailedUrl(null);
    }, [activeKey]);

    const explicitPdfPageCount = normalizePositivePageCount(activeAttachment?.pageCount);

    useEffect(() => {
        if (activeKind !== 'pdf' || !activeAttachment?.url || explicitPdfPageCount !== null) {
            return;
        }
        const metaUrl = buildPdfMetaUrl(activeAttachment.url);
        if (!metaUrl || typeof fetch !== 'function') {
            return;
        }
        let cancelled = false;
        const controller = new AbortController();

        (async () => {
            try {
                const res = await fetch(metaUrl, {
                    credentials: 'include',
                    signal: controller.signal,
                });
                if (!res.ok || cancelled) return;
                const data = await res.json();
                if (cancelled) return;
                const parsedCount = normalizePositivePageCount(data?.pageCount);
                setPdfMetaState({
                    attachmentKey: activeKey,
                    pageCount: parsedCount,
                    unknownLength: parsedCount === null,
                });
            } catch {
                return;
            }
        })();

        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [activeKind, activeAttachment?.url, activeKey, explicitPdfPageCount]);

    const detectedPdfPageCount = pdfMetaState.attachmentKey === activeKey ? pdfMetaState.pageCount : null;
    const isUnknownLengthPdf =
        explicitPdfPageCount === null &&
        pdfMetaState.attachmentKey === activeKey &&
        pdfMetaState.unknownLength;
    const resolvedPdfPageCount = explicitPdfPageCount ?? detectedPdfPageCount;

    const rawPdfPage = pdfNavState.attachmentKey === activeKey ? pdfNavState.page : 1;
    const hasNavigatedPdfPage = pdfNavState.attachmentKey === activeKey ? pdfNavState.navigated : false;
    const currentPdfPage =
        resolvedPdfPageCount !== null
            ? Math.min(Math.max(1, rawPdfPage), resolvedPdfPageCount)
            : Math.max(1, rawPdfPage);

    const handlePdfPageChange = (targetPage: number) => {
        if (!Number.isFinite(targetPage)) return;
        const rounded = Math.trunc(targetPage);
        const bounded =
            resolvedPdfPageCount !== null
                ? Math.min(Math.max(1, rounded), resolvedPdfPageCount)
                : Math.max(1, rounded);
        setPdfNavState({
            attachmentKey: activeKey,
            page: bounded,
            navigated: true,
        });
    };

    const showPdfPageControls =
        activeKind === 'pdf' &&
        Boolean(activeAttachment?.url) &&
        ((resolvedPdfPageCount !== null && resolvedPdfPageCount > 1) || isUnknownLengthPdf);

    const pdfIframeSrc =
        activeKind === 'pdf' && activeAttachment?.url
            ? buildPdfViewerSrc(activeAttachment.url, currentPdfPage, hasNavigatedPdfPage)
            : '';

    const openNewTabHref =
        activeAttachment?.url && activeKind === 'pdf'
            ? buildPdfNewTabHref(activeAttachment.url, currentPdfPage)
            : activeAttachment?.url || '';

    const hasImageLoadError = Boolean(activeAttachment?.url && failedUrl === activeAttachment.url);
    const showAttachmentBar =
        previewableList.length > 1 || (previewableList.length >= 1 && externalOpenableList.length >= 1);

    return (
        <div
            data-testid="mail-document-viewer"
            className="rounded-2xl border border-slate-800 bg-slate-900 text-slate-100 shadow-lg overflow-hidden flex flex-col h-[560px] lg:h-[720px]"
        >
            <div className="px-3.5 py-2.5 bg-slate-950/90 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-[160px] flex-1">
                    {activeKind === 'image' ? (
                        <ImageIcon size={15} className="text-amber-400 shrink-0" />
                    ) : (
                        <FileText size={15} className="text-sky-400 shrink-0" />
                    )}
                    <span className="text-xs font-black text-white truncate">
                        {activeAttachment ? activeAttachment.name : '원본 문서 미리보기'}
                    </span>
                    {activeAttachment && (
                        <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 shrink-0">
                            {activeKind === 'pdf' ? 'PDF 문서' : '스캔 이미지'}
                        </span>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {showPdfPageControls && (
                        <div
                            data-testid="mail-pdf-page-controls"
                            role="group"
                            aria-label="PDF 페이지 이동"
                            className="inline-flex items-center bg-slate-800 rounded-lg border border-slate-700 p-0.5"
                        >
                            <button
                                type="button"
                                data-testid="mail-pdf-prev-page"
                                onClick={() => handlePdfPageChange(currentPdfPage - 1)}
                                disabled={currentPdfPage <= 1}
                                className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-black text-slate-200 hover:text-white hover:bg-slate-700 disabled:text-slate-600 disabled:hover:bg-transparent disabled:cursor-not-allowed rounded transition-colors whitespace-nowrap"
                                title="이전 장"
                                aria-label="이전 장"
                            >
                                <ChevronLeft size={13} />
                                <span>이전 장</span>
                            </button>
                            <div className="relative inline-flex items-center border-x border-slate-700/80">
                                <span
                                    data-testid="mail-pdf-page-indicator"
                                    className="px-2 py-0.5 text-[11px] font-black tabular-nums text-slate-100 whitespace-nowrap pointer-events-none"
                                >
                                    {resolvedPdfPageCount !== null
                                        ? `${currentPdfPage} / ${resolvedPdfPageCount}장`
                                        : `${currentPdfPage}장`}
                                </span>
                                {resolvedPdfPageCount !== null && (
                                    <select
                                        aria-label="PDF 페이지 선택"
                                        data-testid="mail-pdf-page-select"
                                        value={String(currentPdfPage)}
                                        onChange={(e) => handlePdfPageChange(Number(e.target.value))}
                                        title="원하는 장으로 바로 이동"
                                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                    >
                                        {Array.from({ length: resolvedPdfPageCount }, (_, idx) => idx + 1).map(
                                            (pageNum) => (
                                                <option key={pageNum} value={String(pageNum)}>
                                                    {`${pageNum} / ${resolvedPdfPageCount}장`}
                                                </option>
                                            ),
                                        )}
                                    </select>
                                )}
                            </div>
                            <button
                                type="button"
                                data-testid="mail-pdf-next-page"
                                onClick={() => handlePdfPageChange(currentPdfPage + 1)}
                                disabled={resolvedPdfPageCount !== null ? currentPdfPage >= resolvedPdfPageCount : false}
                                className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-black text-slate-200 hover:text-white hover:bg-slate-700 disabled:text-slate-600 disabled:hover:bg-transparent disabled:cursor-not-allowed rounded transition-colors whitespace-nowrap"
                                title="다음 장"
                                aria-label="다음 장"
                            >
                                <span>다음 장</span>
                                <ChevronRight size={13} />
                            </button>
                        </div>
                    )}

                    {activeKind === 'image' && !hasImageLoadError && (
                        <div className="inline-flex items-center bg-slate-800 rounded-lg border border-slate-700 p-0.5">
                            <button
                                type="button"
                                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                                className="p-1 text-slate-300 hover:text-white hover:bg-slate-700 rounded transition-colors"
                                title="축소"
                                aria-label="이미지 축소"
                            >
                                <ZoomOut size={13} />
                            </button>
                            <button
                                type="button"
                                onClick={() => setZoom(1)}
                                className="px-1.5 py-0.5 text-[11px] font-black text-slate-200 hover:text-white"
                                title="원래 크기"
                            >
                                {Math.round(zoom * 100)}%
                            </button>
                            <button
                                type="button"
                                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                                className="p-1 text-slate-300 hover:text-white hover:bg-slate-700 rounded transition-colors"
                                title="확대"
                                aria-label="이미지 확대"
                            >
                                <ZoomIn size={13} />
                            </button>
                        </div>
                    )}

                    {activeAttachment?.url && isAllowedPreviewUrl(openNewTabHref) && (
                        <a
                            href={openNewTabHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="mail-viewer-open-new-tab"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-black bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 transition-colors whitespace-nowrap"
                        >
                            <ExternalLink size={12} />
                            <span>새 탭으로 열기</span>
                        </a>
                    )}
                </div>
            </div>

            {showAttachmentBar && (
                <div className="px-3 py-1.5 bg-slate-900 border-b border-slate-800 flex items-center gap-1.5 overflow-x-auto shrink-0">
                    {previewableList.map((att) => {
                        const key = getMailAttachmentKey(att);
                        const isCurrent = key === activeKey;
                        return (
                            <button
                                key={key}
                                type="button"
                                data-testid="mail-viewer-tab-preview"
                                onClick={() => onSelectAttachment?.(att)}
                                aria-pressed={isCurrent}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors ${
                                    isCurrent
                                        ? 'bg-sky-600 text-white'
                                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white'
                                }`}
                            >
                                {classifyMailAttachmentKind(att) === 'image' ? (
                                    <ImageIcon size={11} />
                                ) : (
                                    <FileText size={11} />
                                )}
                                <span>{att.name}</span>
                            </button>
                        );
                    })}
                    {externalOpenableList.map((att) => (
                        <a
                            key={getMailAttachmentKey(att)}
                            href={att.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="mail-viewer-tab-external"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap bg-slate-800/80 text-slate-300 hover:bg-slate-700 hover:text-white border border-slate-700/80 transition-colors"
                        >
                            <Paperclip size={11} />
                            <span>{att.name}</span>
                            <ExternalLink size={10} className="text-sky-300" />
                        </a>
                    ))}
                </div>
            )}

            <div className="flex-1 min-h-0 flex flex-col bg-slate-800/90 relative">
                {activeAttachment && activeAttachment.url && activeKind === 'pdf' ? (
                    <iframe
                        key={activeAttachment.url}
                        src={pdfIframeSrc}
                        title={activeAttachment.name || 'PDF 첨부 미리보기'}
                        data-testid="mail-document-iframe"
                        className="w-full flex-1 min-h-[380px] bg-white border-0"
                    />
                ) : activeAttachment && activeAttachment.url && activeKind === 'image' && !hasImageLoadError ? (
                    <div className="flex-1 min-h-[380px] overflow-auto p-3 sm:p-4 flex items-start justify-center">
                        <img
                            key={activeAttachment.url}
                            src={activeAttachment.url}
                            alt={activeAttachment.name || '그림 첨부 미리보기'}
                            data-testid="mail-document-image"
                            onError={() => setFailedUrl(activeAttachment.url || null)}
                            style={
                                zoom !== 1
                                    ? { width: `${Math.round(zoom * 100)}%`, maxWidth: 'none' }
                                    : undefined
                            }
                            className="max-w-full h-auto object-contain rounded-lg shadow-2xl bg-white mx-auto"
                        />
                    </div>
                ) : activeAttachment && hasImageLoadError ? (
                    <div className="flex-1 min-h-[360px] p-6 flex flex-col items-center justify-center text-center gap-3">
                        <FileText size={32} className="text-slate-400" />
                        <p className="text-sm font-black text-white">
                            문서 이미지를 화면에 불러오지 못했습니다.
                        </p>
                        <p className="text-xs font-bold text-slate-400 max-w-sm leading-relaxed">
                            로그인 세션이나 열람 권한을 확인하거나 새 탭으로 열어 원본을 확인해 주세요.
                        </p>
                        {activeAttachment.url && isAllowedPreviewUrl(activeAttachment.url) && (
                            <a
                                href={activeAttachment.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-black transition-colors"
                            >
                                <ExternalLink size={13} />
                                <span>새 탭으로 열기 ({activeAttachment.name})</span>
                            </a>
                        )}
                    </div>
                ) : (
                    <div
                        data-testid="mail-document-empty"
                        className="flex-1 min-h-[360px] p-6 flex flex-col items-center justify-center text-center gap-3"
                    >
                        <div className="w-12 h-12 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center">
                            <FileText size={24} className="text-slate-400" />
                        </div>
                        <div className="space-y-1 max-w-sm">
                            <p className="text-sm font-black text-slate-100">
                                {externalOpenableList.length > 0
                                    ? '브라우저에서 바로 볼 수 있는 PDF·그림파일이 없습니다.'
                                    : '미리볼 수 있는 첨부 문서가 없습니다.'}
                            </p>
                            <p className="text-xs font-bold text-slate-400 leading-relaxed">
                                {externalOpenableList.length > 0
                                    ? 'HWP·텍스트 첨부는 아래 링크를 눌러 새 탭에서 원본을 확인하세요.'
                                    : '오른쪽 메일 정보와 본문 내용을 확인한 뒤 접수 항목을 입력해 주세요.'}
                            </p>
                        </div>
                        {externalOpenableList.length > 0 && (
                            <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
                                {externalOpenableList.map((att) => (
                                    <a
                                        key={getMailAttachmentKey(att)}
                                        href={att.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        data-testid="mail-viewer-external-link"
                                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 text-xs font-black transition-colors"
                                    >
                                        <Paperclip size={12} />
                                        <span>{att.name}</span>
                                        <ExternalLink size={12} />
                                        <span>새 탭으로 열기</span>
                                    </a>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default MailDocumentViewer;
