import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { User } from '../../types';

export interface OcroStickyNoteHostHandle {
    openStickyNote: () => Promise<void>;
    toggleCounselingPinLock: () => void;
    handleOcroInboundMessage: (data: any) => void;
    closeAndDestroyAll: (silent?: boolean) => void;
}

export interface OcroStickyNoteHostProps {
    currentUser: User | null;
    getOcroIframeWindow: () => Window | null;
    ensureOcroMounted: () => void;
    onFocusFullOrganizer: () => void;
    showToast: (message: string) => void;
    onUncopiedDraftChange?: (dirty: boolean) => void;
    onPinLockedChange?: (locked: boolean) => void;
}

export type PaperThemeId = 'yellow' | 'cream' | 'mint';
export type StickyTabId = 'general' | 'counseling';

export interface GeneralMemoNoteItem {
    id: string;
    title: string;
    content: string;
    pinned: boolean;
}

interface OrganizedStickyResult {
    reportTypeId: string;
    typeBadge: string;
    contentText: string;
    resultText: string;
    contentChars: number;
    resultChars: number;
    contentBytes: number;
    resultBytes: number;
    overLimit: boolean;
    reportStylePolish: boolean;
    compact4000B: boolean;
    compactDensity: 'concise' | 'detailed';
    hasUncopiedDraft: boolean;
}

const MIN_STICKY_WIDTH = 240;
const MIN_STICKY_HEIGHT = 260;
const DEFAULT_STICKY_WIDTH = 330;
const DEFAULT_STICKY_HEIGHT = 440;
const MAX_GENERAL_NOTES = 5;

const SENSITIVE_CLINICAL_OR_RRN_PATTERNS: readonly RegExp[] = [
    /\d{6}-[1-4]\d{6}/,
    /자살/,
    /자해/,
    /죽고\s*싶/,
    /환청/,
    /망상/,
    /번개탄/,
    /과량\s*복용|과다\s*복용/,
    /응급\s*입원|보호\s*입원|행정\s*입원/,
    /제\s*(?:43|44|50|64)\s*조/,
    /\bPHQ-?9\b/i,
    /\bGAD-?7\b/i,
    /\bAUDIT(?:-?[KC])?\b/i,
    /\bEPDS\b/i,
    /\bC-?SSRS\b/i,
    /(?:^|\n)\s*내담자\s*[:：]/,
    /임의\s*단약|금단\s*증상/,
];

export function hasClinicalSensitiveTermInGeneralMemo(text: string): boolean {
    const src = String(text || '');
    if (!src.trim()) return false;
    return SENSITIVE_CLINICAL_OR_RRN_PATTERNS.some((re) => re.test(src));
}

function formatNowTimestampToken(kind: 'time' | 'today'): string {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return kind === 'today' ? `[${yyyy}-${mm}-${dd}] ` : `[${mm}/${dd} ${hh}:${mi}] `;
}

function extractChecklistLines(content: string): Array<{ lineIndex: number; checked: boolean; label: string }> {
    const lines = String(content || '').split('\n');
    const items: Array<{ lineIndex: number; checked: boolean; label: string }> = [];
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^\s*([\u2610\u2611])\s*(.*)$/);
        if (m) {
            items.push({
                lineIndex: i,
                checked: m[1] === '\u2611',
                label: m[2] || '(빈 항목)',
            });
        }
    }
    return items;
}

