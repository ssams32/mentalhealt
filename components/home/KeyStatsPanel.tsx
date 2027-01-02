import React, { useMemo } from 'react';
import { Referral, SuicideAttempterReferral, User } from '../../types';
import * as orgConfig from '../../services/orgConfig';
import { todayKST } from '../../utils/date';
import { ConsentCount, buildHomeKeyStats } from '../../utils/homeKeyStats';
import { canViewSuicideOverview, normalizeSuicideAccessScope } from '../../shared/suicideAccess';

const PATHS_SHOWN = 6;
const rateText = (consent: ConsentCount) => (consent.rate === null ? '-' : `${consent.rate}%`);

interface KeyStatsPanelProps {
    referrals: Referral[];
    suicideAttempters: SuicideAttempterReferral[];
    currentUser: User;
}

const KeyStatsPanel: React.FC<KeyStatsPanelProps> = ({ referrals, suicideAttempters, currentUser }) => {
    const suicideAccessScope = normalizeSuicideAccessScope(
        typeof orgConfig.getOrgConfig === 'function' ? orgConfig.getOrgConfig()?.suicideAccessScope : undefined,
    );
    const showSuicideOverview = canViewSuicideOverview(currentUser, suicideAccessScope);
    const teams = typeof orgConfig.getTeams === 'function' ? orgConfig.getTeams() : [];
    const stats = useMemo(() => buildHomeKeyStats({ referrals, suicideAttempters, teams, today: todayKST() }), [referrals, suicideAttempters, teams]);
    const paths = stats.referrals.byPath.slice(0, PATHS_SHOWN);
    const otherPaths = stats.referrals.byPath.slice(PATHS_SHOWN).reduce((sum, row) => sum + row.count, 0);
    const largestPath = Math.max(1, ...paths.map(row => row.count));
    const card = 'bg-white rounded-lg border border-slate-200 p-5';
    const heading = 'text-sm font-semibold text-slate-900';
    const cell = 'pl-2 pr-0 py-2 text-right font-medium text-slate-600 tabular-nums';

    return (
        <section aria-label="주요 통계" className="space-y-3">
            <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="text-base font-semibold text-slate-900">주요 통계</h3>
                <span className="text-xs font-normal text-slate-500 tabular-nums">
                    {stats.year}년 {stats.month}월 기준, {showSuicideOverview ? '의뢰일과 자살시도자 접수일로 집계' : '의뢰일로 집계'}
                </span>
            </div>
            <div className={`grid grid-cols-1 ${showSuicideOverview ? 'lg:grid-cols-3' : 'lg:grid-cols-2'} gap-4`}>
                <section className={card} aria-label="팀별 현황">
                    <h4 className={heading}>팀별 현황</h4>
                    <table className="w-full text-xs mt-3">
                        <thead>
                            <tr className="text-slate-500">
                                <th className="pl-0 pr-2 py-2 text-left font-medium">팀</th>
                                <th className="pl-2 pr-0 py-2 text-right font-medium">진행 중</th>
                                <th className="pl-2 pr-0 py-2 text-right font-medium">종결</th>
                                <th className="pl-2 pr-0 py-2 text-right font-medium">이번 달</th>
                                <th className="pl-2 pr-0 py-2 text-right font-medium">올해</th>
                            </tr>
                        </thead>
                        <tbody>
                            {stats.teams.map(team => (
                                <tr key={team.team} className="border-t border-slate-100">
                                    <td className="pl-0 pr-2 py-2 font-semibold text-slate-800">{team.team}</td>
                                    <td className="pl-2 pr-0 py-2 text-right font-bold text-teal-700 tabular-nums">{team.ongoing}</td>
                                    <td className={cell}>{team.closed}</td>
                                    <td className={cell}>{team.thisMonth}</td>
                                    <td className={cell}>{team.thisYear}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>

                <section className={card} aria-label="의뢰 현황">
                    <h4 className={heading}>의뢰 현황</h4>
                    <div className="flex gap-6 mt-3">
                        <div><p className="text-xs font-medium text-slate-500">올해</p><p className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{stats.referrals.thisYear}<span className="text-xs font-medium text-slate-400 ml-1">건</span></p></div>
                        <div><p className="text-xs font-medium text-slate-500">이번 달</p><p className="text-2xl font-bold text-teal-700 tabular-nums mt-1">{stats.referrals.thisMonth}<span className="text-xs font-medium text-slate-400 ml-1">건</span></p></div>
                    </div>
                    <p className="text-xs font-medium text-slate-500 mt-4 mb-2">올해 의뢰 경로</p>
                    <ul className="space-y-2">
                        {paths.map((row, index) => {
                            const isPrimary = index === 0 && row.count > 0;
                            return (
                                <li key={row.path} className="flex items-center gap-2 text-xs">
                                    <span className={`w-32 shrink-0 truncate ${isPrimary ? 'font-semibold text-slate-900' : 'font-normal text-slate-600'}`}>{row.path}</span>
                                    <span className="flex-1 h-2 rounded bg-slate-100 overflow-hidden">
                                        <span
                                            className={`block h-full rounded ${isPrimary ? 'bg-teal-700' : 'bg-slate-300'}`}
                                            style={{ width: `${(row.count / largestPath) * 100}%` }}
                                        />
                                    </span>
                                    <span className={`w-8 text-right tabular-nums ${isPrimary ? 'font-bold text-teal-700' : 'font-medium text-slate-600'}`}>{row.count}</span>
                                </li>
                            );
                        })}
                        {otherPaths > 0 && <li className="text-xs font-normal text-slate-500">그 밖의 경로 {otherPaths}건</li>}
                        {paths.length === 0 && <li className="text-xs font-normal text-slate-500">올해 의뢰가 없습니다.</li>}
                    </ul>
                </section>

                {showSuicideOverview && (
                    <section className={card} aria-label="자살시도자 개인정보 동의율">
                        <h4 className={heading}>자살시도자 개인정보 동의율</h4>
                        <div className="flex items-end gap-3 mt-3">
                            <p className="text-3xl font-bold text-teal-700 tabular-nums">{rateText(stats.consent.year)}</p>
                            <p className="text-xs font-normal text-slate-500 pb-1 tabular-nums">올해 의뢰 {stats.consent.year.referred}명 중 동의 {stats.consent.year.consented}명</p>
                        </div>
                        <div className="h-2 rounded bg-slate-100 overflow-hidden mt-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={stats.consent.year.rate ?? 0}>
                            <div className="h-full rounded bg-teal-700" style={{ width: `${stats.consent.year.rate ?? 0}%` }} />
                        </div>
                        <p className="text-xs font-normal text-slate-600 mt-4 tabular-nums">이번 달 <span className="font-bold text-slate-900">{rateText(stats.consent.month)}</span> <span className="text-slate-500">(의뢰 {stats.consent.month.referred}명, 동의 {stats.consent.month.consented}명)</span></p>
                        <p className="text-xs text-slate-500 mt-1">처리 상태가 "서비스동의"인 사람을 동의자로 셉니다.</p>
                    </section>
                )}
            </div>
        </section>
    );
};

export default KeyStatsPanel;
