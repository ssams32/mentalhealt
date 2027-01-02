import { CodeIcon, FileSpreadsheetIcon, FolderOpenIcon, HardDriveIcon } from 'lucide-react';
import React, { useEffect, useState } from "react";
import { Referral, SuicideAttempterReferral, Page, User } from "../../types";
import PageContainer from "../layout/PageContainer";
import StatCard from "../common/StatCard";
import { REFERRAL_EXCEL_HEADERS, SA_EXCEL_HEADERS } from "../../constants";
import { getAnonymizeDestroyedSuicide } from "../../services/orgConfig";
import { maskDestroyedSuicideRecordForExport } from "../../shared/suicideAccess";
import { sanitizeExcelRows, sanitizeWorksheetStrings, latestNoteContent } from "../../utils/excelSanitize";
import { toKSTDateString } from "../../utils/date";
import { apiClient } from "../../services/apiClient";
import {
  isSummaryReferral,
  isSummarySuicideReferral,
  normalizeFullReferral,
  normalizeFullSuicideReferral,
} from "../../utils/clientIdentity";

import * as XLSX from 'xlsx';

interface DataManagementPageProps {
  referrals: Referral[];
  suicideAttempterReferrals: SuicideAttempterReferral[];
  activePage: Page;
  currentUser?: User | null;
  onEnsureFullReferrals?: () => Promise<Referral[]>;
  onEnsureFullSuicideAttempters?: () => Promise<SuicideAttempterReferral[]>;
}

interface BackupTargetInfo {
  id: number;
  name: string;
  path: string;
  hostPath: string | null;
  available: boolean;
  writable: boolean;
  freeBytes: number | null;
  reason: string | null;
}

interface BackupSettingsInfo {
  activeTargetId: number | null;
  autoEnabled: boolean;
  autoTime: string; // 하위 호환용 (첫 번째 시간)
  autoTimes: string[]; // 새 형식: 시간 배열
  retentionCount: number; // 0 = 무제한
  lastRunAt: string | null;
  lastRunTargetId: number | null;
  lastRunResult: string | null;
  lastRunError: string | null;
}

interface BackupRunStatusInfo {
  state: "idle" | "running" | "done" | "error";
  startedAt: string | null;
  finishedAt: string | null;
  targetId: number | null;
  copiedFiles: number;
  copiedBytes: number;
  error: string | null;
}

export function buildJsonExportPayload({
  isSA,
  referrals,
  suicideAttempterReferrals,
  anonymizeDestroyed,
}: {
  isSA: boolean;
  referrals: Referral[];
  suicideAttempterReferrals: SuicideAttempterReferral[];
  anonymizeDestroyed: boolean;
}): Referral[] | SuicideAttempterReferral[] {
  if (!isSA) return referrals;
  return suicideAttempterReferrals.map((row) =>
    maskDestroyedSuicideRecordForExport(row, anonymizeDestroyed),
  );
}

