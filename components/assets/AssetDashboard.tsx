import React, { useState, useEffect, useCallback } from 'react';
import { User } from '../../types';
import { assetApi } from './assetApi';
import { PLAN_STATUS_LABEL, STATUS_LABEL } from './assetText';

interface Counted { name: string | null; count: number; }

interface Metrics {
    totalAssets: number;
    byOperationalStatus: Record<string, number>;
    byVerificationStatus: { VERIFIED: number; UNVERIFIED: number };
    byRoom: Counted[];
    byCategory: Counted[];
    discrepancyCount: number;
    unapprovedCount: number;
    staleOver365Days: number;
    latestPlan: { id: string; name: string; status: string; targetCount: number; processedCount: number; progress: number } | null;
    generatedAt: string;
}

const CountList: React.FC<{ title: string; rows: Counted[]; unnamed: string; total: number }> = ({ title, rows, unnamed, total }) => (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4" aria-label={title}>
        <h3 className="font-semibold text-slate-900 text-sm">{title}</h3>
        <ul className="mt-2 space-y-1.5 max-h-64 overflow-y-auto">
            {rows.map(row => (
                <li key={row.name ?? ''} className="text-sm">
                    <span className="flex justify-between text-slate-700"><span>{row.name ?? unnamed}</span><span className="font-semibold">{row.count}개</span></span>
                    <span className="block h-1.5 rounded-full bg-slate-100 overflow-hidden"><span className="block h-full bg-orange-400" style={{ width: `${Math.round((row.count / total) * 100)}%` }} /></span>
                </li>
            ))}
            {rows.length === 0 && <li className="text-sm text-slate-500">등록된 비품이 없습니다.</li>}
        </ul>
    </div>
);

const AssetDashboard: React.FC<{ currentUser: User }> = () => {
    const [metrics, setMetrics] = useState<Metrics | null>(null);
    const [error, setError] = useState('');

    const load = useCallback(async () => {
        setError('');
        try {
            setMetrics((await assetApi('/dashboard/metrics')).data);
        } catch (e: any) {
            setError(e.message);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    if (error) return <p className="text-sm text-red-600" role="alert">{error}</p>;
    if (!metrics) return <p className="text-sm text-slate-500">불러오는 중입니다…</p>;

    const cards = [
        ['전체 비품', metrics.totalAssets, '개'],
        ['다른 곳에서 발견된 기록', metrics.discrepancyCount, '건'],
        ['관리자 확인을 기다리는 조사', metrics.unapprovedCount, '건'],
        ['1년 넘게 확인하지 않은 비품', metrics.staleOver365Days, '개'],
    ] as const;
    const statuses = Object.entries(metrics.byOperationalStatus).filter(([, count]) => count > 0);

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {cards.map(([label, value, unit]) => (
                    <div key={label} className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4">
                        <p className="text-xs text-slate-500">{label}</p>
                        <p className="text-2xl font-bold text-slate-900 mt-1">{value}<span className="text-sm font-semibold text-slate-500 ml-1">{unit}</span></p>
                    </div>
                ))}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <CountList title="사무실별 비품" rows={metrics.byRoom} unnamed="사무실 미정" total={metrics.totalAssets} />
                <CountList title="분류별 비품" rows={metrics.byCategory} unnamed="분류 없음" total={metrics.totalAssets} />
                <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4" aria-label="상태별 비품">
                    <h3 className="font-semibold text-slate-900 text-sm">상태별 비품</h3>
                    <ul className="mt-2 text-sm text-slate-700 space-y-1">
                        {statuses.map(([status, count]) => <li key={status} className="flex justify-between"><span>{STATUS_LABEL[status] || '기타'}</span><span className="font-semibold">{count}개</span></li>)}
                        {statuses.length === 0 && <li className="text-slate-500">등록된 비품이 없습니다.</li>}
                    </ul>
                    <p className="mt-3 text-xs text-slate-500">최근 1년 안에 재물조사에서 확인된 비품 {metrics.byVerificationStatus.VERIFIED}개, 확인되지 않은 비품 {metrics.byVerificationStatus.UNVERIFIED}개</p>
                </div>
            </div>
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4">
                <h3 className="font-semibold text-slate-900 text-sm">가장 최근 재물조사</h3>
                {metrics.latestPlan ? (
                    <div className="mt-2 text-sm text-slate-700">
                        <p>{metrics.latestPlan.name} ({PLAN_STATUS_LABEL[metrics.latestPlan.status] || '기타'}) — 확인 {metrics.latestPlan.processedCount} / 전체 {metrics.latestPlan.targetCount} ({Math.round(metrics.latestPlan.progress)}%)</p>
                        <div className="h-2 bg-slate-100 rounded-full mt-2 overflow-hidden">
                            <div className="h-full bg-emerald-500" style={{ width: `${metrics.latestPlan.progress}%` }} />
                        </div>
                    </div>
                ) : (
                    <p className="mt-2 text-sm text-slate-500">아직 재물조사를 한 적이 없습니다.</p>
                )}
            </div>
        </div>
    );
};

export default AssetDashboard;
