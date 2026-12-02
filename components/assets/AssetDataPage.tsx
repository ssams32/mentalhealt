import React, { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { FileSpreadsheet } from 'lucide-react';
import { User } from '../../types';
import { ColumnMapping, IMPORT_FIELDS, findHeaderRow, guessColumns, rowsFromGrid } from '../../utils/assetImportColumns';
import { assetApi } from './assetApi';

interface ImportJob {
    id: string;
    status: string;
    totalRows: number;
    validRows: number;
    errorRows: number;
}
interface PreviewRow {
    id: string;
    rowNumber: number;
    rawDataJson: Record<string, string>;
    validationStatus: string;
    errorMessages: string[];
    actionTaken: string | null;
}

const MAX_ROWS = 1000;
const ROW_STATUS: Record<string, { label: string; className: string }> = {
    VALID: { label: '등록 가능', className: 'text-emerald-700' },
    WARNING: { label: '등록 가능(확인)', className: 'text-amber-700' },
    ERROR: { label: '등록 안 됨', className: 'text-red-600' },
};
const ACTION_LABEL: Record<string, string> = { INSERTED: '등록함', UPDATED: '고침', SKIPPED: '건너뜀', ROLLED_BACK: '되돌림' };
const columnName = (index: number) => XLSX.utils.encode_col(index);

const AssetDataPage: React.FC<{ currentUser: User }> = ({ currentUser }) => {
    const isAdmin = currentUser.role === 'admin';
    const [fileName, setFileName] = useState('');
    const [sheets, setSheets] = useState<Record<string, unknown[][]>>({});
    const [sheetName, setSheetName] = useState('');
    const [headerRow, setHeaderRow] = useState(0);
    const [mapping, setMapping] = useState<ColumnMapping>({});
    const [updateExisting, setUpdateExisting] = useState(false);
    const [job, setJob] = useState<ImportJob | null>(null);
    const [preview, setPreview] = useState<PreviewRow[]>([]);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [preset, setPreset] = useState('ALL_ASSETS');
    const [format, setFormat] = useState('xlsx');

    const grid = sheets[sheetName] || [];
    const headers = grid[headerRow] || [];
    const rows = useMemo(() => (grid.length ? rowsFromGrid(grid, headerRow, mapping) : []), [grid, headerRow, mapping]);
    const firstDataRow = grid.slice(headerRow + 1).find(row => (row || []).some(cell => String(cell ?? '').trim() !== '')) || [];

    const chooseSheet = (name: string, all: Record<string, unknown[][]>) => {
        const header = findHeaderRow(all[name] || []);
        setSheetName(name);
        setHeaderRow(header);
        setMapping(guessColumns((all[name] || [])[header] || []));
        setJob(null);
        setPreview([]);
    };

    const run = async (action: () => Promise<string>) => {
        setError(''); setMessage(''); setBusy(true);
        try { setMessage(await action()); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
    };

    const openFile = (file: File) => run(async () => {
        const workbook = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array', cellDates: true });
        const all = Object.fromEntries(workbook.SheetNames.map(name => [name, XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' }) as unknown[][]]));
        const firstWithData = workbook.SheetNames.find(name => all[name].length > 1) || workbook.SheetNames[0];
        setFileName(file.name);
        setSheets(all);
        chooseSheet(firstWithData, all);
        return '파일을 읽었습니다. 아래에서 칸이 맞게 짝지어졌는지 확인해 주세요.';
    });

    const loadPreview = async (id: string) => {
        const data = (await assetApi(`/imports/${id}`)).data;
        setJob(data.job);
        setPreview(data.rows || []);
    };

    const check = () => run(async () => {
        const created: ImportJob = (await assetApi('/imports', 'POST', { rows, importMode: updateExisting ? 'UPSERT' : 'INSERT_ONLY', autoIssueQr: true, filename: fileName })).data;
        await loadPreview(created.id);
        return `확인했습니다: 전체 ${created.totalRows}개 중 ${created.validRows}개를 등록할 수 있습니다.${created.errorRows ? ` ${created.errorRows}개는 등록되지 않습니다(아래 표에서 이유를 확인하세요).` : ''}`;
    });

    const register = () => {
        if (!job || !window.confirm(`비품 ${job.validRows}개를 등록합니다. 계속할까요?`)) return;
        run(async () => {
            const done = (await assetApi(`/imports/${job.id}/commit`, 'POST', {})).data;
            await loadPreview(job.id);
            return `등록했습니다: 새로 등록 ${done.insertedCount}개, 고침 ${done.updatedCount}개, 건너뜀 ${done.skippedErrorCount}개. "QR 라벨" 탭에서 라벨을 인쇄하세요.`;
        });
    };

    const undo = () => {
        if (!job || !window.confirm('방금 올린 엑셀 등록을 되돌립니다. 새로 등록된 비품은 목록에서 빠지고 QR도 못 쓰게 됩니다. 계속할까요?')) return;
        run(async () => {
            const done = (await assetApi(`/imports/${job.id}/rollback`, 'POST', {})).data;
            await loadPreview(job.id);
            const cleared = [done.removedCategoryCount ? `분류 ${done.removedCategoryCount}개` : '', done.removedRoomCount ? `사무실 ${done.removedRoomCount}곳` : ''].filter(Boolean).join(', ');
            return `되돌렸습니다: 등록 취소 ${done.insertedRolledBack}개, 원래대로 ${done.updatedRestored}개.${cleared ? ` 이 엑셀로 새로 생겼던 ${cleared}도 함께 뺐습니다.` : ''}`;
        });
    };

    const download = () => run(async () => {
        const res = await fetch(`/api/assets-v2/exports?preset=${preset}&format=${format}`, { credentials: 'include' });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '내려받지 못했습니다.');
        const url = URL.createObjectURL(await res.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || (format === 'xlsx' ? 'assets.xlsx' : 'asset-export.csv');
        link.click();
        URL.revokeObjectURL(url);
        return '내려받았습니다.';
    });

    const field = 'px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white';
    const committed = job?.status === 'COMMITTED';

    return (
        <div className="space-y-4">
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 space-y-4" aria-label="엑셀로 한꺼번에 등록">
                <div>
                    <h2 className="font-bold text-slate-900">엑셀 비품대장으로 한꺼번에 등록</h2>
                    <p className="text-sm text-slate-500 mt-1">쓰던 엑셀을 그대로 올리면 됩니다. 품명 칸만 있으면 등록되고, 자산번호가 없으면 자동으로 붙습니다. 파일에 적힌 분류와 사무실이 아직 없으면 함께 만들어집니다.</p>
                </div>
                {!isAdmin && <p className="text-sm text-slate-500">엑셀 등록은 관리자만 할 수 있습니다.</p>}
                {message && <p className="text-sm text-emerald-700" role="status">{message}</p>}
                {error && <p className="text-sm text-red-600" role="alert">{error}</p>}

                {isAdmin && (
                    <div className="flex flex-wrap items-center gap-3">
                        <label className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold cursor-pointer flex items-center gap-1.5">
                            <FileSpreadsheet size={16} />엑셀 파일 고르기
                            <input type="file" accept=".xlsx,.xls" className="hidden" aria-label="엑셀 파일" onChange={(e) => { const file = e.target.files?.[0]; if (file) openFile(file); e.target.value = ''; }} />
                        </label>
                        {fileName && <span className="text-sm text-slate-600">{fileName}</span>}
                        {Object.keys(sheets).length > 1 && (
                            <select aria-label="시트" value={sheetName} onChange={(e) => chooseSheet(e.target.value, sheets)} className={field}>
                                {Object.keys(sheets).map(name => <option key={name} value={name}>{name}</option>)}
                            </select>
                        )}
                    </div>
                )}

                {isAdmin && grid.length > 0 && (
                    <>
                        <div className="rounded-xl border border-slate-200 overflow-hidden">
                            <table className="w-full text-sm" aria-label="칸 짝짓기">
                                <thead className="bg-slate-50 text-slate-500">
                                    <tr><th className="text-left px-3 py-2 font-medium w-40">등록할 내용</th><th className="text-left px-3 py-2 font-medium">엑셀의 칸</th><th className="text-left px-3 py-2 font-medium">첫 줄 예시</th></tr>
                                </thead>
                                <tbody>
                                    {IMPORT_FIELDS.map(importField => {
                                        const column = mapping[importField.key];
                                        return (
                                            <tr key={importField.key} className="border-t border-slate-100">
                                                <td className="px-3 py-1.5 font-semibold text-slate-800">{importField.label}{importField.required && <span className="text-red-500"> *</span>}</td>
                                                <td className="px-3 py-1.5">
                                                    <select aria-label={`${importField.label} 칸`} value={column ?? ''} className={`${field} py-1.5`}
                                                        onChange={(e) => { setMapping({ ...mapping, [importField.key]: e.target.value === '' ? null : Number(e.target.value) }); setJob(null); setPreview([]); }}>
                                                        <option value="">(없음)</option>
                                                        {headers.map((title, index) => <option key={index} value={index}>{columnName(index)}: {String(title ?? '') || '(제목 없음)'}</option>)}
                                                    </select>
                                                </td>
                                                <td className="px-3 py-1.5 text-slate-500">{column === null || column === undefined ? '' : String(firstDataRow[column] instanceof Date ? (firstDataRow[column] as Date).toLocaleDateString('ko-KR') : firstDataRow[column] ?? '')}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                            <label className="text-sm text-slate-700 flex items-center gap-1.5">제목이 있는 줄
                                <input type="number" min={1} max={grid.length} value={headerRow + 1} className={`${field} w-20 py-1.5`}
                                    onChange={(e) => { const next = Math.max(0, Math.min(grid.length - 1, (Number(e.target.value) || 1) - 1)); setHeaderRow(next); setMapping(guessColumns(grid[next] || [])); setJob(null); setPreview([]); }} />
                            </label>
                            <label className="text-sm text-slate-700 flex items-center gap-1.5">
                                <input type="checkbox" checked={updateExisting} onChange={(e) => { setUpdateExisting(e.target.checked); setJob(null); setPreview([]); }} />이미 등록된 자산번호는 내용을 고칩니다
                            </label>
                            <span className="text-sm font-bold text-slate-700">읽은 비품 {rows.length}개</span>
                            {rows.length > MAX_ROWS && <span className="text-sm text-red-600">한 번에 {MAX_ROWS}개까지 올릴 수 있습니다. 파일을 나눠 주세요.</span>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <button onClick={check} disabled={busy || mapping.name === null || mapping.name === undefined || rows.length === 0 || rows.length > MAX_ROWS} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold disabled:opacity-40">1. 확인하기</button>
                            <button onClick={register} disabled={busy || !job || job.status !== 'VALIDATED' || job.validRows === 0} className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-40">2. {job ? `${job.validRows}개 ` : ''}등록하기</button>
                            {committed && <button onClick={undo} disabled={busy} className="px-4 py-2 rounded-xl bg-white border border-slate-300 text-slate-600 text-sm font-semibold">방금 등록 되돌리기</button>}
                        </div>
                    </>
                )}

                {preview.length > 0 && (
                    <div className="max-h-80 overflow-y-auto rounded-xl border border-slate-200">
                        <table className="w-full text-sm" aria-label="확인 결과">
                            <thead className="bg-slate-50 text-slate-500 sticky top-0">
                                <tr><th className="text-left px-3 py-2 font-medium">줄</th><th className="text-left px-3 py-2 font-medium">품명</th><th className="text-left px-3 py-2 font-medium">자산번호</th><th className="text-left px-3 py-2 font-medium">결과</th><th className="text-left px-3 py-2 font-medium">알림</th></tr>
                            </thead>
                            <tbody>
                                {preview.map(row => (
                                    <tr key={row.id} className="border-t border-slate-100">
                                        <td className="px-3 py-1.5 text-slate-400">{row.rowNumber}</td>
                                        <td className="px-3 py-1.5 text-slate-900">{row.rawDataJson?.name || '-'}</td>
                                        <td className="px-3 py-1.5 font-mono text-xs">{row.rawDataJson?.assetNumber || '자동'}</td>
                                        <td className={`px-3 py-1.5 font-semibold ${ROW_STATUS[row.validationStatus]?.className || ''}`}>{row.actionTaken ? ACTION_LABEL[row.actionTaken] || row.actionTaken : ROW_STATUS[row.validationStatus]?.label || row.validationStatus}</td>
                                        <td className="px-3 py-1.5 text-slate-500">{row.errorMessages.join(' ')}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5" aria-label="엑셀로 내려받기">
                <h2 className="font-bold text-slate-900">엑셀로 내려받기</h2>
                <div className="flex flex-wrap gap-2 mt-3">
                    <select aria-label="내려받을 목록" value={preset} onChange={(e) => { setPreset(e.target.value); if (e.target.value !== 'ALL_ASSETS') setFormat('csv'); }} className={field}>
                        <option value="ALL_ASSETS">전체 비품</option>
                        <option value="DISCREPANCY_ASSETS">재물조사에서 문제가 있던 비품</option>
                        <option value="UNCHECKED_ASSETS">미확인 비품</option>
                        {isAdmin && <option value="AUDIT_LOGS">변경 기록</option>}
                    </select>
                    <select aria-label="파일 형식" value={format} onChange={(e) => setFormat(e.target.value)} className={field}>
                        {preset === 'ALL_ASSETS' && <option value="xlsx">엑셀(.xlsx)</option>}
                        <option value="csv">CSV</option>
                    </select>
                    <button onClick={download} disabled={busy} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-semibold disabled:opacity-40">내려받기</button>
                </div>
            </div>
        </div>
    );
};

export default AssetDataPage;