function escapeStickyHtml(raw: unknown): string {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

async function copyTextInWindow(targetWin: Window | null, text: string): Promise<boolean> {
    const wins = [targetWin, typeof window !== 'undefined' ? window : null].filter(Boolean) as Window[];
    for (const w of wins) {
        try {
            if (w.navigator?.clipboard && typeof w.navigator.clipboard.writeText === 'function') {
                await w.navigator.clipboard.writeText(text);
                return true;
            }
        } catch {}
    }
    for (const w of wins) {
        try {
            const doc = w.document;
            if (!doc?.body) continue;
            const ta = doc.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', 'true');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            doc.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
            doc.body.removeChild(ta);
            if (ok) return true;
        } catch {}
    }
    return false;
}

const POSTIT_CSS = `
  :root {
    --postit-font-size: 13.5px;
    --paper-bg: #FFFBEB;
    --paper-header: #FDE68A;
    --paper-sub: #FEF3C7;
    --paper-border: rgba(180, 130, 20, 0.22);
    --paper-ink: #292524;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--paper-bg);
    color: var(--paper-ink);
    font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
    overflow: hidden;
  }
  #stickyAppMount {
    width: 100%;
    height: 100%;
  }
  .postit-shell {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    background: var(--paper-bg);
    color: var(--paper-ink);
    position: relative;
    overflow: hidden;
  }
  .postit-shell[data-theme="yellow"] {
    --paper-bg: #FFFBEB;
    --paper-header: #FDE68A;
    --paper-sub: #FEF3C7;
    --paper-border: rgba(180, 130, 20, 0.22);
  }
  .postit-shell[data-theme="cream"] {
    --paper-bg: #FAF8F2;
    --paper-header: #EAE4D3;
    --paper-sub: #F2EEE3;
    --paper-border: rgba(120, 113, 108, 0.22);
  }
  .postit-shell[data-theme="mint"] {
    --paper-bg: #F1FAF5;
    --paper-header: #CBEFDB;
    --paper-sub: #E2F5EB;
    --paper-border: rgba(16, 122, 87, 0.20);
  }
  .postit-header {
    height: 32px;
    min-height: 32px;
    max-height: 32px;
    background: var(--paper-header);
    border-bottom: 1px solid var(--paper-border);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 7px;
    gap: 4px;
    flex-shrink: 0;
    user-select: none;
  }
  .postit-tabs {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
  }
  .postit-tab {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.55);
    font-size: 12px;
    font-weight: 700;
    padding: 2px 5px;
    border-radius: 4px;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
  }
  .postit-tab:hover { color: #292524; }
  .postit-tab.is-active {
    color: #292524;
    font-weight: 800;
    background: rgba(255, 255, 255, 0.58);
  }
  .postit-tab-sep {
    color: rgba(41, 37, 36, 0.28);
    font-size: 11px;
  }
  .postit-icons {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    flex-shrink: 0;
  }
  .postit-icon-btn {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.68);
    width: 23px;
    height: 23px;
    border-radius: 4px;
    font-size: 12px;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    padding: 0;
  }
  .postit-icon-btn:hover,
  .postit-icon-btn.is-active {
    background: rgba(41, 37, 36, 0.09);
    color: #292524;
  }
  .note-index-bar {
    height: 24px;
    min-height: 24px;
    background: var(--paper-sub);
    border-bottom: 1px solid var(--paper-border);
    display: flex;
    align-items: center;
    padding: 0 6px;
    gap: 3px;
    overflow-x: auto;
    scrollbar-width: none;
    flex-shrink: 0;
  }
  .note-index-bar::-webkit-scrollbar { display: none; }
  .note-idx-tab {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.62);
    font-size: 11px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 4px;
    cursor: pointer;
    white-space: nowrap;
    font-family: inherit;
    max-width: 84px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .note-idx-tab:hover { color: #292524; }
  .note-idx-tab.is-active {
    background: var(--paper-bg);
    color: #292524;
    font-weight: 800;
    box-shadow: 0 1px 2px rgba(0,0,0,0.06);
  }
  .note-idx-action {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.52);
    font-size: 11px;
    font-weight: 800;
    padding: 1px 4px;
    border-radius: 3px;
    cursor: pointer;
    flex-shrink: 0;
  }
  .note-idx-action:hover {
    color: #292524;
    background: rgba(41, 37, 36, 0.08);
  }
  .note-idx-spacer { flex: 1; }
  .note-title-edit {
    width: 68px;
    height: 18px;
    border: 1px solid rgba(41, 37, 36, 0.35);
    border-radius: 3px;
    background: #FFFFFF;
    color: #292524;
    font-size: 11px;
    padding: 0 4px;
    outline: none;
  }
  .mini-search-bar {
    height: 26px;
    min-height: 26px;
    background: var(--paper-sub);
    border-bottom: 1px solid var(--paper-border);
    display: flex;
    align-items: center;
    padding: 0 7px;
    gap: 4px;
    flex-shrink: 0;
  }
  .mini-search-input {
    flex: 1;
    min-width: 0;
    height: 20px;
    border: 1px solid var(--paper-border);
    border-radius: 3px;
    background: rgba(255,255,255,0.75);
    color: #292524;
    font-size: 11px;
    padding: 0 5px;
    outline: none;
  }
  .mini-search-meta {
    font-size: 10.5px;
    color: rgba(41, 37, 36, 0.62);
    white-space: nowrap;
  }
  .pin-popover {
    background: var(--paper-sub);
    border-bottom: 1px solid var(--paper-border);
    padding: 7px 8px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex-shrink: 0;
    font-size: 11px;
  }
  .pin-popover-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    flex-wrap: wrap;
  }
  .pin-input {
    flex: 1;
    min-width: 58px;
    height: 24px;
    border: 1px solid rgba(41, 37, 36, 0.25);
    border-radius: 4px;
    background: rgba(255,255,255,0.85);
    color: #292524;
    padding: 0 6px;
    font-size: 11px;
    font-family: inherit;
    outline: none;
  }
  .pin-select {
    height: 24px;
    border: 1px solid rgba(41, 37, 36, 0.25);
    border-radius: 4px;
    background: rgba(255,255,255,0.85);
    color: #292524;
    font-size: 11px;
    padding: 0 4px;
    outline: none;
  }
  .pin-save-btn {
    height: 24px;
    border: none;
    border-radius: 4px;
    background: #292524;
    color: #FFFBEB;
    font-size: 11px;
    font-weight: 700;
    padding: 0 8px;
    cursor: pointer;
    flex-shrink: 0;
  }
  .swatch-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .swatch-btn {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 1.5px solid rgba(41, 37, 36, 0.28);
    cursor: pointer;
    padding: 0;
  }
  .swatch-btn.is-active {
    border: 2px solid #292524;
    transform: scale(1.08);
  }
  .font-step-btn {
    border: 1px solid rgba(41, 37, 36, 0.24);
    background: rgba(255,255,255,0.75);
    color: #292524;
    border-radius: 4px;
    height: 22px;
    min-width: 22px;
    font-size: 11px;
    font-weight: 800;
    cursor: pointer;
    padding: 0 4px;
  }
  .pin-msg {
    font-size: 10.5px;
    color: #B91C1C;
  }
  .postit-body {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    position: relative;
  }
  .postit-textarea {
    flex: 1;
    width: 100%;
    min-width: 0;
    min-height: 0;
    border: none;
    outline: none;
    resize: none;
    background: transparent;
    color: var(--paper-ink);
    padding: 10px 11px 16px;
    font-size: var(--postit-font-size);
    line-height: 1.58;
    font-family: inherit;
  }
  .postit-textarea::placeholder {
    color: rgba(41, 37, 36, 0.36);
  }
  .checklist-strip {
    max-height: 88px;
    overflow-y: auto;
    border-top: 1px dashed var(--paper-border);
    padding: 4px 9px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    background: rgba(255, 255, 255, 0.32);
    flex-shrink: 0;
  }
  .checklist-row {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    cursor: pointer;
    padding: 1px 0;
    user-select: none;
    min-width: 0;
  }
  .checklist-row.is-done .checklist-text {
    text-decoration: line-through;
    opacity: 0.55;
  }
  .checklist-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .checklist-footer {
    display: flex;
    justify-content: flex-end;
    padding: 1px 9px 3px;
    flex-shrink: 0;
  }
  .btn-clear-done {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.62);
    font-size: 10.5px;
    font-weight: 700;
    text-decoration: underline;
    cursor: pointer;
    padding: 1px 3px;
    font-family: inherit;
  }
  .btn-clear-done:hover { color: #292524; }
  .leak-subtle-link {
    border: none;
    border-top: 1px dashed var(--paper-border);
    background: var(--paper-sub);
    color: #9A3412;
    font-size: 11px;
    font-weight: 700;
    padding: 5px 9px;
    text-align: left;
    cursor: pointer;
    flex-shrink: 0;
    font-family: inherit;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .leak-subtle-link:hover { filter: brightness(0.97); }
  .btn-new-counseling {
    position: absolute;
    top: 5px;
    right: 8px;
    z-index: 2;
    border: none;
    background: rgba(255, 255, 255, 0.55);
    color: rgba(41, 37, 36, 0.62);
    font-size: 10.5px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
    cursor: pointer;
    font-family: inherit;
  }
  .btn-new-counseling:hover {
    color: #292524;
    background: rgba(255, 255, 255, 0.85);
  }
  .inline-clear-bar {
    border-top: 1px dashed var(--paper-border);
    background: var(--paper-sub);
    padding: 4px 8px;
    font-size: 11px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    flex-shrink: 0;
  }
  .inline-clear-btn {
    border: none;
    background: transparent;
    font-size: 11px;
    font-weight: 800;
    cursor: pointer;
    padding: 1px 4px;
    font-family: inherit;
    color: #292524;
    text-decoration: underline;
  }
  .postit-bottom-bar {
    height: 40px;
    min-height: 40px;
    max-height: 40px;
    padding: 4px 16px 4px 7px;
    background: var(--paper-sub);
    border-top: 1px solid var(--paper-border);
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    min-width: 0;
  }
  .btn-convert-full {
    width: 100%;
    height: 30px;
    border: none;
    border-radius: 5px;
    background: #292524;
    color: #FFFBEB;
    font-size: 12px;
    font-weight: 800;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .btn-convert-full:hover { background: #1C1917; }
  .btn-convert-full:disabled { opacity: 0.55; cursor: not-allowed; }
  .postit-reader {
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    padding: 9px 11px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .reader-sec-title {
    font-size: 11px;
    font-weight: 800;
    color: #78350F;
    margin-bottom: 2px;
  }
  .reader-pre {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: inherit;
    font-size: calc(var(--postit-font-size) - 0.5px);
    line-height: 1.54;
    color: var(--paper-ink);
  }
  .reader-divider {
    border: none;
    border-top: 1px dashed var(--paper-border);
    margin: 0;
  }
  .btn-back-raw {
    height: 30px;
    border: 1px solid rgba(41, 37, 36, 0.24);
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.72);
    color: #292524;
    font-size: 11.5px;
    font-weight: 700;
    padding: 0 7px;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .btn-back-raw:hover { background: rgba(255, 255, 255, 0.95); }
  .back-copy-group {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    flex: 1;
    justify-content: flex-end;
  }
  .btn-copy-clean {
    height: 30px;
    border: none;
    border-radius: 5px;
    background: #292524;
    color: #FFFBEB;
    font-size: 11.5px;
    font-weight: 800;
    padding: 0 8px;
    cursor: pointer;
    font-family: inherit;
    white-space: nowrap;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .btn-copy-clean:hover { background: #1C1917; }
  .btn-copy-clean.is-copied {
    background: #15803D;
    color: #FFFFFF;
  }
  .first-run-center {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 8px;
    padding: 16px;
  }
  .first-run-title {
    font-size: 12px;
    font-weight: 800;
    text-align: center;
    color: rgba(41, 37, 36, 0.78);
    margin-bottom: 2px;
  }
  .first-run-card {
    border: 1px solid var(--paper-border);
    background: rgba(255, 255, 255, 0.65);
    color: #292524;
    border-radius: 8px;
    padding: 11px 12px;
    font-size: 12.5px;
    font-weight: 800;
    cursor: pointer;
    text-align: left;
    font-family: inherit;
  }
  .first-run-card:hover {
    background: rgba(255, 255, 255, 0.92);
  }
  .first-run-sub {
    display: block;
    font-size: 10.5px;
    font-weight: 500;
    color: rgba(41, 37, 36, 0.62);
    margin-top: 2px;
  }
  .lock-center {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 14px;
    gap: 10px;
    text-align: center;
    position: relative;
  }
  .lock-dots {
    font-size: 20px;
    letter-spacing: 8px;
    color: #292524;
    font-weight: 800;
    user-select: none;
    cursor: text;
    padding: 6px 10px;
  }
  .lock-hidden-input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
    border: none;
    padding: 0;
    pointer-events: none;
  }
  .lock-err {
    font-size: 11px;
    color: #B91C1C;
  }
  .lock-pw-link {
    border: none;
    background: transparent;
    color: rgba(41, 37, 36, 0.68);
    font-size: 11.5px;
    text-decoration: underline;
    cursor: pointer;
    font-family: inherit;
  }
  .lock-pw-link:hover { color: #292524; }
  .lock-pw-inline {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    max-width: 220px;
  }
  .resize-grip {
    position: absolute;
    right: 2px;
    bottom: 1px;
    width: 14px;
    height: 14px;
    font-size: 11px;
    line-height: 14px;
    text-align: center;
    color: rgba(41, 37, 36, 0.36);
    cursor: nwse-resize;
    user-select: none;
    z-index: 20;
  }
  .postit-shell[data-narrow="true"] .postit-header { padding: 0 4px; }
  .postit-shell[data-narrow="true"] .postit-tab { font-size: 11px; padding: 2px 3px; }
  .postit-shell[data-narrow="true"] .postit-icon-btn { width: 20px; height: 20px; font-size: 11px; }
  .postit-shell[data-narrow="true"] .postit-bottom-bar { padding: 4px 14px 4px 4px; gap: 3px; }
  .postit-shell[data-narrow="true"] .btn-back-raw { font-size: 10.5px; padding: 0 5px; }
  .postit-shell[data-narrow="true"] .btn-copy-clean { font-size: 10.5px; padding: 0 5px; flex: 1; }
  .postit-shell[data-narrow="true"] .btn-convert-full { font-size: 11px; }
  @media (max-width: 290px) {
    .postit-header { padding: 0 4px; }
    .postit-tab { font-size: 11px; padding: 2px 3px; }
    .postit-icon-btn { width: 20px; height: 20px; font-size: 11px; }
    .postit-bottom-bar { padding: 4px 14px 4px 4px; gap: 3px; }
    .btn-back-raw { font-size: 10.5px; padding: 0 5px; }
    .btn-copy-clean { font-size: 10.5px; padding: 0 5px; flex: 1; }
    .btn-convert-full { font-size: 11px; }
  }
`;

const OcroStickyNoteHost = forwardRef<OcroStickyNoteHostHandle, OcroStickyNoteHostProps>(
    (
        {
            currentUser,
            getOcroIframeWindow,
            ensureOcroMounted,
            onFocusFullOrganizer,
            showToast,
            onUncopiedDraftChange,
            onPinLockedChange,
        },
        ref,
    ) => {
        const stickyWinRef = useRef<Window | null>(null);
        const inAppFrameRef = useRef<HTMLIFrameElement | null>(null);
        const prefsLoadedRef = useRef(false);
        const prefsLoadPromiseRef = useRef<Promise<void> | null>(null);
        const localMutationSeqRef = useRef(0);
        const closingForLogoutRef = useRef(false);

        const onFocusFullOrganizerRef = useRef(onFocusFullOrganizer);
        onFocusFullOrganizerRef.current = onFocusFullOrganizer;
        const showToastRef = useRef(showToast);
        showToastRef.current = showToast;
        const onUncopiedDraftChangeRef = useRef(onUncopiedDraftChange);
        onUncopiedDraftChangeRef.current = onUncopiedDraftChange;
        const onPinLockedChangeRef = useRef(onPinLockedChange);
        onPinLockedChangeRef.current = onPinLockedChange;

        // 창 크기 & 테마 & 시작 탭 설정 (계정 저장)
        const stickyWidthRef = useRef<number>(DEFAULT_STICKY_WIDTH);
        const stickyHeightRef = useRef<number>(DEFAULT_STICKY_HEIGHT);
        const paperThemeRef = useRef<PaperThemeId>('yellow');
        const fontSizeRef = useRef<number>(13.5);
        const stickyDefaultTabRef = useRef<StickyTabId | null>(null);

        const activeTabRef = useRef<StickyTabId>('general');
        const subViewRef = useRef<'edit' | 'result'>('edit');

        // [일반] 다중 메모 상태 (최대 5장 · 본인 계정 격리 저장)
        const generalNotesRef = useRef<GeneralMemoNoteItem[]>([
            { id: 'note-1', title: '1', content: '', pinned: false },
        ]);
        const activeNoteIdRef = useRef<string>('note-1');
        const editingNoteIdRef = useRef<string | null>(null);
        const searchOpenRef = useRef<boolean>(false);
        const searchQueryRef = useRef<string>('');
        const searchMatchCountRef = useRef<number>(0);

        const generalSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
        const resizeSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

        // [상담(보안)] 상태 (100% Zero-Storage 클로저 휘발성 · 서버 전송 0 Byte)
        const counselingRawRef = useRef('');
        const counselingSelStartRef = useRef<number | null>(null);
        const counselingSelEndRef = useRef<number | null>(null);
        const counselingScrollTopRef = useRef<number>(0);
        const showInlineClearConfirmRef = useRef(false);
        const organizedResRef = useRef<OrganizedStickyResult | null>(null);
        const isOrganizingRef = useRef(false);
        const autoCompactingPassRef = useRef(false);
        const hasUncopiedDraftRef = useRef(false);
        const copiedButtonFlashRef = useRef<'content' | 'result' | null>(null);
        const copiedFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

        // [4자리 PIN] 상태 (해시만 계정 연동)
        const hasPinRef = useRef(false);
        const isPinLockedRef = useRef(false);
        const autoLockMinutesRef = useRef<number>(5);
        const pinPopoverOpenRef = useRef(false);
        const lockAfterPinSaveRef = useRef(false);
        const pinPopoverMsgRef = useRef('');
        const pinBufferRef = useRef('');
        const pinErrorRef = useRef('');
        const pinCooldownSecRef = useRef(0);
        const pinCooldownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
        const inactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
        const showPwRecoveryRef = useRef(false);
        const pendingOrganizeWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

        // 팝업 차단 시 인앱 플로팅 포스트잇 폴백 상태
        const [inAppFloatingOpen, setInAppFloatingOpen] = useState(false);
        const [floatingBox, setFloatingBox] = useState({
            left: 24,
            top: 72,
            width: DEFAULT_STICKY_WIDTH,
            height: DEFAULT_STICKY_HEIGHT,
        });

        // 본체 정리기에서 [비밀번호로 해제] 요청 시 부모 모달
        const [parentRecoveryOpen, setParentRecoveryOpen] = useState(false);
        const [recoveryPassword, setRecoveryPassword] = useState('');
        const [recoveryNewPin, setRecoveryNewPin] = useState('');
        const [recoveryError, setRecoveryError] = useState('');
        const [isRecovering, setIsRecovering] = useState(false);

        const getActiveGeneralNote = (): GeneralMemoNoteItem => {
            const notes = generalNotesRef.current;
            return notes.find((n) => n.id === activeNoteIdRef.current) || notes[0];
        };

        const postToOcro = useCallback(
            (msg: any): boolean => {
                const win = getOcroIframeWindow();
                if (!win || typeof win.postMessage !== 'function') return false;
                try {
                    window.setTimeout(() => {
                        try {
                            const targetWin = getOcroIframeWindow();
                            targetWin?.postMessage(msg, '*');
                        } catch {}
                    }, 0);
                    return true;
                } catch {
                    return false;
                }
            },
            [getOcroIframeWindow],
        );

        const persistGeneralMemoPayload = useCallback(async (partial?: Record<string, any>) => {
            localMutationSeqRef.current += 1;
            if (generalSaveTimerRef.current && !partial) {
                clearTimeout(generalSaveTimerRef.current);
                generalSaveTimerRef.current = null;
            }
            const body =
                partial || {
                    notes: generalNotesRef.current,
                    activeNoteId: activeNoteIdRef.current,
                    paperTheme: paperThemeRef.current,
                    fontSize: fontSizeRef.current,
                    stickyWidth: stickyWidthRef.current,
                    stickyHeight: stickyHeightRef.current,
                    stickyDefaultTab: stickyDefaultTabRef.current,
                };
            try {
                await fetch('/api/auth/general-memo', {
                    method: 'PUT',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                });
            } catch {}
        }, []);

        const scheduleGeneralMemoSave = useCallback(() => {
            localMutationSeqRef.current += 1;
            if (generalSaveTimerRef.current) {
                clearTimeout(generalSaveTimerRef.current);
            }
            generalSaveTimerRef.current = setTimeout(() => {
                generalSaveTimerRef.current = null;
                void persistGeneralMemoPayload();
            }, 280);
        }, [persistGeneralMemoPayload]);

        const scheduleWindowSizeSave = useCallback(
            (nextW: number, nextH: number) => {
                const clampedW = Math.min(1200, Math.max(MIN_STICKY_WIDTH, Math.round(nextW)));
                const clampedH = Math.min(1100, Math.max(MIN_STICKY_HEIGHT, Math.round(nextH)));
                stickyWidthRef.current = clampedW;
                stickyHeightRef.current = clampedH;
                if (resizeSaveTimerRef.current) {
                    clearTimeout(resizeSaveTimerRef.current);
                }
                resizeSaveTimerRef.current = setTimeout(() => {
                    resizeSaveTimerRef.current = null;
                    void persistGeneralMemoPayload({
                        stickyWidth: stickyWidthRef.current,
                        stickyHeight: stickyHeightRef.current,
                    });
                }, 320);
            },
            [persistGeneralMemoPayload],
        );

        const focusActiveTextareaEnd = useCallback((preserveCounselingCursor = false) => {
            const w = stickyWinRef.current;
            if (!w || w.closed) return;
            const doc = w.document;
            if (stickyDefaultTabRef.current === null || pinPopoverOpenRef.current) return;
            if (activeTabRef.current === 'general' && !searchOpenRef.current && !editingNoteIdRef.current) {
                const ta = doc.getElementById('stickyGeneralTextarea') as HTMLTextAreaElement | null;
                if (ta) {
                    ta.focus();
                    const end = ta.value.length;
                    ta.setSelectionRange(end, end);
                }
            } else if (
                activeTabRef.current === 'counseling' &&
                !isPinLockedRef.current &&
                subViewRef.current === 'edit'
            ) {
                const ta = doc.getElementById('stickyCounselingInput') as HTMLTextAreaElement | null;
                if (ta) {
                    if (
                        preserveCounselingCursor &&
                        counselingSelStartRef.current !== null &&
                        counselingSelEndRef.current !== null
                    ) {
                        const s = Math.min(ta.value.length, counselingSelStartRef.current);
                        const e = Math.min(ta.value.length, counselingSelEndRef.current);
                        const savedScroll = counselingScrollTopRef.current;
                        ta.setSelectionRange(s, e);
                        ta.focus({ preventScroll: true });
                        ta.scrollTop = savedScroll;
                        w.setTimeout(() => {
                            ta.scrollTop = savedScroll;
                        }, 0);
                    } else {
                        const end = ta.value.length;
                        ta.setSelectionRange(end, end);
                        ta.focus({ preventScroll: true });
                    }
                }
            }
        }, []);

        const engageSynchronizedPinLock = useCallback(() => {
            isPinLockedRef.current = true;
            pinPopoverOpenRef.current = false;
            showInlineClearConfirmRef.current = false;
            pinBufferRef.current = '';
            pinErrorRef.current = '';
            showPwRecoveryRef.current = false;
            onPinLockedChange?.(true);
            postToOcro({
                type: 'OCRO_PIN_LOCK_CMD',
                payload: { action: 'lock', autoLockMinutes: autoLockMinutesRef.current },
            });
            renderStickyDom();
        }, [onPinLockedChange, postToOcro]);

        const resetInactivityAutoLock = useCallback(() => {
            if (inactivityTimerRef.current) {
                clearTimeout(inactivityTimerRef.current);
                inactivityTimerRef.current = null;
            }
            if (!hasPinRef.current || isPinLockedRef.current || autoLockMinutesRef.current <= 0) return;
            if (!counselingRawRef.current.trim() && !organizedResRef.current) return;
            inactivityTimerRef.current = setTimeout(() => {
                inactivityTimerRef.current = null;
                if (hasPinRef.current && !isPinLockedRef.current) {
                    engageSynchronizedPinLock();
                }
            }, autoLockMinutesRef.current * 60 * 1000);
        }, [engageSynchronizedPinLock]);

        const startStickyCooldownCountdown = useCallback((seconds: number) => {
            if (pinCooldownTimerRef.current) {
                clearInterval(pinCooldownTimerRef.current);
                pinCooldownTimerRef.current = null;
            }
            pinCooldownSecRef.current = Math.max(1, seconds);
            pinErrorRef.current = `5회 오류 (${pinCooldownSecRef.current}초 대기)`;
            renderStickyDom();
            pinCooldownTimerRef.current = setInterval(() => {
                pinCooldownSecRef.current = Math.max(0, pinCooldownSecRef.current - 1);
                if (pinCooldownSecRef.current <= 0) {
                    if (pinCooldownTimerRef.current) {
                        clearInterval(pinCooldownTimerRef.current);
                        pinCooldownTimerRef.current = null;
                    }
                    pinErrorRef.current = '';
                } else {
                    pinErrorRef.current = `5회 오류 (${pinCooldownSecRef.current}초 대기)`;
                }
                renderStickyDom();
            }, 1000);
        }, []);

        const handlePinUnlockDigit = useCallback(
            async (token: string) => {
                if (!isPinLockedRef.current || pinCooldownSecRef.current > 0) return;
                if (token === 'clear') {
                    pinBufferRef.current = '';
                    pinErrorRef.current = '';
                    renderStickyDom();
                    return;
                }
                if (token === 'back') {
                    pinBufferRef.current = pinBufferRef.current.slice(0, -1);
                    pinErrorRef.current = '';
                    renderStickyDom();
                    return;
                }
                if (!/^\d$/.test(token) || pinBufferRef.current.length >= 4) return;
                pinBufferRef.current += token;
                pinErrorRef.current = '';
                renderStickyDom();

                if (pinBufferRef.current.length < 4) return;
                const code = pinBufferRef.current;
                pinBufferRef.current = '';

                try {
                    const res = await fetch('/api/auth/ocro-pin/verify', {
                        method: 'POST',
                        credentials: 'include',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ pin: code }),
                    });
                    const data = await res.json();
                    if (res.status === 429) {
                        startStickyCooldownCountdown(Number(data?.retryAfterSec || 30));
                        return;
                    }
                    if (!res.ok || !data.verified) {
                        pinErrorRef.current = `PIN 불일치 (${data?.failCount || 1}/5)`;
                        renderStickyDom();
                        return;
                    }
                    isPinLockedRef.current = false;
                    showPwRecoveryRef.current = false;
                    pinErrorRef.current = '';
                    onPinLockedChange?.(false);
                    postToOcro({
                        type: 'OCRO_PIN_LOCK_CMD',
                        payload: { action: 'forceUnlockAndReset', newPin: code },
                    });
                    if (counselingRawRef.current) {
                        postToOcro({
                            type: 'OCRO_STICKY_INPUT_SYNC',
                            payload: { rawText: counselingRawRef.current, immediateLiveNav: false },
                        });
                    }
                    resetInactivityAutoLock();
                    renderStickyDom();
                    focusActiveTextareaEnd(true);
                } catch {
                    pinErrorRef.current = '통신 오류';
                    renderStickyDom();
                }
            },
            [
                focusActiveTextareaEnd,
                onPinLockedChange,
                postToOcro,
                resetInactivityAutoLock,
                startStickyCooldownCountdown,
            ],
        );

        const handleSavePinPopover = useCallback(
            async (
                newPinRaw: string,
                currentPinRaw: string,
                nextAutoLock: number,
                nextDefaultTab: StickyTabId,
            ) => {
                stickyDefaultTabRef.current = nextDefaultTab;
                void persistGeneralMemoPayload({
                    stickyDefaultTab: nextDefaultTab,
                    paperTheme: paperThemeRef.current,
                    fontSize: fontSizeRef.current,
                });

                const cleanPin = newPinRaw.trim();
                const cleanCurrentPin = currentPinRaw.trim();
                const normalizedAutoLock = [0, 3, 5, 10].includes(nextAutoLock) ? nextAutoLock : 5;
                if (hasPinRef.current && !cleanPin && normalizedAutoLock === autoLockMinutesRef.current && !cleanCurrentPin) {
                    pinPopoverOpenRef.current = false;
                    pinPopoverMsgRef.current = '';
                    renderStickyDom();
                    focusActiveTextareaEnd(true);
                    return;
                }
                const bodyPayload: Record<string, any> = {
                    autoLockMinutes: normalizedAutoLock,
                };
                if (hasPinRef.current) {
                    if (!/^\d{4}$/.test(cleanCurrentPin)) {
                        pinPopoverMsgRef.current = '현재 4자리 PIN을 입력해 주세요.';
                        renderStickyDom();
                        return;
                    }
                    bodyPayload.currentPin = cleanCurrentPin;
                }
                if (cleanPin || (!hasPinRef.current && lockAfterPinSaveRef.current)) {
                    if (!/^\d{4}$/.test(cleanPin)) {
                        pinPopoverMsgRef.current = '4자리 숫자를 입력해 주세요.';
                        renderStickyDom();
                        return;
                    }
                    bodyPayload.pin = cleanPin;
                }
                try {
                    const res = await fetch('/api/auth/ocro-pin/set', {
                        method: 'POST',
                        credentials: 'include',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(bodyPayload),
                    });
                    const data = await res.json();
                    if (!res.ok || !data.success) {
                        pinPopoverMsgRef.current = data?.error?.message || 'PIN 설정 실패';
                        renderStickyDom();
                        return;
                    }
                    hasPinRef.current = Boolean(data.hasPin);
                    autoLockMinutesRef.current = bodyPayload.autoLockMinutes;
                    pinPopoverOpenRef.current = false;
                    pinPopoverMsgRef.current = '';
                    if (bodyPayload.pin) {
                        postToOcro({
                            type: 'OCRO_PIN_LOCK_CMD',
                            payload: {
                                action: 'setPin',
                                pin: bodyPayload.pin,
                                lockNow: false,
                                autoLockMinutes: autoLockMinutesRef.current,
                            },
                        });
                    }
                    if (lockAfterPinSaveRef.current && hasPinRef.current) {
                        lockAfterPinSaveRef.current = false;
                        engageSynchronizedPinLock();
                        return;
                    }
                    lockAfterPinSaveRef.current = false;
                    resetInactivityAutoLock();
                    renderStickyDom();
                    focusActiveTextareaEnd(true);
                } catch {
                    pinPopoverMsgRef.current = '통신 오류';
                    renderStickyDom();
                }
            },
            [
                engageSynchronizedPinLock,
                focusActiveTextareaEnd,
                persistGeneralMemoPayload,
                postToOcro,
                resetInactivityAutoLock,
            ],
        );

        const executePasswordPinReset = useCallback(
            async (password: string, newPinOptional: string): Promise<{ ok: boolean; errorMsg?: string }> => {
                try {
                    const payload: Record<string, string> = { password };
                    if (newPinOptional.trim()) {
                        payload.newPin = newPinOptional.trim();
                    }
                    const res = await fetch('/api/auth/ocro-pin/reset-with-password', {
                        method: 'POST',
                        credentials: 'include',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    });
                    const data = await res.json();
                    if (!res.ok || !data.success) {
                        return { ok: false, errorMsg: data?.error?.message || '비밀번호 확인 실패' };
                    }
                    if (pinCooldownTimerRef.current) {
                        clearInterval(pinCooldownTimerRef.current);
                        pinCooldownTimerRef.current = null;
                    }
                    pinCooldownSecRef.current = 0;
                    hasPinRef.current = Boolean(data.hasPin);
                    isPinLockedRef.current = false;
                    showPwRecoveryRef.current = false;
                    pinErrorRef.current = '';
                    onPinLockedChange?.(false);
                    postToOcro({
                        type: 'OCRO_PIN_LOCK_CMD',
                        payload: {
                            action: 'forceUnlockAndReset',
                            ...(newPinOptional.trim() ? { newPin: newPinOptional.trim() } : { clearPin: true }),
                        },
                    });
                    if (counselingRawRef.current) {
                        postToOcro({
                            type: 'OCRO_STICKY_INPUT_SYNC',
                            payload: { rawText: counselingRawRef.current, immediateLiveNav: false },
                        });
                    }
                    renderStickyDom();
                    focusActiveTextareaEnd(true);
                    return { ok: true };
                } catch {
                    return { ok: false, errorMsg: '서버 통신 오류' };
                }
            },
            [focusActiveTextareaEnd, onPinLockedChange, postToOcro],
        );

        const dispatchStickyOrganizeRequest = useCallback(
            (opts: { reformatOnly?: boolean; compact4000B?: boolean } = {}) => {
                ensureOcroMounted();
                const raw = counselingRawRef.current.trim();
                if (!opts.reformatOnly && !raw) return;

                if (!opts.reformatOnly) {
                    const w = stickyWinRef.current;
                    const cTa = w && !w.closed
                        ? (w.document.getElementById('stickyCounselingInput') as HTMLTextAreaElement | null)
                        : null;
                    if (cTa) {
                        counselingSelStartRef.current = cTa.selectionStart;
                        counselingSelEndRef.current = cTa.selectionEnd;
                        counselingScrollTopRef.current = cTa.scrollTop;
                    }
                    autoCompactingPassRef.current = false;
                }
                const reqId = `sticky_req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
                isOrganizingRef.current = true;
                showInlineClearConfirmRef.current = false;
                renderStickyDom();

                const trySend = (attempt = 0) => {
                    const sent = postToOcro({
                        type: 'OCRO_STICKY_ORGANIZE_REQ',
                        requestId: reqId,
                        payload: {
                            rawText: counselingRawRef.current,
                            reformatOnly: Boolean(opts.reformatOnly),
                            compact4000B: typeof opts.compact4000B === 'boolean' ? opts.compact4000B : false,
                            compactDensity: 'detailed',
                        },
                    });
                    if (!sent && attempt < 25) {
                        pendingOrganizeWaitTimerRef.current = setTimeout(() => trySend(attempt + 1), 120);
                    } else if (!sent) {
                        isOrganizingRef.current = false;
                        autoCompactingPassRef.current = false;
                        renderStickyDom();
                    }
                };
                trySend(0);
            },
            [ensureOcroMounted, postToOcro],
        );

        const applyFontSizeToStickyDoc = useCallback((nextSize: number, saveToAccount: boolean) => {
            const clamped = Math.min(22, Math.max(11, Math.round(nextSize * 2) / 2));
            fontSizeRef.current = clamped;
            const w = stickyWinRef.current;
            if (w && !w.closed) {
                w.document.documentElement.style.setProperty('--postit-font-size', `${clamped}px`);
                const lbl = w.document.getElementById('stickyFontSizeLabel');
                if (lbl) lbl.textContent = `${clamped}px`;
            }
            if (saveToAccount) {
                scheduleGeneralMemoSave();
            }
        }, [scheduleGeneralMemoSave]);

        const triggerCleanCopy = useCallback(
            async (kind: 'content' | 'result') => {
                const w = stickyWinRef.current;
                const txt =
                    kind === 'content'
                        ? organizedResRef.current?.contentText || ''
                        : organizedResRef.current?.resultText || '';
                if (!txt.trim()) return;
                const ok = await copyTextInWindow(w, txt);
                if (!ok) return;
                hasUncopiedDraftRef.current = false;
                onUncopiedDraftChange?.(false);
                postToOcro({ type: 'OCRO_STICKY_COPY_MARK' });
                if (copiedFlashTimerRef.current) {
                    clearTimeout(copiedFlashTimerRef.current);
                }
                copiedButtonFlashRef.current = kind;
                renderStickyDom();
                copiedFlashTimerRef.current = setTimeout(() => {
                    copiedFlashTimerRef.current = null;
                    copiedButtonFlashRef.current = null;
                    renderStickyDom();
                }, 1200);
            },
            [onUncopiedDraftChange, postToOcro],
        );

        const renderGeneralAuxDomOnly = useCallback(() => {
            const w = stickyWinRef.current;
            if (!w || w.closed) return;
            const doc = w.document;
            const activeNote = getActiveGeneralNote();
            const content = activeNote?.content || '';

            const leakBtn = doc.getElementById('btnMoveGeneralToCounseling');
            if (leakBtn) {
                leakBtn.style.display = hasClinicalSensitiveTermInGeneralMemo(content) ? 'block' : 'none';
            }

            const checkContainer = doc.getElementById('stickyChecklistContainer');
            if (checkContainer) {
                const items = extractChecklistLines(content);
                const hasDone = items.some((it) => it.checked);
                if (items.length === 0) {
                    checkContainer.innerHTML = '';
                } else {
                    const rowsHtml = items
                        .map(
                            (it) =>
                                `<div class="checklist-row${it.checked ? ' is-done' : ''}" data-checklist-line="${it.lineIndex}">` +
                                `<span>${it.checked ? '\u2611' : '\u2610'}</span>` +
                                `<span class="checklist-text">${escapeStickyHtml(it.label)}</span>` +
                                `</div>`,
                        )
                        .join('');
                    const footerHtml = hasDone
                        ? `<div class="checklist-footer"><button type="button" id="btnClearCompletedTodos" class="btn-clear-done">완료 정리</button></div>`
                        : '';
                    checkContainer.innerHTML = `<div class="checklist-strip" id="stickyChecklistStrip">${rowsHtml}</div>${footerHtml}`;

                    checkContainer.querySelectorAll('[data-checklist-line]').forEach((row) => {
                        row.addEventListener('click', () => {
                            const idx = Number(row.getAttribute('data-checklist-line'));
                            const note = getActiveGeneralNote();
                            if (!note || !Number.isInteger(idx)) return;
                            const lines = note.content.split('\n');
                            if (idx >= 0 && idx < lines.length) {
                                if (/^\s*\u2610/.test(lines[idx])) {
                                    lines[idx] = lines[idx].replace(/^(\s*)\u2610/, '$1\u2611');
                                } else if (/^\s*\u2611/.test(lines[idx])) {
                                    lines[idx] = lines[idx].replace(/^(\s*)\u2611/, '$1\u2610');
                                }
                                note.content = lines.join('\n');
                                const ta = doc.getElementById('stickyGeneralTextarea') as HTMLTextAreaElement | null;
                                if (ta) ta.value = note.content;
                                renderGeneralAuxDomOnly();
                                scheduleGeneralMemoSave();
                            }
                        });
                    });

                    doc.getElementById('btnClearCompletedTodos')?.addEventListener('click', () => {
                        const note = getActiveGeneralNote();
                        if (!note) return;
                        note.content = note.content
                            .split('\n')
                            .filter((line) => !/^\s*\u2611/.test(line))
                            .join('\n');
                        const ta = doc.getElementById('stickyGeneralTextarea') as HTMLTextAreaElement | null;
                        if (ta) ta.value = note.content;
                        renderGeneralAuxDomOnly();
                        void persistGeneralMemoPayload();
                    });
                }
            }
        }, [persistGeneralMemoPayload, scheduleGeneralMemoSave]);

        const renderStickyDom = useCallback(() => {
            const w = stickyWinRef.current;
            if (!w || w.closed) return;
            const doc = w.document;
            const mount = doc.getElementById('stickyAppMount');
            if (!mount) return;

            doc.documentElement.style.setProperty('--postit-font-size', `${fontSizeRef.current}px`);

            const activeTab = activeTabRef.current;
            const theme = paperThemeRef.current;

            const popoverHtml = pinPopoverOpenRef.current
                ? `<div class="pin-popover" id="stickyPinPopover">
                     <div class="pin-popover-row">
                       <span>시작 탭</span>
                       <select id="stickyDefaultTabSelect" class="pin-select">
                         <option value="general"${(stickyDefaultTabRef.current || 'general') === 'general' ? ' selected' : ''}>일반 메모</option>
                         <option value="counseling"${stickyDefaultTabRef.current === 'counseling' ? ' selected' : ''}>상담 메모</option>
                       </select>
                       <span>색상</span>
                       <div class="swatch-group">
                         <button type="button" id="btnThemeYellow" class="swatch-btn${theme === 'yellow' ? ' is-active' : ''}" data-theme-pick="yellow" style="background:#FFFBEB;" title="연노랑"></button>
                         <button type="button" id="btnThemeCream" class="swatch-btn${theme === 'cream' ? ' is-active' : ''}" data-theme-pick="cream" style="background:#FAF8F2;" title="크림"></button>
                         <button type="button" id="btnThemeMint" class="swatch-btn${theme === 'mint' ? ' is-active' : ''}" data-theme-pick="mint" style="background:#DCFCE7;" title="연민트"></button>
                       </div>
                       <div class="swatch-group">
                         <button type="button" id="btnFontDec" class="font-step-btn" title="글자 축소">-</button>
                         <span id="stickyFontSizeLabel">${fontSizeRef.current}px</span>
                         <button type="button" id="btnFontInc" class="font-step-btn" title="글자 확대">+</button>
                       </div>
                     </div>
                     <div class="pin-popover-row">
                       ${
                           hasPinRef.current
                               ? `<input type="password" id="stickyCurrentPinInput" class="pin-input" maxlength="4" inputmode="numeric" placeholder="현재 PIN" />`
                               : ''
                       }
                       <input type="password" id="stickyPinSetupInput" class="pin-input" maxlength="4" inputmode="numeric" placeholder="${
                           hasPinRef.current ? '새 4자리 PIN' : '4자리 숫자 PIN'
                       }" />
                       <select id="stickyAutoLockSelect" class="pin-select" title="자동 잠금">
                         <option value="0"${autoLockMinutesRef.current === 0 ? ' selected' : ''}>수동</option>
                         <option value="3"${autoLockMinutesRef.current === 3 ? ' selected' : ''}>3분</option>
                         <option value="5"${autoLockMinutesRef.current === 5 ? ' selected' : ''}>5분</option>
                         <option value="10"${autoLockMinutesRef.current === 10 ? ' selected' : ''}>10분</option>
                       </select>
                       <button type="button" id="btnStickySavePin" class="pin-save-btn">저장</button>
                     </div>
                     ${
                         pinPopoverMsgRef.current
                             ? `<div class="pin-msg" id="stickyPinPopoverMsg">${escapeStickyHtml(pinPopoverMsgRef.current)}</div>`
                             : ''
                     }
                   </div>`
                : '';

            let bodyHtml = '';
            if (stickyDefaultTabRef.current === null) {
                bodyHtml = `
                  <div class="postit-body" id="stickyFirstRunChooser">
                    <div class="first-run-center">
                      <div class="first-run-title">스티커 메모 기본 시작 탭 선택 (최초 1회)</div>
                      <button type="button" id="btnChooseDefaultGeneral" class="first-run-card">
                        일반 메모로 시작
                        <span class="first-run-sub">할 일 · 내선번호 · 행정 메모 (내 계정에 자동 저장)</span>
                      </button>
                      <button type="button" id="btnChooseDefaultCounseling" class="first-run-card">
                        상담 메모로 시작
                        <span class="first-run-sub">비정형 속기 → 원클릭 MHIS 변환 (무저장 보안)</span>
                      </button>
                    </div>
                  </div>
                `;
            } else if (activeTab === 'general') {
                const notes = generalNotesRef.current;
                const sortedNotes = [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned));
                const activeNote = getActiveGeneralNote();
                const idxTabsHtml = sortedNotes
                    .map((n) => {
                        if (editingNoteIdRef.current === n.id) {
                            return `<input type="text" id="stickyNoteTitleEditInput" class="note-title-edit" maxlength="16" value="${escapeStickyHtml(n.title)}" />`;
                        }
                        const isAct = n.id === activeNote.id;
                        const label = `${n.pinned ? '· ' : ''}${escapeStickyHtml(n.title)}`;
                        return `<button type="button" class="note-idx-tab${isAct ? ' is-active' : ''}" data-note-id="${escapeStickyHtml(n.id)}" title="클릭: 전환 / 더블클릭: 제목 편집">${label}</button>`;
                    })
                    .join('');
                const addBtnHtml =
                    notes.length < MAX_GENERAL_NOTES
                        ? `<button type="button" id="btnAddGeneralNote" class="note-idx-action" title="새 메모 추가 (최대 5장)">+</button>`
                        : '';
                const pinDeleteHtml = `<span class="note-idx-spacer"></span>
                  <button type="button" id="btnTogglePinActiveNote" class="note-idx-action" title="${activeNote.pinned ? '고정 해제' : '상단 고정'}">${activeNote.pinned ? '고정됨' : '고정'}</button>
                  ${
                      notes.length > 1 && !activeNote.pinned
                          ? `<button type="button" id="btnDeleteActiveNote" class="note-idx-action" title="현재 메모 삭제">×</button>`
                          : ''
                  }`;
                const searchBarHtml = searchOpenRef.current
                    ? `<div class="mini-search-bar" id="stickySearchBar">
                         <input type="text" id="stickySearchInput" class="mini-search-input" placeholder="메모 내 검색 (Enter 다음 · Esc 닫기)" value="${escapeStickyHtml(searchQueryRef.current)}" />
                         <span class="mini-search-meta" id="stickySearchCount">${searchQueryRef.current ? `${searchMatchCountRef.current}건` : ''}</span>
                         <button type="button" id="btnCloseStickySearch" class="note-idx-action">×</button>
                       </div>`
                    : '';
                const showLeak = hasClinicalSensitiveTermInGeneralMemo(activeNote.content);
                bodyHtml = `
                  <div class="note-index-bar" id="stickyNoteIndexBar">
                    ${idxTabsHtml}
                    ${addBtnHtml}
                    ${pinDeleteHtml}
                  </div>
                  ${searchBarHtml}
                  <div class="postit-body" id="stickyGeneralPane">
                    <textarea id="stickyGeneralTextarea" class="postit-textarea" placeholder="자유 메모 ([] 체크박스 · /시간 타임스탬프 · Ctrl+F 검색)">${escapeStickyHtml(activeNote.content)}</textarea>
                    <div id="stickyChecklistContainer"></div>
                    <button type="button" id="btnMoveGeneralToCounseling" class="leak-subtle-link" style="display:${showLeak ? 'block' : 'none'};">민감 상담 내용 감지: 보안 상담 메모로 옮기고 지우기</button>
                  </div>
                `;
            } else if (isPinLockedRef.current) {
                const dotsText = [0, 1, 2, 3]
                    .map((i) => (i < pinBufferRef.current.length ? '●' : '○'))
                    .join(' ');
                const pwHtml = showPwRecoveryRef.current
                    ? `<div class="lock-pw-inline" id="stickyPwResetBox">
                         <input type="password" id="stickyRecoveryPassword" class="pin-input" placeholder="로그인 비밀번호" />
                         <button type="button" id="btnStickySubmitPwReset" class="pin-save-btn">해제</button>
                       </div>`
                    : `<button type="button" id="btnStickyForgotPin" class="lock-pw-link">비밀번호로 해제</button>`;
                bodyHtml = `
                  <div class="postit-body" id="stickyCounselingPane" data-counseling-locked="true">
                    <div class="lock-center" id="stickyPinLockCenter">
                      <input type="password" id="stickyPinHiddenInput" class="lock-hidden-input" inputmode="numeric" maxlength="4" autocomplete="off" ${
                          pinCooldownSecRef.current > 0 ? 'disabled' : ''
                      } />
                      <div class="lock-dots" id="stickyPinDots" title="4자리 숫자 PIN 입력">${dotsText}</div>
                      ${
                          pinErrorRef.current
                              ? `<div class="lock-err" id="stickyPinError">${escapeStickyHtml(pinErrorRef.current)}</div>`
                              : ''
                      }
                      ${pwHtml}
                    </div>
                  </div>
                `;
            } else if (subViewRef.current === 'edit') {
                const inlineClearHtml = showInlineClearConfirmRef.current
                    ? `<div class="inline-clear-bar" id="stickyInlineClearConfirm">
                         <span>복사 전입니다. 비울까요?</span>
                         <span>
                           <button type="button" id="btnStickyConfirmClear" class="inline-clear-btn">비우기</button>
                           <button type="button" id="btnStickyCancelClear" class="inline-clear-btn">취소</button>
                         </span>
                       </div>`
                    : '';
                bodyHtml = `
                  <div class="postit-body" id="stickyCounselingPane" data-counseling-locked="false" data-side="front">
                    <button type="button" id="btnStickyNewCounselingMemo" class="btn-new-counseling">새 메모</button>
                    <textarea id="stickyCounselingInput" class="postit-textarea" placeholder="상담 내용을 편하게 받아적으세요. (무저장 · Ctrl+Enter 변환)">${escapeStickyHtml(counselingRawRef.current)}</textarea>
                    ${inlineClearHtml}
                    <div class="postit-bottom-bar" id="stickyFrontBar">
                      <button type="button" id="btnStickyOrganize" class="btn-convert-full"${isOrganizingRef.current ? ' disabled' : ''}>${
                          isOrganizingRef.current ? '변환 중...' : '원클릭 변환'
                      }</button>
                    </div>
                  </div>
                `;
            } else {
                const org = organizedResRef.current;
                const cCopied = copiedButtonFlashRef.current === 'content';
                const rCopied = copiedButtonFlashRef.current === 'result';
                bodyHtml = `
                  <div class="postit-body" id="stickyCounselingPane" data-counseling-locked="false" data-side="back">
                    <div class="postit-reader" id="stickyResultReader">
                      <div>
                        <div class="reader-sec-title">[상담내용]</div>
                        <pre id="stickyMhisContentPreview" class="reader-pre">${escapeStickyHtml(org?.contentText || '')}</pre>
                      </div>
                      <hr class="reader-divider" />
                      <div>
                        <div class="reader-sec-title">[상담결과]</div>
                        <pre id="stickyMhisResultPreview" class="reader-pre">${escapeStickyHtml(org?.resultText || '')}</pre>
                      </div>
                    </div>
                    <div class="postit-bottom-bar" id="stickyBackBar">
                      <button type="button" id="btnStickyBackEdit" class="btn-back-raw" title="원문으로 돌아가기 (Esc)">원문</button>
                      <div class="back-copy-group">
                        <button type="button" id="btnStickyCopyContent" class="btn-copy-clean${cCopied ? ' is-copied' : ''}" title="상담내용 복사 (Ctrl+Enter)">${
                            cCopied ? '✓ 복사됨' : '내용 복사'
                        }</button>
                        <button type="button" id="btnStickyCopyResult" class="btn-copy-clean${rCopied ? ' is-copied' : ''}">${
                            rCopied ? '✓ 복사됨' : '결과 복사'
                        }</button>
                      </div>
                    </div>
                  </div>
                `;
            }

            const isNarrow = (w.innerWidth || stickyWidthRef.current) <= 290;
            mount.innerHTML = `
              <div class="postit-shell" data-tab="${activeTab}" data-theme="${theme}" data-narrow="${isNarrow ? 'true' : 'false'}">
                <div class="postit-header" id="stickyPostitHeader">
                  <div class="postit-tabs">
                    <button type="button" id="stickyTabGeneral" class="postit-tab${activeTab === 'general' ? ' is-active' : ''}">일반</button>
                    <span class="postit-tab-sep">|</span>
                    <button type="button" id="stickyTabCounseling" class="postit-tab${activeTab === 'counseling' ? ' is-active' : ''}">상담(보안)</button>
                  </div>
                  <div class="postit-icons">
                    <button type="button" id="btnStickyLockNow" class="postit-icon-btn" title="상담 메모 잠금 (Alt+L)"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></button>
                    <button type="button" id="btnStickyPinGear" class="postit-icon-btn${pinPopoverOpenRef.current ? ' is-active' : ''}" title="포스트잇 · PIN 설정"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button>
                    <button type="button" id="btnStickyOpenFull" class="postit-icon-btn" title="접수상담 정리기 본 화면 열기"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg></button>
                  </div>
                </div>
                ${popoverHtml}
                ${bodyHtml}
                <div class="resize-grip" id="stickyResizeGrip" title="마우스 드래그로 창 크기 조절">⋰</div>
              </div>
            `;

            if (activeTab === 'general' && stickyDefaultTabRef.current !== null) {
                renderGeneralAuxDomOnly();
            }

            // ── 최초 1회 시작 탭 선택 ──
            doc.getElementById('btnChooseDefaultGeneral')?.addEventListener('click', () => {
                stickyDefaultTabRef.current = 'general';
                activeTabRef.current = 'general';
                void persistGeneralMemoPayload({ stickyDefaultTab: 'general' });
                renderStickyDom();
                focusActiveTextareaEnd();
            });
            doc.getElementById('btnChooseDefaultCounseling')?.addEventListener('click', () => {
                stickyDefaultTabRef.current = 'counseling';
                activeTabRef.current = 'counseling';
                void persistGeneralMemoPayload({ stickyDefaultTab: 'counseling' });
                renderStickyDom();
                focusActiveTextareaEnd();
            });

            // ── 상단 헤더 탭 & 아이콘 ──
            doc.getElementById('stickyTabGeneral')?.addEventListener('click', () => {
                if (stickyDefaultTabRef.current === null) stickyDefaultTabRef.current = 'general';
                activeTabRef.current = 'general';
                pinPopoverOpenRef.current = false;
                renderStickyDom();
                focusActiveTextareaEnd();
            });
            doc.getElementById('stickyTabCounseling')?.addEventListener('click', () => {
                if (stickyDefaultTabRef.current === null) stickyDefaultTabRef.current = 'counseling';
                activeTabRef.current = 'counseling';
                pinPopoverOpenRef.current = false;
                renderStickyDom();
                focusActiveTextareaEnd(true);
            });

            doc.getElementById('btnStickyLockNow')?.addEventListener('click', () => {
                if (stickyDefaultTabRef.current === null) stickyDefaultTabRef.current = 'counseling';
                activeTabRef.current = 'counseling';
                if (!hasPinRef.current) {
                    pinPopoverOpenRef.current = true;
                    lockAfterPinSaveRef.current = true;
                    pinPopoverMsgRef.current = '';
                    renderStickyDom();
                    (doc.getElementById('stickyPinSetupInput') as HTMLInputElement | null)?.focus();
                    return;
                }
                if (!isPinLockedRef.current) {
                    engageSynchronizedPinLock();
                } else {
                    renderStickyDom();
                }
            });

            doc.getElementById('btnStickyPinGear')?.addEventListener('click', () => {
                pinPopoverOpenRef.current = !pinPopoverOpenRef.current;
                lockAfterPinSaveRef.current = false;
                pinPopoverMsgRef.current = '';
                renderStickyDom();
                if (pinPopoverOpenRef.current) {
                    (doc.getElementById('stickyPinSetupInput') as HTMLInputElement | null)?.focus();
                }
            });

            doc.querySelectorAll('[data-theme-pick]').forEach((swBtn) => {
                swBtn.addEventListener('click', () => {
                    const picked = swBtn.getAttribute('data-theme-pick') as PaperThemeId;
                    if (picked === 'yellow' || picked === 'cream' || picked === 'mint') {
                        paperThemeRef.current = picked;
                        scheduleGeneralMemoSave();
                        renderStickyDom();
                    }
                });
            });
            doc.getElementById('btnFontDec')?.addEventListener('click', () => {
                applyFontSizeToStickyDoc(fontSizeRef.current - 1, true);
            });
            doc.getElementById('btnFontInc')?.addEventListener('click', () => {
                applyFontSizeToStickyDoc(fontSizeRef.current + 1, true);
            });
            doc.getElementById('stickyDefaultTabSelect')?.addEventListener('change', (ev) => {
                const v = (ev.target as HTMLSelectElement).value;
                if (v === 'general' || v === 'counseling') {
                    stickyDefaultTabRef.current = v;
                    scheduleGeneralMemoSave();
                }
            });

            doc.getElementById('btnStickySavePin')?.addEventListener('click', () => {
                const newPinEl = doc.getElementById('stickyPinSetupInput') as HTMLInputElement | null;
                const curPinEl = doc.getElementById('stickyCurrentPinInput') as HTMLInputElement | null;
                const selEl = doc.getElementById('stickyAutoLockSelect') as HTMLSelectElement | null;
                const defTabEl = doc.getElementById('stickyDefaultTabSelect') as HTMLSelectElement | null;
                const defVal: StickyTabId = defTabEl?.value === 'counseling' ? 'counseling' : 'general';
                void handleSavePinPopover(
                    newPinEl?.value || '',
                    curPinEl?.value || '',
                    Number(selEl?.value ?? autoLockMinutesRef.current),
                    defVal,
                );
            });
            doc.getElementById('stickyPinSetupInput')?.addEventListener('keydown', (ev) => {
                if ((ev as KeyboardEvent).key === 'Enter') {
                    ev.preventDefault();
                    doc.getElementById('btnStickySavePin')?.click();
                }
            });

            doc.getElementById('btnStickyOpenFull')?.addEventListener('click', () => {
                window.focus();
                onFocusFullOrganizerRef.current();
            });

            // ── 우측 하단 ⋰ 마우스 드래그 리사이즈 그립 ──
            doc.getElementById('stickyResizeGrip')?.addEventListener('mousedown', (ev: MouseEvent) => {
                ev.preventDefault();
                const startScreenX = ev.screenX;
                const startScreenY = ev.screenY;
                const startW = Math.max(MIN_STICKY_WIDTH, w.outerWidth || w.innerWidth || stickyWidthRef.current);
                const startH = Math.max(MIN_STICKY_HEIGHT, w.outerHeight || w.innerHeight || stickyHeightRef.current);
                const onMove = (me: MouseEvent) => {
                    const nextW = Math.max(MIN_STICKY_WIDTH, startW + (me.screenX - startScreenX));
                    const nextH = Math.max(MIN_STICKY_HEIGHT, startH + (me.screenY - startScreenY));
                    try {
                        w.resizeTo(nextW, nextH);
                    } catch {}
                    setFloatingBox((prev) => ({
                        ...prev,
                        width: Math.max(MIN_STICKY_WIDTH, prev.width + (me.movementX || 0)),
                        height: Math.max(MIN_STICKY_HEIGHT, prev.height + (me.movementY || 0)),
                    }));
                    scheduleWindowSizeSave(w.innerWidth || nextW, w.innerHeight || nextH);
                };
                const onUp = () => {
                    doc.removeEventListener('mousemove', onMove);
                    doc.removeEventListener('mouseup', onUp);
                };
                doc.addEventListener('mousemove', onMove);
                doc.addEventListener('mouseup', onUp);
            });

            // ── [일반] 다중 메모 인덱스 ──
            doc.querySelectorAll('[data-note-id]').forEach((tabEl) => {
                const nid = tabEl.getAttribute('data-note-id') || '';
                tabEl.addEventListener('click', () => {
                    if (!nid || activeNoteIdRef.current === nid) return;
                    activeNoteIdRef.current = nid;
                    editingNoteIdRef.current = null;
                    scheduleGeneralMemoSave();
                    renderStickyDom();
                    focusActiveTextareaEnd();
                });
                tabEl.addEventListener('dblclick', (ev) => {
                    ev.preventDefault();
                    editingNoteIdRef.current = nid;
                    renderStickyDom();
                    const inp = doc.getElementById('stickyNoteTitleEditInput') as HTMLInputElement | null;
                    if (inp) {
                        inp.focus();
                        inp.select();
                    }
                });
            });

            const titleEditInput = doc.getElementById('stickyNoteTitleEditInput') as HTMLInputElement | null;
            if (titleEditInput) {
                const commitTitle = () => {
                    const targetId = editingNoteIdRef.current;
                    if (!targetId) return;
                    const note = generalNotesRef.current.find((n) => n.id === targetId);
                    if (note) {
                        const trimmed = titleEditInput.value.trim().slice(0, 16);
                        if (trimmed) note.title = trimmed;
                    }
                    editingNoteIdRef.current = null;
                    scheduleGeneralMemoSave();
                    renderStickyDom();
                    focusActiveTextareaEnd();
                };
                titleEditInput.addEventListener('keydown', (ev: KeyboardEvent) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        commitTitle();
                    } else if (ev.key === 'Escape') {
                        ev.preventDefault();
                        editingNoteIdRef.current = null;
                        renderStickyDom();
                        focusActiveTextareaEnd();
                    }
                });
                titleEditInput.addEventListener('blur', commitTitle);
            }

            doc.getElementById('btnAddGeneralNote')?.addEventListener('click', () => {
                if (generalNotesRef.current.length >= MAX_GENERAL_NOTES) return;
                const nextNum = generalNotesRef.current.length + 1;
                const newId = `note-${Date.now().toString(36)}`;
                generalNotesRef.current.push({
                    id: newId,
                    title: String(nextNum),
                    content: '',
                    pinned: false,
                });
                activeNoteIdRef.current = newId;
                editingNoteIdRef.current = null;
                void persistGeneralMemoPayload();
                renderStickyDom();
                focusActiveTextareaEnd();
            });

            doc.getElementById('btnTogglePinActiveNote')?.addEventListener('click', () => {
                const note = getActiveGeneralNote();
                if (!note) return;
                note.pinned = !note.pinned;
                scheduleGeneralMemoSave();
                renderStickyDom();
            });

            doc.getElementById('btnDeleteActiveNote')?.addEventListener('click', () => {
                if (generalNotesRef.current.length <= 1) return;
                const cur = getActiveGeneralNote();
                if (!cur || cur.pinned) return;
                generalNotesRef.current = generalNotesRef.current.filter((n) => n.id !== cur.id);
                activeNoteIdRef.current = generalNotesRef.current[0].id;
                void persistGeneralMemoPayload();
                renderStickyDom();
                focusActiveTextareaEnd();
            });

            // ── [일반] 미니 검색 (Ctrl+F) ──
            const searchInput = doc.getElementById('stickySearchInput') as HTMLInputElement | null;
            if (searchInput) {
                const runSearchHighlight = (jumpNext: boolean) => {
                    const q = searchInput.value;
                    searchQueryRef.current = q;
                    const needle = q.trim().toLowerCase();
                    if (!needle) {
                        searchMatchCountRef.current = 0;
                        const cntEl = doc.getElementById('stickySearchCount');
                        if (cntEl) cntEl.textContent = '';
                        return;
                    }
                    const note = getActiveGeneralNote();
                    const hay = (note?.content || '').toLowerCase();
                    let count = 0;
                    let pos = 0;
                    const positions: number[] = [];
                    while (pos <= hay.length) {
                        const found = hay.indexOf(needle, pos);
                        if (found === -1) break;
                        positions.push(found);
                        count += 1;
                        pos = found + Math.max(1, needle.length);
                    }
                    searchMatchCountRef.current = count;
                    const cntEl = doc.getElementById('stickySearchCount');
                    if (cntEl) cntEl.textContent = `${count}건`;
                    const ta = doc.getElementById('stickyGeneralTextarea') as HTMLTextAreaElement | null;
                    if (ta && positions.length > 0 && jumpNext) {
                        const curEnd = ta.selectionEnd || 0;
                        const nextPos = positions.find((p) => p >= curEnd) ?? positions[0];
                        ta.setSelectionRange(nextPos, nextPos + needle.length);
                    }
                };
                searchInput.addEventListener('input', () => runSearchHighlight(false));
                searchInput.addEventListener('keydown', (ev: KeyboardEvent) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        runSearchHighlight(true);
                    } else if (ev.key === 'Escape') {
                        ev.preventDefault();
                        searchOpenRef.current = false;
                        searchQueryRef.current = '';
                        renderStickyDom();
                        focusActiveTextareaEnd();
                    }
                });
            }
            doc.getElementById('btnCloseStickySearch')?.addEventListener('click', () => {
                searchOpenRef.current = false;
                searchQueryRef.current = '';
                renderStickyDom();
                focusActiveTextareaEnd();
            });

            // ── [일반] textarea (스마트 체크리스트 [] / 타임스탬프 /시간 · /오늘 · Alt+T) ──
            const genTa = doc.getElementById('stickyGeneralTextarea') as HTMLTextAreaElement | null;
            if (genTa) {
                genTa.addEventListener('input', () => {
                    let val = genTa.value;
                    let cursor = genTa.selectionStart ?? val.length;
                    let mutated = false;

                    // 1) [] / - [ ] -> \u2610 , [x] / - [x] -> \u2611 자동 치환 (실시간 타이핑 및 붙여넣기 모두 지원)
                    const beforeCursor = val.slice(0, cursor);
                    const afterCursor = val.slice(cursor);
                    const convertedBefore = beforeCursor
                        .replace(/(^|\n)(\s*)(?:-\s*\[\s*\]|\[\s*\])\s/g, '$1$2\u2610 ')
                        .replace(/(^|\n)(\s*)(?:-\s*\[[xX]\]|\[[xX]\])\s/g, '$1$2\u2611 ');
                    if (convertedBefore !== beforeCursor) {
                        val = convertedBefore + afterCursor;
                        cursor = convertedBefore.length;
                        mutated = true;
                    }

                    // 2) /시간 , /오늘 -> 타임스탬프 즉시 치환
                    const curBefore2 = val.slice(0, cursor);
                    const curAfter2 = val.slice(cursor);
                    if (/\/시간\s$/.test(curBefore2)) {
                        const stamp = formatNowTimestampToken('time');
                        const nextBefore = curBefore2.replace(/\/시간\s$/, stamp);
                        val = nextBefore + curAfter2;
                        cursor = nextBefore.length;
                        mutated = true;
                    } else if (/\/오늘\s$/.test(curBefore2)) {
                        const stamp = formatNowTimestampToken('today');
                        const nextBefore = curBefore2.replace(/\/오늘\s$/, stamp);
                        val = nextBefore + curAfter2;
                        cursor = nextBefore.length;
                        mutated = true;
                    }

                    if (mutated) {
                        genTa.value = val;
                        genTa.setSelectionRange(cursor, cursor);
                    }

                    const activeNote = getActiveGeneralNote();
                    if (activeNote) {
                        activeNote.content = val;
                    }
                    renderGeneralAuxDomOnly();
                    scheduleGeneralMemoSave();
                });

                genTa.addEventListener('keydown', (ev: KeyboardEvent) => {
                    if (ev.altKey && (ev.code === 'KeyT' || ev.key === 't' || ev.key === 'T')) {
                        ev.preventDefault();
                        const stamp = formatNowTimestampToken('time');
                        const start = genTa.selectionStart ?? genTa.value.length;
                        const end = genTa.selectionEnd ?? start;
                        const nextVal = genTa.value.slice(0, start) + stamp + genTa.value.slice(end);
                        genTa.value = nextVal;
                        const nextPos = start + stamp.length;
                        genTa.setSelectionRange(nextPos, nextPos);
                        const activeNote = getActiveGeneralNote();
                        if (activeNote) activeNote.content = nextVal;
                        renderGeneralAuxDomOnly();
                        scheduleGeneralMemoSave();
                        return;
                    }
                    if ((ev.ctrlKey || ev.metaKey) && (ev.code === 'KeyF' || ev.key === 'f' || ev.key === 'F')) {
                        ev.preventDefault();
                        searchOpenRef.current = !searchOpenRef.current;
                        renderStickyDom();
                        if (searchOpenRef.current) {
                            (doc.getElementById('stickySearchInput') as HTMLInputElement | null)?.focus();
                        } else {
                            focusActiveTextareaEnd();
                        }
                    }
                });

                // 줄 맨 앞 \u2610 / \u2611 클릭 시 즉시 토글
                genTa.addEventListener('click', () => {
                    if (genTa.selectionStart !== genTa.selectionEnd) return;
                    const pos = genTa.selectionStart ?? 0;
                    const val = genTa.value;
                    const lineStart = val.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
                    const col = pos - lineStart;
                    if (col > 2) return;
                    const lineEndIdx = val.indexOf('\n', lineStart);
                    const line = lineEndIdx === -1 ? val.slice(lineStart) : val.slice(lineStart, lineEndIdx);
                    let toggledLine: string | null = null;
                    if (/^\s*\u2610/.test(line)) {
                        toggledLine = line.replace(/^(\s*)\u2610/, '$1\u2611');
                    } else if (/^\s*\u2611/.test(line)) {
                        toggledLine = line.replace(/^(\s*)\u2611/, '$1\u2610');
                    }
                    if (toggledLine !== null) {
                        const nextVal =
                            val.slice(0, lineStart) +
                            toggledLine +
                            (lineEndIdx === -1 ? '' : val.slice(lineEndIdx));
                        genTa.value = nextVal;
                        genTa.setSelectionRange(pos, pos);
                        const activeNote = getActiveGeneralNote();
                        if (activeNote) activeNote.content = nextVal;
                        renderGeneralAuxDomOnly();
                        scheduleGeneralMemoSave();
                    }
                });

                genTa.addEventListener('blur', () => {
                    if (generalSaveTimerRef.current) {
                        void persistGeneralMemoPayload();
                    }
                });
            }

            // ── [일반] -> [상담(보안)] 민감 내용 1클릭 보안 이관 및 소거 ──
            doc.getElementById('btnMoveGeneralToCounseling')?.addEventListener('click', async () => {
                const activeNote = getActiveGeneralNote();
                const moving = (activeNote?.content || '').trim();
                if (!moving) return;
                counselingRawRef.current = counselingRawRef.current.trim()
                    ? `${counselingRawRef.current.trim()}\n${moving}`
                    : moving;
                hasUncopiedDraftRef.current = true;
                if (activeNote) activeNote.content = '';
                activeTabRef.current = 'counseling';
                subViewRef.current = 'edit';
                if (!isPinLockedRef.current) {
                    ensureOcroMounted();
                    postToOcro({
                        type: 'OCRO_STICKY_INPUT_SYNC',
                        payload: { rawText: counselingRawRef.current, immediateLiveNav: false },
                    });
                }
                renderStickyDom();
                focusActiveTextareaEnd();
                await persistGeneralMemoPayload();
            });

            // ── [상담(보안)] PIN 잠금 해제 입력 ──
            const hiddenPinInput = doc.getElementById('stickyPinHiddenInput') as HTMLInputElement | null;
            if (hiddenPinInput) {
                hiddenPinInput.addEventListener('input', () => {
                    const digits = hiddenPinInput.value.replace(/\D/g, '');
                    hiddenPinInput.value = '';
                    for (const ch of digits) {
                        void handlePinUnlockDigit(ch);
                    }
                });
            }
            doc.getElementById('stickyPinLockCenter')?.addEventListener('click', (ev) => {
                const t = ev.target as HTMLElement | null;
                if (t && (t.tagName === 'BUTTON' || t.tagName === 'INPUT')) return;
                hiddenPinInput?.focus();
            });
            if (hiddenPinInput && isPinLockedRef.current && !showPwRecoveryRef.current && !pinPopoverOpenRef.current) {
                hiddenPinInput.focus();
            }

            doc.getElementById('btnStickyForgotPin')?.addEventListener('click', () => {
                showPwRecoveryRef.current = true;
                renderStickyDom();
                (doc.getElementById('stickyRecoveryPassword') as HTMLInputElement | null)?.focus();
            });
            doc.getElementById('btnStickySubmitPwReset')?.addEventListener('click', async () => {
                const pwEl = doc.getElementById('stickyRecoveryPassword') as HTMLInputElement | null;
                const out = await executePasswordPinReset(pwEl?.value || '', '');
                if (!out.ok) {
                    pinErrorRef.current = out.errorMsg || '확인 실패';
                    renderStickyDom();
                }
            });
            doc.getElementById('stickyRecoveryPassword')?.addEventListener('keydown', (ev) => {
                if ((ev as KeyboardEvent).key === 'Enter') {
                    ev.preventDefault();
                    doc.getElementById('btnStickySubmitPwReset')?.click();
                }
            });

            // ── [상담(보안)] 앞면 (비정형 원문 적기 & 새 메모 인라인 확인) ──
            doc.getElementById('btnStickyNewCounselingMemo')?.addEventListener('click', () => {
                if (!counselingRawRef.current.trim()) {
                    focusActiveTextareaEnd();
                    return;
                }
                if (hasUncopiedDraftRef.current || !organizedResRef.current) {
                    showInlineClearConfirmRef.current = true;
                    renderStickyDom();
                    return;
                }
                counselingRawRef.current = '';
                counselingSelStartRef.current = null;
                counselingSelEndRef.current = null;
                counselingScrollTopRef.current = 0;
                organizedResRef.current = null;
                showInlineClearConfirmRef.current = false;
                postToOcro({ type: 'OCRO_STICKY_INPUT_SYNC', payload: { rawText: '', immediateLiveNav: false } });
                renderStickyDom();
                focusActiveTextareaEnd();
            });
            doc.getElementById('btnStickyConfirmClear')?.addEventListener('click', () => {
                counselingRawRef.current = '';
                counselingSelStartRef.current = null;
                counselingSelEndRef.current = null;
                counselingScrollTopRef.current = 0;
                organizedResRef.current = null;
                hasUncopiedDraftRef.current = false;
                showInlineClearConfirmRef.current = false;
                onUncopiedDraftChange?.(false);
                postToOcro({ type: 'OCRO_STICKY_INPUT_SYNC', payload: { rawText: '', immediateLiveNav: false } });
                renderStickyDom();
                focusActiveTextareaEnd();
            });
            doc.getElementById('btnStickyCancelClear')?.addEventListener('click', () => {
                showInlineClearConfirmRef.current = false;
                renderStickyDom();
                focusActiveTextareaEnd(true);
            });

            const cTa = doc.getElementById('stickyCounselingInput') as HTMLTextAreaElement | null;
            if (cTa) {
                if (counselingScrollTopRef.current > 0) {
                    cTa.scrollTop = counselingScrollTopRef.current;
                }
                const recordCursorAndScroll = () => {
                    if (isOrganizingRef.current) return;
                    counselingSelStartRef.current = cTa.selectionStart;
                    counselingSelEndRef.current = cTa.selectionEnd;
                    counselingScrollTopRef.current = cTa.scrollTop;
                };
                cTa.addEventListener('input', () => {
                    counselingRawRef.current = cTa.value;
                    hasUncopiedDraftRef.current = Boolean(cTa.value.trim());
                    recordCursorAndScroll();
                    ensureOcroMounted();
                    postToOcro({
                        type: 'OCRO_STICKY_INPUT_SYNC',
                        payload: { rawText: cTa.value, immediateLiveNav: false },
                    });
                    resetInactivityAutoLock();
                });
                cTa.addEventListener('keyup', recordCursorAndScroll);
                cTa.addEventListener('mouseup', recordCursorAndScroll);
                cTa.addEventListener('scroll', recordCursorAndScroll);
                cTa.addEventListener('keydown', (ev: KeyboardEvent) => {
                    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
                        ev.preventDefault();
                        dispatchStickyOrganizeRequest({});
                    }
                });
            }

            doc.getElementById('btnStickyOrganize')?.addEventListener('click', () => {
                dispatchStickyOrganizeRequest({});
            });

            // ── [상담(보안)] 뒷면 ([원문] & 클린 복사) ──
            doc.getElementById('btnStickyBackEdit')?.addEventListener('click', () => {
                subViewRef.current = 'edit';
                renderStickyDom();
                focusActiveTextareaEnd(true);
            });
            doc.getElementById('btnStickyCopyContent')?.addEventListener('click', () => {
                void triggerCleanCopy('content');
            });
            doc.getElementById('btnStickyCopyResult')?.addEventListener('click', () => {
                void triggerCleanCopy('result');
            });
        }, [
            applyFontSizeToStickyDoc,
            dispatchStickyOrganizeRequest,
            engageSynchronizedPinLock,
            ensureOcroMounted,
            executePasswordPinReset,
            focusActiveTextareaEnd,
            handlePinUnlockDigit,
            handleSavePinPopover,
            onFocusFullOrganizer,
            onUncopiedDraftChange,
            persistGeneralMemoPayload,
            postToOcro,
            renderGeneralAuxDomOnly,
            resetInactivityAutoLock,
            scheduleGeneralMemoSave,
            scheduleWindowSizeSave,
            triggerCleanCopy,
        ]);

        const loadAccountMemoAndPinStatus = useCallback(async () => {
            if (!currentUser) return;
            if (prefsLoadPromiseRef.current) {
                return prefsLoadPromiseRef.current;
            }
            const seqAtStart = localMutationSeqRef.current;
            const task = (async () => {
                try {
                    const [memoRes, pinRes] = await Promise.all([
                        fetch('/api/auth/general-memo', { credentials: 'include' }),
                        fetch('/api/auth/ocro-pin/status', { credentials: 'include' }),
                    ]);
                    const mutatedDuringFetch = localMutationSeqRef.current !== seqAtStart;
                    if (memoRes.ok && !mutatedDuringFetch) {
                        const mJson = await memoRes.json();
                        if (Array.isArray(mJson.notes) && mJson.notes.length > 0) {
                            generalNotesRef.current = mJson.notes
                                .slice(0, MAX_GENERAL_NOTES)
                                .map((n: any, idx: number) => ({
                                    id: String(n.id || `note-${idx + 1}`),
                                    title: String(n.title || idx + 1),
                                    content: typeof n.content === 'string' ? n.content : '',
                                    pinned: Boolean(n.pinned),
                                }));
                        } else {
                            generalNotesRef.current = [
                                {
                                    id: 'note-1',
                                    title: '1',
                                    content: typeof mJson.text === 'string' ? mJson.text : '',
                                    pinned: false,
                                },
                            ];
                        }
                        const nextActId =
                            typeof mJson.activeNoteId === 'string' &&
                            generalNotesRef.current.some((n) => n.id === mJson.activeNoteId)
                                ? mJson.activeNoteId
                                : generalNotesRef.current[0].id;
                        activeNoteIdRef.current = nextActId;

                        if (mJson.paperTheme === 'yellow' || mJson.paperTheme === 'cream' || mJson.paperTheme === 'mint') {
                            paperThemeRef.current = mJson.paperTheme;
                        }
                        if (Number.isFinite(Number(mJson.fontSize))) {
                            fontSizeRef.current = Math.min(22, Math.max(11, Number(mJson.fontSize)));
                        }
                        if (Number.isFinite(Number(mJson.stickyWidth))) {
                            stickyWidthRef.current = Math.min(
                                1200,
                                Math.max(MIN_STICKY_WIDTH, Math.round(Number(mJson.stickyWidth))),
                            );
                        }
                        if (Number.isFinite(Number(mJson.stickyHeight))) {
                            stickyHeightRef.current = Math.min(
                                1100,
                                Math.max(MIN_STICKY_HEIGHT, Math.round(Number(mJson.stickyHeight))),
                            );
                        }
                        if (mJson.stickyDefaultTab === 'general' || mJson.stickyDefaultTab === 'counseling') {
                            const wasLoaded = prefsLoadedRef.current;
                            stickyDefaultTabRef.current = mJson.stickyDefaultTab;
                            if (!wasLoaded) {
                                activeTabRef.current = mJson.stickyDefaultTab;
                            }
                        } else {
                            stickyDefaultTabRef.current = null;
                        }
                        setFloatingBox((prev) => ({
                            ...prev,
                            width: stickyWidthRef.current,
                            height: stickyHeightRef.current,
                        }));
                    }
                    if (pinRes.ok) {
                        const pJson = await pinRes.json();
                        hasPinRef.current = Boolean(pJson.hasPin);
                        autoLockMinutesRef.current = [0, 3, 5, 10].includes(Number(pJson.autoLockMinutes))
                            ? Number(pJson.autoLockMinutes)
                            : 5;
                        if (pJson.isCoolingDown && Number(pJson.cooldownRemainingSec) > 0) {
                            startStickyCooldownCountdown(Number(pJson.cooldownRemainingSec));
                        }
                    }
                    prefsLoadedRef.current = true;
                    if (!mutatedDuringFetch) {
                        renderStickyDom();
                    }
                } catch {
                } finally {
                    prefsLoadPromiseRef.current = null;
                }
            })();
            prefsLoadPromiseRef.current = task;
            return task;
        }, [currentUser, renderStickyDom, startStickyCooldownCountdown]);

        const bindStickyWindowGlobalEvents = useCallback(
            (targetWin: Window, isPopupWindow: boolean) => {
                const doc = targetWin.document;
                doc.open();
                doc.write(
                    `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>스티커 메모</title><style>${POSTIT_CSS}</style></head><body><div id="stickyAppMount"></div></body></html>`,
                );
                doc.close();

                if (isPopupWindow) {
                    targetWin.addEventListener('resize', () => {
                        const curW = targetWin.innerWidth || stickyWidthRef.current;
                        const curH = targetWin.innerHeight || stickyHeightRef.current;
                        if (curW < MIN_STICKY_WIDTH || curH < MIN_STICKY_HEIGHT) {
                            try {
                                targetWin.resizeTo(
                                    Math.max(MIN_STICKY_WIDTH, curW),
                                    Math.max(MIN_STICKY_HEIGHT, curH),
                                );
                            } catch {}
                        }
                        const effW = Math.max(MIN_STICKY_WIDTH, curW);
                        const effH = Math.max(MIN_STICKY_HEIGHT, curH);
                        doc.querySelector('.postit-shell')?.setAttribute('data-narrow', effW <= 290 ? 'true' : 'false');
                        scheduleWindowSizeSave(effW, effH);
                    });
                }

                targetWin.addEventListener(
                    'wheel',
                    (ev: WheelEvent) => {
                        if (ev.ctrlKey || ev.metaKey) {
                            ev.preventDefault();
                            const delta = ev.deltaY < 0 ? 1 : -1;
                            applyFontSizeToStickyDoc(fontSizeRef.current + delta, true);
                        }
                    },
                    { passive: false },
                );

                targetWin.addEventListener('keydown', (ev: KeyboardEvent) => {
                    if (ev.altKey && (ev.code === 'KeyL' || ev.key === 'l' || ev.key === 'L')) {
                        ev.preventDefault();
                        if (hasPinRef.current && !isPinLockedRef.current) {
                            engageSynchronizedPinLock();
                        }
                        return;
                    }
                    if (
                        activeTabRef.current === 'general' &&
                        (ev.ctrlKey || ev.metaKey) &&
                        (ev.code === 'KeyF' || ev.key === 'f' || ev.key === 'F')
                    ) {
                        ev.preventDefault();
                        searchOpenRef.current = !searchOpenRef.current;
                        renderStickyDom();
                        if (searchOpenRef.current) {
                            (doc.getElementById('stickySearchInput') as HTMLInputElement | null)?.focus();
                        } else {
                            focusActiveTextareaEnd();
                        }
                        return;
                    }

                    // [상담(보안)] 뒷면 단축키: Esc -> [원문], Ctrl+Enter -> [내용 복사]
                    if (
                        activeTabRef.current === 'counseling' &&
                        !isPinLockedRef.current &&
                        subViewRef.current === 'result'
                    ) {
                        if (ev.key === 'Escape') {
                            ev.preventDefault();
                            subViewRef.current = 'edit';
                            renderStickyDom();
                            focusActiveTextareaEnd(true);
                            return;
                        }
                        if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
                            ev.preventDefault();
                            void triggerCleanCopy('content');
                            return;
                        }
                    }

                    const activeEl = doc.activeElement as HTMLElement | null;
                    const activeId = activeEl?.id || '';
                    const inEditableField =
                        activeEl &&
                        activeId !== 'stickyPinHiddenInput' &&
                        (activeEl.tagName === 'INPUT' ||
                            activeEl.tagName === 'TEXTAREA' ||
                            activeEl.tagName === 'SELECT');
                    if (!inEditableField && activeTabRef.current === 'counseling' && isPinLockedRef.current) {
                        if (/^\d$/.test(ev.key)) {
                            ev.preventDefault();
                            void handlePinUnlockDigit(ev.key);
                        } else if (ev.key === 'Backspace') {
                            ev.preventDefault();
                            void handlePinUnlockDigit('back');
                        } else if (ev.key === 'Escape') {
                            ev.preventDefault();
                            void handlePinUnlockDigit('clear');
                        }
                    }
                });

                if (isPopupWindow) {
                    targetWin.addEventListener('pagehide', () => {
                        if (stickyWinRef.current === targetWin) {
                            stickyWinRef.current = null;
                        }
                        if (
                            !closingForLogoutRef.current &&
                            (hasUncopiedDraftRef.current || counselingRawRef.current.trim().length > 0)
                        ) {
                            showToast('작성 중인 상담 메모는 접수상담 정리기에 안전하게 유지됩니다.');
                        }
                    });
                }
            },
            [
                applyFontSizeToStickyDoc,
                engageSynchronizedPinLock,
                focusActiveTextareaEnd,
                handlePinUnlockDigit,
                renderStickyDom,
                scheduleWindowSizeSave,
                showToast,
                triggerCleanCopy,
            ],
        );

        const closeAndDestroyAll = useCallback(
            (silent = true) => {
                closingForLogoutRef.current = true;
                prefsLoadedRef.current = false;
                if (generalSaveTimerRef.current) {
                    clearTimeout(generalSaveTimerRef.current);
                    generalSaveTimerRef.current = null;
                }
                if (resizeSaveTimerRef.current) {
                    clearTimeout(resizeSaveTimerRef.current);
                    resizeSaveTimerRef.current = null;
                }
                if (inactivityTimerRef.current) {
                    clearTimeout(inactivityTimerRef.current);
                    inactivityTimerRef.current = null;
                }
                if (pinCooldownTimerRef.current) {
                    clearInterval(pinCooldownTimerRef.current);
                    pinCooldownTimerRef.current = null;
                }
                if (pendingOrganizeWaitTimerRef.current) {
                    clearTimeout(pendingOrganizeWaitTimerRef.current);
                    pendingOrganizeWaitTimerRef.current = null;
                }
                if (copiedFlashTimerRef.current) {
                    clearTimeout(copiedFlashTimerRef.current);
                    copiedFlashTimerRef.current = null;
                }
                counselingRawRef.current = '';
                counselingSelStartRef.current = null;
                counselingSelEndRef.current = null;
                counselingScrollTopRef.current = 0;
                showInlineClearConfirmRef.current = false;
                organizedResRef.current = null;
                generalNotesRef.current = [{ id: 'note-1', title: '1', content: '', pinned: false }];
                activeNoteIdRef.current = 'note-1';
                editingNoteIdRef.current = null;
                searchOpenRef.current = false;
                searchQueryRef.current = '';
                pinBufferRef.current = '';
                pinErrorRef.current = '';
                pinPopoverOpenRef.current = false;
                lockAfterPinSaveRef.current = false;
                autoCompactingPassRef.current = false;
                copiedButtonFlashRef.current = null;
                hasUncopiedDraftRef.current = false;
                isPinLockedRef.current = false;
                hasPinRef.current = false;
                stickyDefaultTabRef.current = null;
                setInAppFloatingOpen(false);
                setParentRecoveryOpen(false);
                setRecoveryPassword('');
                setRecoveryNewPin('');
                setRecoveryError('');
                const w = stickyWinRef.current;
                stickyWinRef.current = null;
                if (w && !w.closed) {
                    try {
                        if (w.document?.body) w.document.body.innerHTML = '';
                    } catch {}
                    try {
                        w.close();
                    } catch {}
                }
                if (!silent) {
                    onUncopiedDraftChange?.(false);
                    onPinLockedChange?.(false);
                }
            },
            [onPinLockedChange, onUncopiedDraftChange],
        );

        const prevLoadedUserIdRef = useRef<string | null>(null);
        useEffect(() => {
            const uid = currentUser ? String(currentUser.id || currentUser.username || '') : null;
            if (!uid) {
                prevLoadedUserIdRef.current = null;
                closeAndDestroyAll(false);
                return;
            }
            if (prevLoadedUserIdRef.current === uid) return;
            prevLoadedUserIdRef.current = uid;
            closingForLogoutRef.current = false;
            prefsLoadedRef.current = false;
            void loadAccountMemoAndPinStatus();
        }, [currentUser, closeAndDestroyAll, loadAccountMemoAndPinStatus]);

        useEffect(() => {
            if (!inAppFloatingOpen) return;
            const frameWin = inAppFrameRef.current?.contentWindow;
            if (!frameWin) return;
            stickyWinRef.current = frameWin;
            bindStickyWindowGlobalEvents(frameWin, false);
            renderStickyDom();
            focusActiveTextareaEnd();
        }, [inAppFloatingOpen, bindStickyWindowGlobalEvents, focusActiveTextareaEnd, renderStickyDom]);

        useEffect(() => {
            if (typeof window === 'undefined') return;
            (window as any).__ocroGetStickyWindow = () => stickyWinRef.current;
            const onKeyDown = (ev: KeyboardEvent) => {
                if (!currentUser) return;
                if (ev.altKey && (ev.code === 'KeyL' || ev.key === 'l' || ev.key === 'L')) {
                    ev.preventDefault();
                    if (hasPinRef.current && !isPinLockedRef.current) {
                        engageSynchronizedPinLock();
                    }
                }
            };
            window.addEventListener('keydown', onKeyDown);
            return () => {
                window.removeEventListener('keydown', onKeyDown);
                delete (window as any).__ocroGetStickyWindow;
            };
        }, [currentUser, engageSynchronizedPinLock]);

        const openStickyNote = useCallback(async () => {
            if (!currentUser) return;
            ensureOcroMounted();
            if (!prefsLoadedRef.current) {
                await loadAccountMemoAndPinStatus();
            }
            if (stickyDefaultTabRef.current) {
                activeTabRef.current = stickyDefaultTabRef.current;
            }
            if (stickyWinRef.current && !stickyWinRef.current.closed) {
                stickyWinRef.current.focus();
                renderStickyDom();
                focusActiveTextareaEnd(true);
                return;
            }
            closingForLogoutRef.current = false;

            const targetW = Math.max(MIN_STICKY_WIDTH, stickyWidthRef.current || DEFAULT_STICKY_WIDTH);
            const targetH = Math.max(MIN_STICKY_HEIGHT, stickyHeightRef.current || DEFAULT_STICKY_HEIGHT);

            let openedWin: Window | null = null;
            const pipApi = typeof window !== 'undefined' ? (window as any).documentPictureInPicture : null;
            if (pipApi && typeof pipApi.requestWindow === 'function' && window.isSecureContext) {
                try {
                    openedWin = await pipApi.requestWindow({ width: targetW, height: targetH });
                } catch {
                    openedWin = null;
                }
            }
            if (!openedWin) {
                openedWin = window.open(
                    '',
                    'ocro_sticky_note',
                    `popup=yes,width=${targetW},height=${targetH},menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=no`,
                );
            }
            if (!openedWin) {
                // 팝업 차단 환경: 상단 드래그 이동 + 우측 하단 ⋰ 마우스 리사이즈 지원 인앱 플로팅 포스트잇 자동 폴백
                setFloatingBox((prev) => ({
                    ...prev,
                    width: targetW,
                    height: targetH,
                }));
                setInAppFloatingOpen(true);
                return;
            }

            setInAppFloatingOpen(false);
            stickyWinRef.current = openedWin;
            bindStickyWindowGlobalEvents(openedWin, true);
            renderStickyDom();
            focusActiveTextareaEnd(true);
        }, [
            bindStickyWindowGlobalEvents,
            currentUser,
            ensureOcroMounted,
            focusActiveTextareaEnd,
            loadAccountMemoAndPinStatus,
            renderStickyDom,
        ]);

        const toggleCounselingPinLock = useCallback(() => {
            ensureOcroMounted();
            if (!hasPinRef.current) {
                if (stickyDefaultTabRef.current === null) stickyDefaultTabRef.current = 'counseling';
                activeTabRef.current = 'counseling';
                pinPopoverOpenRef.current = true;
                lockAfterPinSaveRef.current = true;
                void openStickyNote();
                return;
            }
            if (!isPinLockedRef.current) {
                engageSynchronizedPinLock();
            } else {
                activeTabRef.current = 'counseling';
                void openStickyNote();
            }
        }, [engageSynchronizedPinLock, ensureOcroMounted, openStickyNote]);

        const handleOcroInboundMessage = useCallback(
            (data: any) => {
                if (!data || typeof data !== 'object') return;
                if (data.type === 'OCRO_DRAFT_DIRTY_STATE') {
                    const dirty = Boolean(data.payload?.hasUncopiedDraft);
                    hasUncopiedDraftRef.current = dirty;
                    onUncopiedDraftChange?.(dirty);
                    return;
                }
                if (data.type === 'OCRO_PIN_STATE_SYNC') {
                    const locked = Boolean(data.payload?.isLocked);
                    if (locked && !isPinLockedRef.current) {
                        isPinLockedRef.current = true;
                        hasPinRef.current = true;
                        onPinLockedChange?.(true);
                        renderStickyDom();
                    } else if (!locked && isPinLockedRef.current) {
                        isPinLockedRef.current = false;
                        onPinLockedChange?.(false);
                        renderStickyDom();
                    }
                    return;
                }
                if (data.type === 'OCRO_PIN_RECOVERY_REQ') {
                    setRecoveryPassword('');
                    setRecoveryNewPin('');
                    setRecoveryError('');
                    setParentRecoveryOpen(true);
                    return;
                }
                if (data.type === 'OCRO_STICKY_ORGANIZE_RES') {
                    if (data.ok && data.payload) {
                        const resPayload = data.payload as OrganizedStickyResult;
                        const exceeds4000B =
                            Number(resPayload.contentBytes || 0) > 4000 ||
                            Number(resPayload.resultBytes || 0) > 4000 ||
                            Boolean(resPayload.overLimit);
                        if (exceeds4000B && !resPayload.compact4000B && !autoCompactingPassRef.current) {
                            autoCompactingPassRef.current = true;
                            dispatchStickyOrganizeRequest({ reformatOnly: true, compact4000B: true });
                            return;
                        }
                        autoCompactingPassRef.current = false;
                        isOrganizingRef.current = false;
                        organizedResRef.current = resPayload;
                        hasUncopiedDraftRef.current = Boolean(resPayload.hasUncopiedDraft);
                        onUncopiedDraftChange?.(hasUncopiedDraftRef.current);
                        copiedButtonFlashRef.current = null;
                        subViewRef.current = 'result';
                        renderStickyDom();
                        return;
                    }
                    autoCompactingPassRef.current = false;
                    isOrganizingRef.current = false;
                    renderStickyDom();
                }
            },
            [dispatchStickyOrganizeRequest, onPinLockedChange, onUncopiedDraftChange, renderStickyDom],
        );

        useImperativeHandle(
            ref,
            () => ({
                openStickyNote,
                toggleCounselingPinLock,
                handleOcroInboundMessage,
                closeAndDestroyAll,
            }),
            [closeAndDestroyAll, handleOcroInboundMessage, openStickyNote, toggleCounselingPinLock],
        );

        // 인앱 플로팅 포스트잇 상단 드래그 이동 & 우측 하단 ⋰ 마우스 리사이즈
        const handleInAppDragStart = (e: React.MouseEvent) => {
            e.preventDefault();
            const startX = e.clientX;
            const startY = e.clientY;
            const origLeft = floatingBox.left;
            const origTop = floatingBox.top;
            const onMove = (me: MouseEvent) => {
                setFloatingBox((prev) => ({
                    ...prev,
                    left: Math.max(4, origLeft + (me.clientX - startX)),
                    top: Math.max(4, origTop + (me.clientY - startY)),
                }));
            };
            const onUp = () => {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        };

        const handleInAppResizeStart = (e: React.MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const startX = e.clientX;
            const startY = e.clientY;
            const origW = floatingBox.width;
            const origH = floatingBox.height;
            const onMove = (me: MouseEvent) => {
                const nextW = Math.max(MIN_STICKY_WIDTH, origW + (me.clientX - startX));
                const nextH = Math.max(MIN_STICKY_HEIGHT, origH + (me.clientY - startY));
                setFloatingBox((prev) => ({ ...prev, width: nextW, height: nextH }));
                scheduleWindowSizeSave(nextW, nextH);
            };
            const onUp = () => {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        };

        const handleParentRecoverySubmit = async (e: React.FormEvent) => {
            e.preventDefault();
            if (!recoveryPassword || isRecovering) return;
            setIsRecovering(true);
            setRecoveryError('');
            const res = await executePasswordPinReset(recoveryPassword, recoveryNewPin);
            setIsRecovering(false);
            if (!res.ok) {
                setRecoveryError(res.errorMsg || '비밀번호 확인에 실패했습니다.');
                return;
            }
            setParentRecoveryOpen(false);
            setRecoveryPassword('');
            setRecoveryNewPin('');
            showToast('본인 확인이 완료되어 보안 상담 잠금이 해제되었습니다.');
        };

        return (
            <>
                {inAppFloatingOpen && (
                    <div
                        data-testid="ocro-inapp-floating-sticky"
                        className="no-print"
                        style={{
                            position: 'fixed',
                            left: `${floatingBox.left}px`,
                            top: `${floatingBox.top}px`,
                            width: `${floatingBox.width}px`,
                            height: `${floatingBox.height}px`,
                            zIndex: 9985,
                            boxShadow: '0 14px 34px rgba(41, 37, 36, 0.22)',
                            borderRadius: '8px',
                            overflow: 'hidden',
                            border: '1px solid rgba(180, 130, 20, 0.35)',
                            display: 'flex',
                            flexDirection: 'column',
                            background: '#FFFBEB',
                        }}
                    >
                        <div
                            data-testid="ocro-inapp-sticky-dragbar"
                            onMouseDown={handleInAppDragStart}
                            style={{
                                height: '18px',
                                background: '#FDE68A',
                                borderBottom: '1px solid rgba(180, 130, 20, 0.18)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                padding: '0 6px',
                                cursor: 'move',
                                fontSize: '10px',
                                fontWeight: 700,
                                color: '#78350F',
                                userSelect: 'none',
                            }}
                        >
                            <span>스티커 메모</span>
                            <button
                                type="button"
                                data-testid="ocro-inapp-sticky-close"
                                onClick={() => {
                                    stickyWinRef.current = null;
                                    setInAppFloatingOpen(false);
                                }}
                                style={{
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    fontSize: '12px',
                                    fontWeight: 800,
                                    color: '#78350F',
                                    padding: '0 2px',
                                }}
                            >
                                ×
                            </button>
                        </div>
                        <iframe
                            ref={inAppFrameRef}
                            title="인앱 스티커 메모"
                            style={{ width: '100%', height: '100%', border: 'none', flex: 1 }}
                        />
                        <div
                            data-testid="ocro-inapp-sticky-resize"
                            onMouseDown={handleInAppResizeStart}
                            title="드래그하여 크기 조절"
                            style={{
                                position: 'absolute',
                                right: 0,
                                bottom: 0,
                                width: '16px',
                                height: '16px',
                                cursor: 'nwse-resize',
                                fontSize: '11px',
                                lineHeight: '16px',
                                textAlign: 'center',
                                color: 'rgba(41,37,36,0.45)',
                                userSelect: 'none',
                                zIndex: 30,
                            }}
                        >
                            ⋰
                        </div>
                    </div>
                )}

                {parentRecoveryOpen && (
                    <div
                        data-testid="ocro-parent-pin-recovery-modal"
                        role="dialog"
                        aria-modal="true"
                        className="no-print fixed inset-0 z-[9999] bg-slate-900/70 flex items-center justify-center p-4"
                    >
                        <form
                            onSubmit={handleParentRecoverySubmit}
                            className="w-full max-w-sm bg-white rounded-lg border border-slate-200 shadow-md p-5 flex flex-col gap-3"
                        >
                            <h3 className="text-base font-bold text-slate-900">
                                보안 상담 메모 PIN 해제 (로그인 비밀번호 확인)
                            </h3>
                            <p className="text-xs text-slate-600 leading-relaxed">
                                의뢰대장 로그인 비밀번호로 본인 확인을 완료하면 작성 중이던 상담 메모 손실 없이 즉시 잠금이 해제됩니다.
                            </p>
                            <input
                                type="password"
                                data-testid="ocro-recovery-password-input"
                                value={recoveryPassword}
                                onChange={(e) => setRecoveryPassword(e.target.value)}
                                placeholder="현재 로그인 비밀번호"
                                className="px-3 py-2 border border-slate-300 rounded text-xs font-medium"
                                autoFocus
                            />
                            <input
                                type="text"
                                data-testid="ocro-recovery-newpin-input"
                                value={recoveryNewPin}
                                onChange={(e) => setRecoveryNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                maxLength={4}
                                inputMode="numeric"
                                placeholder="새 4자리 숫자 PIN (선택)"
                                className="px-3 py-2 border border-slate-300 rounded text-xs font-medium"
                            />
                            {recoveryError && <p className="text-xs font-bold text-rose-600">{recoveryError}</p>}
                            <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setParentRecoveryOpen(false)}
                                    className="px-3 py-2 rounded border border-slate-300 text-xs font-bold text-slate-700"
                                >
                                    취소
                                </button>
                                <button
                                    type="submit"
                                    data-testid="ocro-recovery-submit-btn"
                                    disabled={isRecovering || !recoveryPassword}
                                    className="px-4 py-2 rounded bg-teal-700 text-white text-xs font-bold disabled:opacity-50"
                                >
                                    {isRecovering ? '확인 중...' : '잠금 해제'}
                                </button>
                            </div>
                        </form>
                    </div>
                )}
            </>
        );
    },
);

OcroStickyNoteHost.displayName = 'OcroStickyNoteHost';

export default OcroStickyNoteHost;