const DataManagementPage: React.FC<DataManagementPageProps> = ({
  referrals,
  suicideAttempterReferrals,
  activePage,
  currentUser,
  onEnsureFullReferrals,
  onEnsureFullSuicideAttempters,
}) => {
  const isAdmin = currentUser?.role === "admin";
  // 저장 경로 정보는 서버(/api/health/storage) 응답값을 그대로 표시한다. 경로를 프론트에 하드코딩하지 않는다.
  const [storagePaths, setStoragePaths] = useState<{
    dataDir: string;
    backupDir: string;
    attachmentsDir: string;
  } | null>(null);
  const [storagePathsFailed, setStoragePathsFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/health/storage", {
          credentials: "include",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!cancelled && data && data.success) {
          setStoragePaths({
            dataDir: data.dataDir || "",
            backupDir: data.backupDir || "",
            attachmentsDir: data.attachmentsDir || "",
          });
        } else if (!cancelled) {
          setStoragePathsFailed(true);
        }
      } catch (e) {
        if (!cancelled) setStoragePathsFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 백업 대상 지정/실행: 대상 목록·설정은 전부 서버(/api/backup/*) 응답값으로만 표시한다. 경로를 프론트에 하드코딩하지 않는다.
  const [backupTargets, setBackupTargets] = useState<BackupTargetInfo[] | null>(
    null,
  );
  const [backupSettings, setBackupSettings] =
    useState<BackupSettingsInfo | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState<number | null>(null);
  const [backupAutoEnabled, setBackupAutoEnabled] = useState(false);
  const [backupAutoTime, setBackupAutoTime] = useState("02:00");
  const [backupAutoTimes, setBackupAutoTimes] = useState<string[]>(["02:00"]);
  const [backupRetentionCount, setBackupRetentionCount] = useState(30);
  const [runStatus, setRunStatus] = useState<BackupRunStatusInfo | null>(null);
  const [backupBusy, setBackupBusy] = useState<"save" | "run" | null>(null);
  const [backupMessage, setBackupMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const pollingRef = React.useRef(false);

  const applyBackupSettings = (s: BackupSettingsInfo) => {
    setBackupSettings(s);
    setSelectedTargetId(s.activeTargetId);
    setBackupAutoEnabled(!!s.autoEnabled);
    setBackupAutoTime(s.autoTime || "02:00");
    setBackupAutoTimes(s.autoTimes || [s.autoTime || "02:00"]);
    setBackupRetentionCount(s.retentionCount ?? 30);
  };

  const pollRunStatus = async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    try {
      for (let i = 0; i < 90; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const res = await fetch("/api/backup/status", {
          credentials: "include",
        });
        if (!res.ok) break;
        const data = await res.json();
        if (!data || !data.success) break;
        setRunStatus(data.status);
        if (data.status.state === "done" || data.status.state === "error") {
          const sRes = await fetch("/api/backup/settings", {
            credentials: "include",
          });
          if (sRes.ok) {
            const sData = await sRes.json();
            if (sData && sData.success) applyBackupSettings(sData.settings);
          }
          // 대상 여유공간 등 상태도 새로고침
          const tRes = await fetch("/api/backup/targets", {
            credentials: "include",
          });
          if (tRes.ok) {
            const tData = await tRes.json();
            if (tData && tData.success) setBackupTargets(tData.targets || []);
          }
          break;
        }
      }
    } catch (e) {
      // 폴링 실패는 조용히 종료 (다음 새로고침에서 상태 확인 가능)
    } finally {
      pollingRef.current = false;
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [tRes, sRes, stRes] = await Promise.all([
          fetch("/api/backup/targets", { credentials: "include" }),
          fetch("/api/backup/settings", { credentials: "include" }),
          fetch("/api/backup/status", { credentials: "include" }),
        ]);
        if (cancelled) return;
        if (tRes.ok) {
          const d = await tRes.json();
          if (d && d.success) setBackupTargets(d.targets || []);
        }
        if (sRes.ok) {
          const d = await sRes.json();
          if (d && d.success) applyBackupSettings(d.settings);
        }
        if (stRes.ok) {
          const d = await stRes.json();
          if (d && d.success) {
            setRunStatus(d.status);
            if (d.status.state === "running") pollRunStatus();
          }
        }
      } catch (e) {
        // 대상 미구성/권한 없음이면 블록 자체를 숨긴다
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveBackupSettings = async (): Promise<boolean> => {
    setBackupBusy("save");
    setBackupMessage(null);
    try {
      const res = await fetch("/api/backup/settings", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          activeTargetId: selectedTargetId,
          autoEnabled: backupAutoEnabled,
          autoTime: backupAutoTime,
          autoTimes: backupAutoTimes,
          retentionCount: Number(backupRetentionCount),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.success)
        throw new Error((data && data.error) || `HTTP ${res.status}`);
      applyBackupSettings(data.settings);
      setBackupMessage({ type: "success", text: "백업 설정을 저장했습니다." });
      return true;
    } catch (e: any) {
      setBackupMessage({
        type: "error",
        text: e.message || "설정 저장에 실패했습니다.",
      });
      return false;
    } finally {
      setBackupBusy(null);
    }
  };

  const runBackupNow = async () => {
    // 현재 폼 값으로 먼저 저장한 뒤 실행한다 (선택만 바꾸고 저장 안 한 경우에도 의도대로 동작).
    const saved = await saveBackupSettings();
    if (!saved) return;
    setBackupBusy("run");
    setBackupMessage(null);
    try {
      const res = await fetch("/api/backup/run", {
        method: "POST",
        credentials: "include",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.success)
        throw new Error((data && data.error) || `HTTP ${res.status}`);
      setRunStatus((prev) =>
        prev
          ? { ...prev, state: "running", error: null }
          : {
              state: "running",
              startedAt: new Date().toISOString(),
              finishedAt: null,
              targetId: selectedTargetId,
              copiedFiles: 0,
              copiedBytes: 0,
              error: null,
            },
      );
      setBackupMessage({
        type: "success",
        text: "백업을 시작했습니다. 완료될 때까지 이 화면에서 상태를 확인할 수 있습니다.",
      });
      pollRunStatus();
    } catch (e: any) {
      setBackupMessage({
        type: "error",
        text: e.message || "백업 실행에 실패했습니다.",
      });
    } finally {
      setBackupBusy(null);
    }
  };

  const formatFreeSpace = (bytes: number | null) =>
    bytes === null || bytes === undefined
      ? "알 수 없음"
      : `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  const formatDateTime = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString("ko-KR") : "-";
  const backupTargetName = (id: number | null) => {
    if (id === null || id === undefined) return "-";
    const found = (backupTargets || []).find((t) => t.id === id);
    return found ? found.name : `대상 ${id}`;
  };

  const downloadFile = (data: Blob, fileName: string) => {
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const resolveFullReferralsForExport = async (): Promise<Referral[]> => {
    if (!referrals.some(isSummaryReferral)) {
      return referrals;
    }
    if (onEnsureFullReferrals) {
      return onEnsureFullReferrals();
    }
    return (await apiClient.getReferrals()).map(normalizeFullReferral);
  };

  const resolveFullSuicideAttemptersForExport = async (): Promise<SuicideAttempterReferral[]> => {
    if (!suicideAttempterReferrals.some(isSummarySuicideReferral)) {
      return suicideAttempterReferrals;
    }
    if (onEnsureFullSuicideAttempters) {
      return onEnsureFullSuicideAttempters();
    }
    return (await apiClient.getSuicideAttempters()).map(normalizeFullSuicideReferral);
  };

  const handleDownloadExcel = async (isSA: boolean) => {
    if (!isAdmin) return;
    const anonymizeDestroyed = getAnonymizeDestroyedSuicide();
    const resolvedReferrals = isSA ? referrals : await resolveFullReferralsForExport();
    const resolvedSuicideAttempters = isSA ? await resolveFullSuicideAttemptersForExport() : suicideAttempterReferrals;
    const dataToExport = isSA
      ? resolvedSuicideAttempters.map((row) =>
          maskDestroyedSuicideRecordForExport(row, anonymizeDestroyed)
        )
      : resolvedReferrals;
    const fileName = isSA ? "자살시도자_의뢰대장.xlsx" : "일반_의뢰대장.xlsx";
    const headers = isSA ? SA_EXCEL_HEADERS : REFERRAL_EXCEL_HEADERS;

    const processedData = dataToExport.map((row) => {
      const newRow: { [key: string]: any } = {};
      Object.keys(headers).forEach((key) => {
        const header = (headers as any)[key];
        let value = (row as any)[key];

        if (isSA) {
          const saRow = row as SuicideAttempterReferral;
          if (key === "notes") {
            value = Array.isArray(saRow.notes) && saRow.notes.length > 0
              ? latestNoteContent(saRow.notes)
              : (saRow.latestNote || "");
          } else if (key === "attachments") {
            value = Array.isArray(saRow.attachments) && saRow.attachments.length > 0
              ? saRow.attachments.length
              : (saRow.attachmentCount ?? 0);
          } else if (key === "disposalProofMethods") {
            value = Array.isArray(saRow.disposalProofMethods)
              ? saRow.disposalProofMethods.join(", ")
              : "";
          }
        } else {
          const rRow = row as Referral;
          if (key === "attachments") {
            value = Array.isArray(rRow.attachments)
              ? rRow.attachments.length
              : 0;
          } else if (key === "notes") {
            value = Array.isArray(rRow.notes) && rRow.notes.length > 0
              ? latestNoteContent(rRow.notes)
              : (rRow.latestNote || "");
          } else if (key === "officialDoc") {
            value = rRow.officialDoc?.name || "";
          }
        }

        if (typeof value === "boolean") {
          value = value ? "Y" : "N";
        } else if (value instanceof Date) {
          value = toKSTDateString(value);
        }
        newRow[header] = value === undefined || value === null ? "" : value;
      });
      return newRow;
    });

    const worksheet = XLSX.utils.json_to_sheet(sanitizeExcelRows(processedData));
    sanitizeWorksheetStrings(worksheet as any);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Data");
    const excelBuffer = XLSX.write(workbook, {
      bookType: "xlsx",
      type: "array",
    });
    const data = new Blob([excelBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheet.sheet;charset=UTF-8",
    });
    downloadFile(data, fileName);
    try {
      await apiClient.logActivity(
        "데이터 관리",
        isSA ? "자살시도자 전체 엑셀 다운로드" : "일반의뢰 전체 엑셀 다운로드",
        `${fileName} (${dataToExport.length}건)`
      );
    } catch (err) {
      console.warn("감사 로그 전송 실패:", err);
    }
  };

  const handleDownloadJson = async (isSA: boolean) => {
    if (!isAdmin) return;
    const anonymizeDestroyed = getAnonymizeDestroyedSuicide();
    const resolvedReferrals = isSA ? referrals : await resolveFullReferralsForExport();
    const resolvedSuicideAttempters = isSA ? await resolveFullSuicideAttemptersForExport() : suicideAttempterReferrals;
    const dataToExport = buildJsonExportPayload({
      isSA,
      referrals: resolvedReferrals,
      suicideAttempterReferrals: resolvedSuicideAttempters,
      anonymizeDestroyed,
    });
    const fileName = isSA ? "suicide_attempters.json" : "referrals.json";
    const data = new Blob([JSON.stringify(dataToExport, null, 2)], {
      type: "application/json",
    });
    downloadFile(data, fileName);
    try {
      await apiClient.logActivity(
        "데이터 관리",
        isSA ? "자살시도자 전체 JSON 백업" : "일반의뢰 전체 JSON 백업",
        `${fileName} (${dataToExport.length}건)`
      );
    } catch (err) {
      console.warn("감사 로그 전송 실패:", err);
    }
  };

  if (!isAdmin) {
    return (
      <PageContainer
        title="데이터 관리"
        subtitle="시스템 데이터 백업 및 엑셀 다운로드"
      >
        <section className="bg-white p-8 rounded-lg border border-slate-200 text-center">
          <h2 className="text-base font-bold text-slate-900 mb-2">
            관리자 전용 화면입니다
          </h2>
          <p className="text-slate-500 text-sm">
            전체 의뢰·자살시도자 일괄 데이터 반출 및 백업 관리는 관리자 계정만 수행할 수 있습니다.
          </p>
        </section>
      </PageContainer>
    );
  }

  return (
    <PageContainer
      title="데이터 관리"
      subtitle="시스템 데이터 백업 및 엑셀 다운로드"
    >
      <section className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">데이터 요약</h2>
          <span className="text-xs text-slate-500">현재 대장 적재 건수</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
          <StatCard
            title="총 의뢰"
            value={referrals.length}
            color="bg-teal-700"
          />
          <StatCard
            title="자살시도자"
            value={suicideAttempterReferrals.length}
            color="bg-slate-400"
          />
        </div>
      </section>

      <section className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">데이터 반출 및 백업 파일 생성</h2>
          <span className="text-xs text-slate-500">관리자 감사 로그 자동 기록</span>
        </div>
        <div className="divide-y divide-slate-200">
          <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="text-slate-600 mt-1 shrink-0">
                <FileSpreadsheetIcon className="w-4 h-4" />
              </span>
              <div>
                <h3 className="text-sm font-bold text-slate-900">일반의뢰 엑셀</h3>
                <p className="text-xs text-slate-500 mt-1">
                  일반 의뢰 목록을 엑셀 파일(.xlsx)로 다운로드합니다.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleDownloadExcel(false)}
              className="px-4 py-2 bg-teal-700 text-white rounded text-xs font-semibold hover:bg-teal-800 transition-colors shrink-0"
            >
              다운로드 시작
            </button>
          </div>

          <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="text-slate-600 mt-1 shrink-0">
                <FileSpreadsheetIcon className="w-4 h-4" />
              </span>
              <div>
                <h3 className="text-sm font-bold text-slate-900">자살시도자 엑셀</h3>
                <p className="text-xs text-slate-500 mt-1">
                  자살시도자 목록을 엑셀 파일(.xlsx)로 다운로드합니다.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleDownloadExcel(true)}
              className="px-4 py-2 bg-white border border-slate-300 text-slate-800 rounded text-xs font-semibold hover:bg-slate-50 transition-colors shrink-0"
            >
              다운로드 시작
            </button>
          </div>

          <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="text-slate-600 mt-1 shrink-0">
                <CodeIcon className="w-4 h-4" />
              </span>
              <div>
                <h3 className="text-sm font-bold text-slate-900">일반의뢰 JSON 백업</h3>
                <p className="text-xs text-slate-500 mt-1">
                  일반 의뢰 데이터를 JSON 형식으로 백업합니다.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleDownloadJson(false)}
              className="px-4 py-2 bg-white border border-slate-300 text-slate-800 rounded text-xs font-semibold hover:bg-slate-50 transition-colors shrink-0"
            >
              백업 파일 생성
            </button>
          </div>

          <div className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="text-slate-600 mt-1 shrink-0">
                <CodeIcon className="w-4 h-4" />
              </span>
              <div>
                <h3 className="text-sm font-bold text-slate-900">자살시도자 JSON 백업</h3>
                <p className="text-xs text-slate-500 mt-1">
                  자살시도자 데이터를 JSON 형식으로 백업합니다.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleDownloadJson(true)}
              className="px-4 py-2 bg-white border border-slate-300 text-slate-800 rounded text-xs font-semibold hover:bg-slate-50 transition-colors shrink-0"
            >
              백업 파일 생성
            </button>
          </div>
        </div>
      </section>

      <section className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex items-center gap-2 text-slate-800">
          <FolderOpenIcon className="w-4 h-4" />
          <h2 className="text-sm font-bold text-slate-900">서버 저장 경로</h2>
          <span className="text-xs text-slate-500 ml-auto">서버 응답 실제 저장 위치</span>
        </div>
        <div className="p-5">
          {storagePaths ? (
            <dl className="divide-y divide-slate-200 border border-slate-200 rounded">
              <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <dt className="text-xs font-bold text-slate-600 sm:w-32 shrink-0">
                  백업 경로
                </dt>
                <dd className="text-xs font-medium text-slate-800 tabular-nums break-all">
                  {storagePaths.backupDir}
                </dd>
              </div>
              <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <dt className="text-xs font-bold text-slate-600 sm:w-32 shrink-0">
                  데이터 경로
                </dt>
                <dd className="text-xs font-medium text-slate-800 tabular-nums break-all">
                  {storagePaths.dataDir}
                </dd>
              </div>
              <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <dt className="text-xs font-bold text-slate-600 sm:w-32 shrink-0">
                  첨부파일 경로
                </dt>
                <dd className="text-xs font-medium text-slate-800 tabular-nums break-all">
                  {storagePaths.attachmentsDir}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-slate-500 text-xs">
              {storagePathsFailed
                ? "서버에서 경로 정보를 불러오지 못했습니다. 서버 연결 상태를 확인해 주세요."
                : "경로 정보를 불러오는 중입니다."}
            </p>
          )}
        </div>
      </section>

      {backupTargets && backupTargets.length > 0 && (
        <section className="bg-white rounded-lg border border-slate-200 overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex items-center gap-2 text-slate-800">
            <HardDriveIcon className="w-4 h-4" />
            <h2 className="text-sm font-bold text-slate-900">백업 대상 지정</h2>
            <span className="text-xs text-slate-500 ml-auto">
              연결된 저장소로 데이터 스냅샷 복사
            </span>
          </div>

          <div className="p-5 space-y-4">
            <div className="divide-y divide-slate-200 border border-slate-200 rounded">
              <label className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-slate-50">
                <input
                  type="radio"
                  name="backup-target"
                  checked={selectedTargetId === null}
                  onChange={() => setSelectedTargetId(null)}
                  className="w-4 h-4 accent-teal-700"
                />
                <span className="text-xs font-bold text-slate-700">
                  지정 안 함
                </span>
              </label>
              {backupTargets.map((t) => (
                <label
                  key={t.id}
                  className={`flex items-start gap-3 px-4 py-3 cursor-pointer hover:bg-slate-50 ${
                    selectedTargetId === t.id ? "bg-teal-50/40 border-l-4 border-l-teal-700" : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="backup-target"
                    checked={selectedTargetId === t.id}
                    onChange={() => setSelectedTargetId(t.id)}
                    className="w-4 h-4 mt-1 accent-teal-700"
                  />
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-slate-900">
                        {t.name}
                      </span>
                      {t.available ? (
                        <span className="text-[11px] font-semibold px-2 py-1 rounded bg-teal-50 text-teal-800 border border-teal-200">
                          사용 가능
                        </span>
                      ) : (
                        <span className="text-[11px] font-semibold px-2 py-1 rounded bg-rose-50 text-rose-700 border border-rose-200">
                          사용 불가
                        </span>
                      )}
                    </span>
                    <span className="block text-xs text-slate-600 tabular-nums mt-1 break-all">
                      {t.hostPath || t.path}
                    </span>
                    <span className="block text-xs text-slate-500 tabular-nums mt-1">
                      여유 공간: {formatFreeSpace(t.freeBytes)}
                    </span>
                    {!t.available && t.reason && (
                      <span className="block text-xs font-semibold text-rose-600 mt-1">
                        {t.reason}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border border-slate-200 rounded">
              <label className="flex items-center gap-3 p-4 cursor-pointer">
                <input
                  type="checkbox"
                  checked={backupAutoEnabled}
                  onChange={(e) => setBackupAutoEnabled(e.target.checked)}
                  className="w-4 h-4 accent-teal-700"
                />
                <span className="text-xs font-bold text-slate-800">
                  자동 백업 사용
                </span>
              </label>
              <div className="p-4">
                <label className="block text-xs font-bold text-slate-600 mb-2">
                  자동 백업 시각 (최대 5개)
                </label>
                <div className="space-y-2">
                  {backupAutoTimes.map((time, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <input
                        type="time"
                        value={time}
                        onChange={(e) => {
                          const newTimes = [...backupAutoTimes];
                          newTimes[index] = e.target.value;
                          setBackupAutoTimes(newTimes);
                        }}
                        className="flex-1 bg-white border border-slate-300 rounded px-3 py-2 text-xs font-semibold text-slate-800 tabular-nums"
                      />
                      {backupAutoTimes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            const newTimes = [...backupAutoTimes];
                            newTimes.splice(index, 1);
                            setBackupAutoTimes(newTimes);
                          }}
                          className="w-8 h-8 bg-white border border-rose-200 text-rose-700 rounded hover:bg-rose-50 transition-colors text-xs font-bold"
                        >
                          삭제
                        </button>
                      )}
                    </div>
                  ))}
                  {backupAutoTimes.length < 5 && (
                    <button
                      type="button"
                      onClick={() =>
                        setBackupAutoTimes([...backupAutoTimes, "02:00"])
                      }
                      className="w-full py-2 bg-slate-100 text-slate-700 border border-slate-200 rounded hover:bg-slate-200 transition-colors text-xs font-semibold"
                    >
                      시간 추가
                    </button>
                  )}
                </div>
              </div>
              <div className="p-4">
                <label className="block text-xs font-bold text-slate-600 mb-2">
                  보관 개수 (0~365, 0=무제한)
                </label>
                <input
                  type="number"
                  min={0}
                  max={365}
                  value={backupRetentionCount}
                  onChange={(e) =>
                    setBackupRetentionCount(Number(e.target.value))
                  }
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs font-semibold text-slate-800 tabular-nums"
                />
                {backupRetentionCount === 0 && (
                  <p className="text-xs text-teal-800 mt-2 font-medium">
                    무제한 보관 모드: 스냅샷이 삭제되지 않습니다.
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row justify-end gap-2">
              <button
                type="button"
                onClick={saveBackupSettings}
                disabled={backupBusy !== null}
                className="px-4 py-2 bg-white border border-slate-300 text-slate-800 rounded text-xs font-semibold hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                {backupBusy === "save" ? "저장 중..." : "설정 저장"}
              </button>
              <button
                type="button"
                onClick={runBackupNow}
                disabled={
                  backupBusy !== null ||
                  runStatus?.state === "running" ||
                  selectedTargetId === null
                }
                className="px-4 py-2 bg-teal-700 text-white rounded text-xs font-semibold hover:bg-teal-800 transition-colors disabled:opacity-50"
              >
                {runStatus?.state === "running" ? "백업 실행 중..." : "지금 백업"}
              </button>
            </div>

            {backupMessage && (
              <p
                className={`text-xs font-semibold rounded px-3 py-2 border ${
                  backupMessage.type === "success"
                    ? "bg-teal-50 text-teal-800 border-teal-200"
                    : "bg-rose-50 text-rose-700 border-rose-200"
                }`}
              >
                {backupMessage.text}
              </p>
            )}

            {runStatus && runStatus.state !== "idle" && (
              <div className="text-xs rounded px-3 py-2 bg-slate-50 border border-slate-200">
                {runStatus.state === "running" && (
                  <p className="font-semibold text-slate-700 tabular-nums">
                    백업 실행 중입니다. 시작: {formatDateTime(runStatus.startedAt)}
                  </p>
                )}
                {runStatus.state === "done" && (
                  <p className="font-semibold text-teal-800 tabular-nums">
                    백업 완료: 파일 {runStatus.copiedFiles}개 ·{" "}
                    {(runStatus.copiedBytes / 1024 / 1024).toFixed(1)} MB 복사됨 (
                    {formatDateTime(runStatus.finishedAt)})
                  </p>
                )}
                {runStatus.state === "error" && (
                  <p className="font-semibold text-rose-700 tabular-nums">
                    백업 실패: {runStatus.error || "알 수 없는 오류"} (
                    {formatDateTime(runStatus.finishedAt)})
                  </p>
                )}
              </div>
            )}

            {backupSettings && backupSettings.lastRunAt && (
              <dl className="text-xs space-y-1 pt-2 border-t border-slate-200">
                <div className="flex gap-2">
                  <dt className="font-bold text-slate-500 w-24 shrink-0">
                    마지막 실행
                  </dt>
                  <dd className="text-slate-800 font-semibold tabular-nums">
                    {formatDateTime(backupSettings.lastRunAt)} ·{" "}
                    {backupTargetName(backupSettings.lastRunTargetId)} ·{" "}
                    {backupSettings.lastRunResult === "success" ? "성공" : "실패"}
                  </dd>
                </div>
                {backupSettings.lastRunResult !== "success" &&
                  backupSettings.lastRunError && (
                    <div className="flex gap-2">
                      <dt className="font-bold text-slate-500 w-24 shrink-0">
                        실패 사유
                      </dt>
                      <dd className="text-rose-600 font-semibold">
                        {backupSettings.lastRunError}
                      </dd>
                    </div>
                  )}
              </dl>
            )}
          </div>
        </section>
      )}
    </PageContainer>
  );
};

export default DataManagementPage;
