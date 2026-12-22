import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    AlertTriangle,
    ChevronLeft,
    ChevronRight,
    Download,
    ExternalLink,
    FileText,
    Image as ImageIcon,
    Loader2,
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

export type MailAttachmentKind = 'pdf' | 'image' | 'hwp' | 'external';
export type MailDraftFieldValues = Record<string, string>;

export interface HangulParagraphBlock {
    kind: 'paragraph';
    text: string;
    align?: 'left' | 'center' | 'right' | 'justify';
    bold?: boolean;
    fontSizePt?: number;
}

export interface HangulImageBlock {
    kind: 'image';
    dataUrl: string;
    alt?: string;
}

export interface HangulTableCell {
    row: number;
    col: number;
    rowSpan: number;
    colSpan: number;
    width?: number;
    blocks: HangulPageBlock[];
}

export interface HangulTableBlock {
    kind: 'table';
    rowCount: number;
    colCount: number;
    rows: HangulTableCell[][];
}

export type HangulPageBlock = HangulParagraphBlock | HangulTableBlock | HangulImageBlock;

export interface HangulPreviewPage {
    pageNum: number;
    blocks: HangulPageBlock[];
}

const PDF_EXT_RE = /\.pdf(?:$|[?#])/i;
const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|bmp)(?:$|[?#])/i;
const IMAGE_MIME_RE = /^image\/(?:jpeg|jpg|png|gif|webp|bmp)$/i;
const HWP_EXT_RE = /\.hwpx?(?:$|[?#])/i;
const HWPX_EXT_RE = /\.hwpx(?:$|[?#])/i;
const HWP_MIME_RE =
    /^application\/(?:x-hwp|haansofthwp|vnd\.hancom\.hwp|vnd\.hancom\.hwpx|hwp\+zip|x-hwpx)$/i;
const SAFE_RASTER_DATA_URL_RE =
    /^data:image\/(?:png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$/i;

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
    if (HWP_MIME_RE.test(mime) || HWP_EXT_RE.test(name) || HWP_EXT_RE.test(url)) {
        return 'hwp';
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

export function buildHangulPreviewUrl(rawUrl?: string | null): string | null {
    if (!rawUrl || !isAllowedPreviewUrl(rawUrl)) return null;
    const base = stripUrlFragment(rawUrl.trim());
    if (!base.startsWith('/attachments/')) return null;
    return `${base}${base.includes('?') ? '&' : '?'}preview=1`;
}

export function buildAttachmentDownloadUrl(rawUrl?: string | null): string {
    if (!rawUrl || !isAllowedPreviewUrl(rawUrl)) return '';
    const base = stripUrlFragment(rawUrl.trim());
    if (!base.startsWith('/attachments/')) return rawUrl;
    return `${base}${base.includes('?') ? '&' : '?'}download=1`;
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

type HwpViewerState =
    | { attachmentKey: string; status: 'loading' }
    | {
          attachmentKey: string;
          status: 'ready';
          format: 'hwp' | 'hwpx';
          pages: HangulPreviewPage[];
          pageCount: number;
      }
    | {
          attachmentKey: string;
          status: 'error';
          locked: boolean;
          reason: string;
      };

function describeHangulFallback(locked: boolean, reason: string): { title: string; detail: string } {
    if (reason === 'AUTH_DENIED') {
        return {
            title: '문서를 불러올 권한이 없거나 로그인 세션이 만료되었습니다.',
            detail: '로그인 상태를 확인한 뒤 다시 시도해 주세요.',
        };
    }
    if (reason === 'HWP_DISTRIBUTION_DOCUMENT') {
        return {
            title: '배포용으로 잠긴 한글 문서라 화면 미리보기를 지원하지 않습니다.',
            detail: '아래 단추로 원본 파일을 새 탭으로 열거나 내려받아 한컴오피스에서 확인해 주세요.',
        };
    }
    if (locked || reason === 'HWP_PASSWORD_PROTECTED' || reason === 'HWPX_ENCRYPTED') {
        return {
            title: '암호가 설정된 한글 문서라 화면에 바로 표시할 수 없습니다.',
            detail: '메일 제목이나 본문에 적힌 암호를 확인한 뒤 원본 파일을 내려받아 열어 주세요.',
        };
    }
    if (reason === 'FILE_TOO_LARGE' || reason === 'OUTPUT_LIMIT_EXCEEDED') {
        return {
            title: '문서 용량이 너무 커서 화면 미리보기를 생략했습니다.',
            detail: '아래 단추로 원본 파일을 내려받아 확인해 주세요.',
        };
    }
    return {
        title: '한글 문서를 화면용으로 변환하지 못했습니다.',
        detail: '파일이 손상되었거나 지원하지 않는 형식일 수 있습니다. 새 탭으로 열거나 내려받아 원본을 확인해 주세요.',
    };
}

function isLikelyFormLabelCell(cell: HangulTableCell, colCount: number): boolean {
    if (cell.colSpan > 1) return false;
    const text = cell.blocks
        .map((b) => (b.kind === 'paragraph' ? b.text : ''))
        .join('')
        .trim();
    if (!text || text.length > 14) return false;
    if (cell.col === 0 && colCount >= 2) return true;
    if (colCount >= 4 && cell.col % 2 === 0) return true;
    return false;
}

function renderHangulBlocks(blocks: readonly HangulPageBlock[], keyPrefix: string): React.ReactNode {
    return blocks.map((block, idx) => {
        const key = `${keyPrefix}-b${idx}`;
        if (block.kind === 'image') {
            if (!SAFE_RASTER_DATA_URL_RE.test(block.dataUrl)) {
                return null;
            }
            return (
                <div key={key} className="my-2.5 flex justify-center">
                    <img
                        src={block.dataUrl}
                        alt={block.alt || '문서 내 그림'}
                        data-testid="mail-hwp-embedded-image"
                        className="max-w-full h-auto rounded border border-slate-200 shadow-sm"
                    />
                </div>
            );
        }

        if (block.kind === 'table') {
            return (
                <div key={key} className="my-2.5 overflow-x-auto">
                    <table
                        data-testid="mail-hwp-table"
                        className="w-full border-collapse border border-slate-500 text-[13px] text-slate-900"
                    >
                        <tbody>
                            {block.rows.map((rowCells, rIdx) => (
                                <tr key={`${key}-r${rIdx}`}>
                                    {rowCells.map((cell) => {
                                        const isLabel = isLikelyFormLabelCell(cell, block.colCount);
                                        return (
                                            <td
                                                key={`${key}-c${cell.row}-${cell.col}`}
                                                rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                                                colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                                                className={`border border-slate-400 px-2.5 py-2 align-middle break-words ${
                                                    isLabel
                                                        ? 'bg-slate-100/90 font-extrabold text-slate-800 text-center w-[110px]'
                                                        : 'bg-white font-medium text-slate-900'
                                                }`}
                                            >
                                                {renderHangulBlocks(cell.blocks, `${key}-c${cell.row}-${cell.col}`)}
                                            </td>
                                        );
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            );
        }

        const text = block.text ?? '';
        if (!text.trim()) {
            return <div key={key} className="h-2.5" aria-hidden="true" />;
        }
        const alignClass =
            block.align === 'center'
                ? 'text-center'
                : block.align === 'right'
                    ? 'text-right'
                    : 'text-left';
        const pt = block.fontSizePt ?? 10.5;
        const sizeClass =
            pt >= 20
                ? 'text-xl sm:text-2xl tracking-wide my-2'
                : pt >= 15
                    ? 'text-base sm:text-lg my-1.5'
                    : pt >= 12.5
                        ? 'text-[15px] my-1'
                        : 'text-[13.5px] my-0.5';
        const weightClass = block.bold || pt >= 16 ? 'font-extrabold text-slate-950' : 'font-medium text-slate-800';

        return (
            <p
                key={key}
                style={{ tabSize: 4 }}
                className={`leading-relaxed whitespace-pre-wrap break-words ${alignClass} ${sizeClass} ${weightClass}`}
            >
                {text}
            </p>
        );
    });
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
    const [hwpState, setHwpState] = useState<HwpViewerState>({
        attachmentKey: '',
        status: 'loading',
    });
    const [hwpNavState, setHwpNavState] = useState<{
        attachmentKey: string;
        page: number;
    }>({ attachmentKey: '', page: 1 });
    const hwpScrollRef = useRef<HTMLDivElement | null>(null);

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

    useEffect(() => {
        if (activeKind !== 'hwp' || !activeAttachment?.url) {
            return;
        }
        const previewUrl = buildHangulPreviewUrl(activeAttachment.url);
        if (!previewUrl || typeof fetch !== 'function') {
            setHwpState({
                attachmentKey: activeKey,
                status: 'error',
                locked: false,
                reason: 'UNSUPPORTED_URL',
            });
            return;
        }

        let cancelled = false;
        const controller = new AbortController();
        setHwpState({ attachmentKey: activeKey, status: 'loading' });

        (async () => {
            try {
                const res = await fetch(previewUrl, {
                    credentials: 'include',
                    signal: controller.signal,
                });
                if (cancelled) return;
                if (res.status === 401 || res.status === 403) {
                    setHwpState({
                        attachmentKey: activeKey,
                        status: 'error',
                        locked: false,
                        reason: 'AUTH_DENIED',
                    });
                    return;
                }
                if (!res.ok) {
                    setHwpState({
                        attachmentKey: activeKey,
                        status: 'error',
                        locked: false,
                        reason: 'HTTP_ERROR',
                    });
                    return;
                }
                const data = await res.json();
                if (cancelled) return;
                if (data?.ok === true && Array.isArray(data.pages) && data.pages.length > 0) {
                    const count = normalizePositivePageCount(data.pageCount) ?? data.pages.length;
                    setHwpState({
                        attachmentKey: activeKey,
                        status: 'ready',
                        format: data.format === 'hwpx' ? 'hwpx' : 'hwp',
                        pages: data.pages,
                        pageCount: Math.min(count, data.pages.length),
                    });
                } else {
                    setHwpState({
                        attachmentKey: activeKey,
                        status: 'error',
                        locked: Boolean(data?.locked),
                        reason: String(data?.reason || 'PARSE_FAILED'),
                    });
                }
            } catch {
                if (cancelled) return;
                setHwpState({
                    attachmentKey: activeKey,
                    status: 'error',
                    locked: false,
                    reason: 'FETCH_FAILED',
                });
            }
        })();

        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [activeKind, activeAttachment?.url, activeKey]);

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

    const currentHwpView: HwpViewerState =
        hwpState.attachmentKey === activeKey
            ? hwpState
            : { attachmentKey: activeKey, status: 'loading' };
    const resolvedHwpPageCount =
        currentHwpView.status === 'ready' ? currentHwpView.pageCount : null;
    const rawHwpPage = hwpNavState.attachmentKey === activeKey ? hwpNavState.page : 1;
    const currentHwpPage =
        resolvedHwpPageCount !== null
            ? Math.min(Math.max(1, rawHwpPage), resolvedHwpPageCount)
            : 1;

    const handleHwpPageChange = (targetPage: number) => {
        if (!Number.isFinite(targetPage) || resolvedHwpPageCount === null) return;
        const bounded = Math.min(Math.max(1, Math.trunc(targetPage)), resolvedHwpPageCount);
        setHwpNavState({
            attachmentKey: activeKey,
            page: bounded,
        });
        if (hwpScrollRef.current && typeof hwpScrollRef.current.scrollTo === 'function') {
            hwpScrollRef.current.scrollTo({ top: 0 });
        }
    };

    const showPdfPageControls =
        activeKind === 'pdf' &&
        Boolean(activeAttachment?.url) &&
        ((resolvedPdfPageCount !== null && resolvedPdfPageCount > 1) || isUnknownLengthPdf);

    const showHwpPageControls =
        activeKind === 'hwp' &&
        currentHwpView.status === 'ready' &&
        currentHwpView.pageCount > 1;

    const pdfIframeSrc =
        activeKind === 'pdf' && activeAttachment?.url
            ? buildPdfViewerSrc(activeAttachment.url, currentPdfPage, hasNavigatedPdfPage)
            : '';

    const openNewTabHref =
        activeAttachment?.url && activeKind === 'pdf'
            ? buildPdfNewTabHref(activeAttachment.url, currentPdfPage)
            : activeAttachment?.url || '';

    const downloadHref = activeAttachment?.url ? buildAttachmentDownloadUrl(activeAttachment.url) : '';

    const hasImageLoadError = Boolean(activeAttachment?.url && failedUrl === activeAttachment.url);
    const showZoomControls =
        (activeKind === 'image' && !hasImageLoadError) ||
        (activeKind === 'hwp' && currentHwpView.status === 'ready');
    const showAttachmentBar =
        previewableList.length > 1 || (previewableList.length >= 1 && externalOpenableList.length >= 1);

    const activeKindBadgeLabel =
        activeKind === 'pdf'
            ? 'PDF 문서'
            : activeKind === 'image'
                ? '스캔 이미지'
                : activeKind === 'hwp'
                    ? currentHwpView.status === 'ready'
                        ? currentHwpView.format === 'hwpx'
                            ? '한글(HWPX) 문서'
                            : '한글(HWP) 문서'
                        : HWPX_EXT_RE.test(String(activeAttachment?.name || activeAttachment?.url || ''))
                            ? '한글(HWPX) 문서'
                            : '한글(HWP) 문서'
                    : '';

    const activeHwpPageObj =
        currentHwpView.status === 'ready'
            ? currentHwpView.pages[currentHwpPage - 1] || currentHwpView.pages[0]
            : null;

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
                    {activeAttachment && activeKindBadgeLabel && (
                        <span
                            data-testid="mail-viewer-kind-badge"
                            className="text-[10px] font-black px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 shrink-0"
                        >
                            {activeKindBadgeLabel}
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

                    {showHwpPageControls && resolvedHwpPageCount !== null && (
                        <div
                            data-testid="mail-hwp-page-controls"
                            role="group"
                            aria-label="한글 문서 페이지 이동"
                            className="inline-flex items-center bg-slate-800 rounded-lg border border-slate-700 p-0.5"
                        >
                            <button
                                type="button"
                                data-testid="mail-hwp-prev-page"
                                onClick={() => handleHwpPageChange(currentHwpPage - 1)}
                                disabled={currentHwpPage <= 1}
                                className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-black text-slate-200 hover:text-white hover:bg-slate-700 disabled:text-slate-600 disabled:hover:bg-transparent disabled:cursor-not-allowed rounded transition-colors whitespace-nowrap"
                                title="이전 장"
                                aria-label="이전 장"
                            >
                                <ChevronLeft size={13} />
                                <span>이전 장</span>
                            </button>
                            <div className="relative inline-flex items-center border-x border-slate-700/80">
                                <span
                                    data-testid="mail-hwp-page-indicator"
                                    className="px-2 py-0.5 text-[11px] font-black tabular-nums text-slate-100 whitespace-nowrap pointer-events-none"
                                >
                                    {`${currentHwpPage} / ${resolvedHwpPageCount}장`}
                                </span>
                                <select
                                    aria-label="한글 문서 페이지 선택"
                                    data-testid="mail-hwp-page-select"
                                    value={String(currentHwpPage)}
                                    onChange={(e) => handleHwpPageChange(Number(e.target.value))}
                                    title="원하는 장으로 바로 이동"
                                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                >
                                    {Array.from({ length: resolvedHwpPageCount }, (_, idx) => idx + 1).map(
                                        (pageNum) => (
                                            <option key={pageNum} value={String(pageNum)}>
                                                {`${pageNum} / ${resolvedHwpPageCount}장`}
                                            </option>
                                        ),
                                    )}
                                </select>
                            </div>
                            <button
                                type="button"
                                data-testid="mail-hwp-next-page"
                                onClick={() => handleHwpPageChange(currentHwpPage + 1)}
                                disabled={currentHwpPage >= resolvedHwpPageCount}
                                className="inline-flex items-center gap-0.5 px-2 py-0.5 text-[11px] font-black text-slate-200 hover:text-white hover:bg-slate-700 disabled:text-slate-600 disabled:hover:bg-transparent disabled:cursor-not-allowed rounded transition-colors whitespace-nowrap"
                                title="다음 장"
                                aria-label="다음 장"
                            >
                                <span>다음 장</span>
                                <ChevronRight size={13} />
                            </button>
                        </div>
                    )}

                    {showZoomControls && (
                        <div className="inline-flex items-center bg-slate-800 rounded-lg border border-slate-700 p-0.5">
                            <button
                                type="button"
                                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                                className="p-1 text-slate-300 hover:text-white hover:bg-slate-700 rounded transition-colors"
                                title="축소"
                                aria-label={activeKind === 'image' ? '이미지 축소' : '문서 축소'}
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
                                aria-label={activeKind === 'image' ? '이미지 확대' : '문서 확대'}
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
                            <span>{activeKind === 'hwp' ? '원본 내려받기' : '새 탭으로 열기'}</span>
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
                ) : activeAttachment && activeAttachment.url && activeKind === 'hwp' ? (
                    currentHwpView.status === 'loading' ? (
                        <div
                            data-testid="mail-document-hwp-loading"
                            className="flex-1 min-h-[360px] p-6 flex flex-col items-center justify-center text-center gap-2.5"
                        >
                            <Loader2 size={28} className="text-sky-400 animate-spin" />
                            <p className="text-xs font-black text-slate-200">
                                한글 문서를 화면용으로 불러오는 중입니다...
                            </p>
                        </div>
                    ) : currentHwpView.status === 'ready' && activeHwpPageObj ? (
                        <div
                            ref={hwpScrollRef}
                            data-testid="mail-document-hwp"
                            className="flex-1 min-h-[380px] overflow-auto p-3 sm:p-5"
                        >
                            <article
                                data-testid="mail-document-hwp-sheet"
                                style={
                                    zoom !== 1
                                        ? {
                                              fontSize: `${Math.round(zoom * 100)}%`,
                                              width: `${Math.round(Math.max(100, zoom * 100))}%`,
                                              maxWidth: zoom > 1 ? 'none' : '760px',
                                          }
                                        : undefined
                                }
                                className="mx-auto w-full max-w-[760px] min-h-[540px] bg-white text-slate-900 rounded-lg shadow-2xl border border-slate-300 px-6 py-7 sm:px-10 sm:py-9 flex flex-col justify-between"
                            >
                                <div>
                                    {renderHangulBlocks(activeHwpPageObj.blocks, `p${currentHwpPage}`)}
                                </div>
                                {currentHwpView.pageCount > 1 && (
                                    <div
                                        data-testid="mail-document-hwp-sheet-footer"
                                        className="mt-6 pt-3 border-t border-slate-200 text-center text-[11px] font-bold text-slate-400 tabular-nums"
                                    >
                                        {`- ${currentHwpPage} / ${currentHwpView.pageCount} -`}
                                    </div>
                                )}
                            </article>
                        </div>
                    ) : (
                        (() => {
                            const errView =
                                currentHwpView.status === 'error'
                                    ? currentHwpView
                                    : { locked: false, reason: 'PARSE_FAILED' };
                            const msg = describeHangulFallback(errView.locked, errView.reason);
                            return (
                                <div
                                    data-testid="mail-document-hwp-fallback"
                                    className="flex-1 min-h-[360px] p-6 flex flex-col items-center justify-center text-center gap-3"
                                >
                                    <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-400/40 flex items-center justify-center">
                                        <AlertTriangle size={24} className="text-amber-400" />
                                    </div>
                                    <div className="space-y-1 max-w-md">
                                        <p className="text-sm font-black text-white">{msg.title}</p>
                                        <p className="text-xs font-bold text-slate-300 leading-relaxed">
                                            {msg.detail}
                                        </p>
                                    </div>
                                    {isAllowedPreviewUrl(activeAttachment.url) && (
                                        <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
                                            <a
                                                href={activeAttachment.url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                data-testid="mail-hwp-fallback-open"
                                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-black transition-colors"
                                            >
                                                <ExternalLink size={13} />
                                                <span>새 탭으로 열기 ({activeAttachment.name})</span>
                                            </a>
                                            {downloadHref && (
                                                <a
                                                    href={downloadHref}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    data-testid="mail-hwp-fallback-download"
                                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-600 text-xs font-black transition-colors"
                                                >
                                                    <Download size={13} />
                                                    <span>원본 내려받기</span>
                                                </a>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })()
                    )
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
                                    ? '브라우저에서 바로 볼 수 있는 문서(PDF·그림·한글)가 없습니다.'
                                    : '미리볼 수 있는 첨부 문서가 없습니다.'}
                            </p>
                            <p className="text-xs font-bold text-slate-400 leading-relaxed">
                                {externalOpenableList.length > 0
                                    ? '텍스트 등 기타 첨부는 아래 링크를 눌러 새 탭에서 원본을 확인하세요.'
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
