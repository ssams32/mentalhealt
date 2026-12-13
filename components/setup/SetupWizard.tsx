import React, { useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { DEFAULT_REFERRAL_PATHS, DEFAULT_TEAMS, OrgTeam } from '../../services/orgConfig';
import KOREAN_REGIONS from './koreanRegions.json';

interface SetupWizardProps {
    onComplete: () => void;
}

export interface SetupFormDraft {
    orgName: string;
    orgShortName: string;
    region: string;
    teams: OrgTeam[];
    subTeamParent: string;
    subTeamsText: string;
    regionsText: string;
    pathsText: string;
}

export function createInitialSetupDraft(): SetupFormDraft {
    return {
        orgName: '',
        orgShortName: '',
        region: '',
        teams: DEFAULT_TEAMS.map(t => ({ ...t })),
        subTeamParent: '',
        subTeamsText: '',
        regionsText: '',
        pathsText: DEFAULT_REFERRAL_PATHS.join('\n'),
    };
}

export function canAdvanceSetupStep(
    step: number,
    draft: Pick<SetupFormDraft, 'orgName' | 'teams' | 'regionsText'>
): boolean {
    if (step === 0) return draft.orgName.trim().length > 0;
    if (step === 1) return draft.teams.length > 0 && draft.teams.every(t => t.name.trim().length > 0 && t.code.trim().length > 0);
    if (step === 2) return draft.regionsText.split('\n').some(s => s.trim().length > 0);
    return true;
}

const inputCls = "w-full px-4 py-3 bg-slate-100/50 border-none rounded-xl text-slate-800 placeholder-slate-400 focus:ring-2 focus:ring-blue-500/50 focus:bg-white transition-all text-sm font-bold";
const labelCls = "block text-xs font-bold text-slate-600 mb-1.5";
const btnPrimary = "px-6 py-3 bg-slate-900 text-white font-bold rounded-xl hover:bg-slate-800 transition-all text-sm disabled:opacity-50";
const btnGhost = "px-6 py-3 bg-slate-100 text-slate-600 font-bold rounded-xl hover:bg-slate-200 transition-all text-sm";

const SetupWizard: React.FC<SetupWizardProps> = ({ onComplete }) => {
    const [initialDraft] = useState(createInitialSetupDraft);
    const [step, setStep] = useState(0);
    const [orgName, setOrgName] = useState(initialDraft.orgName);
    const [orgShortName, setOrgShortName] = useState(initialDraft.orgShortName);
    const [region, setRegion] = useState(initialDraft.region);
    const [teams, setTeams] = useState<OrgTeam[]>(initialDraft.teams);
    const [subTeamParent, setSubTeamParent] = useState(initialDraft.subTeamParent);
    const [subTeamsText, setSubTeamsText] = useState(initialDraft.subTeamsText);
    const [regionsText, setRegionsText] = useState(initialDraft.regionsText);
    const [pathsText, setPathsText] = useState(initialDraft.pathsText);
    const [adminId, setAdminId] = useState('admin');
    const [adminPw, setAdminPw] = useState('');
    const [adminPw2, setAdminPw2] = useState('');
    const [adminName, setAdminName] = useState('시스템관리자');
    const [requiresBootstrapLogin, setRequiresBootstrapLogin] = useState(false);
    const [bootstrapLoginId, setBootstrapLoginId] = useState('admin');
    const [bootstrapLoginPw, setBootstrapLoginPw] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    // 🏢 전국 읍면동 자동 입력 (3단계): 시도→시군구 선택 시 읍면동 칩 표시
    const [selSido, setSelSido] = useState('');
    const [selSgg, setSelSgg] = useState('');
    const sggList: string[] = selSido && (KOREAN_REGIONS as any)[selSido] ? Object.keys((KOREAN_REGIONS as any)[selSido]) : [];
    const emdList: string[] = selSido && selSgg && (KOREAN_REGIONS as any)[selSido]?.[selSgg] ? (KOREAN_REGIONS as any)[selSido][selSgg] : [];
    const toggleEmd = (emd: string) => {
        const cur = regionsText.split('\n').map(s => s.trim()).filter(Boolean);
        const next = cur.includes(emd) ? cur.filter(x => x !== emd) : [...cur, emd];
        setRegionsText(next.join('\n'));
    };
    const addAllEmd = () => {
        const cur = regionsText.split('\n').map(s => s.trim()).filter(Boolean);
        const next = [...cur];
        for (const e of emdList) if (!next.includes(e)) next.push(e);
        setRegionsText(next.join('\n'));
    };
    // 🏢 1단계: 시군구 선택 시 기관명·약칭 자동 입력 (시/군/구 접미사 포함, 이후 직접 수정 가능)
    // selSido/selSgg 상태는 3단계와 공유되므로, 여기서 고른 시군구가 3단계 지역 기본값이 됨
    const handleSggSelectStep0 = (sgg: string) => {
        setSelSgg(sgg);
        if (sgg) {
            setOrgName(`${sgg}정신건강복지센터`);
            setOrgShortName(sgg);
            setRegion(sgg);
        }
    };

    const steps = ['기관 정보', '팀 / 부서', '지역 · 의뢰경로', '관리자 계정'];

    const updateTeam = (i: number, key: keyof OrgTeam, val: string) => {
        setTeams(prev => prev.map((t, idx) => idx === i ? { ...t, [key]: val } : t));
    };
    const addTeam = () => setTeams(prev => [...prev, { name: '', code: '' }]);
    const removeTeam = (i: number) => setTeams(prev => prev.filter((_, idx) => idx !== i));

    const canNext = (): boolean => canAdvanceSetupStep(step, { orgName, teams, regionsText });

    const handleFinish = async () => {
        setError('');
        if (!adminId.trim() || adminPw.length < 4) {
            setError('관리자 아이디와 4자 이상의 비밀번호를 입력해 주세요.');
            return;
        }
        if (adminPw !== adminPw2) {
            setError('비밀번호가 일치하지 않습니다.');
            return;
        }
        if (requiresBootstrapLogin && (!bootstrapLoginId.trim() || !bootstrapLoginPw)) {
            setError('설치 시 안내된 임시 초기 관리자 아이디와 비밀번호를 먼저 입력해 주세요.');
            return;
        }
        const setupPayload = {
            orgName: orgName.trim(),
            orgShortName: orgShortName.trim() || orgName.trim(),
            region: region.trim(),
            teams: teams.map(t => ({ name: t.name.trim(), code: t.code.trim().toUpperCase() })),
            subTeams: subTeamsText.split(',').map(s => s.trim()).filter(Boolean),
            subTeamParent: subTeamParent || '',
            regions: regionsText.split('\n').map(s => s.trim()).filter(Boolean),
            referralPaths: pathsText.split('\n').map(s => s.trim()).filter(Boolean),
            admin: { username: adminId.trim(), password: adminPw, name: adminName.trim() || '시스템관리자' },
        };
        setLoading(true);
        try {
            if (requiresBootstrapLogin) {
                await apiClient.login(bootstrapLoginId.trim(), bootstrapLoginPw);
            }
            await apiClient.completeSetup(setupPayload);
            onComplete();
        } catch (e: any) {
            const msg = String(e?.message || '');
            if (e?.status === 403 && (e?.code === 'SETUP_ADMIN_AUTH_REQUIRED' || msg.includes('이미 계정이 존재합니다'))) {
                setRequiresBootstrapLogin(true);
                setError('초기 관리자 계정이 이미 생성되어 있습니다. 설치 창에 표시된 임시 초기 비밀번호를 입력한 뒤 다시 [설정 완료]를 눌러 주세요.');
            } else {
                setError(msg || '초기 설정 중 오류가 발생했습니다.');
            }
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center ios-mesh-bg relative overflow-hidden font-sans p-4">
            <div className="w-full max-w-2xl relative z-10">
                <div className="glass rounded-[2rem] shadow-2xl p-8 md:p-10 border border-white/60">
                    <div className="text-center mb-6">
                        <h1 className="text-2xl font-extrabold tracking-tight text-slate-800 mb-1">의뢰대장 초기 설정</h1>
                        <p className="text-slate-500 text-sm">기관 정보를 등록하면 바로 사용할 수 있습니다 (최초 1회)</p>
                    </div>

                    {/* 스텝 인디케이터 */}
                    <div className="flex items-center justify-center gap-2 mb-8">
                        {steps.map((s, i) => (
                            <React.Fragment key={s}>
                                <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold ${i === step ? 'bg-slate-900 text-white' : i < step ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-400'}`}>
                                    <span>{i + 1}</span><span className="hidden sm:inline">{s}</span>
                                </div>
                                {i < steps.length - 1 && <div className="w-4 h-px bg-slate-300" />}
                            </React.Fragment>
                        ))}
                    </div>

                    {error && (
                        <div className="bg-red-50 border border-red-100 text-red-500 text-xs font-bold py-3 px-4 rounded-xl mb-4">{error}</div>
                    )}

                    {step === 0 && (
                        <div className="space-y-4">
                            {/* 시군구 선택으로 기관명 자동 입력 */}
                            <div className="bg-blue-50/60 border border-blue-100 rounded-xl p-4">
                                <label className={labelCls}>🏢 시군구 선택 (기관명 자동 입력)</label>
                                <div className="grid grid-cols-2 gap-3">
                                    <select className={inputCls} value={selSido} onChange={e => { setSelSido(e.target.value); setSelSgg(''); }}>
                                        <option value="">시도 선택</option>
                                        {Object.keys(KOREAN_REGIONS as any).map(s => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                    <select className={inputCls} value={selSgg} onChange={e => handleSggSelectStep0(e.target.value)} disabled={!selSido}>
                                        <option value="">시군구 선택</option>
                                        {sggList.map(g => <option key={g} value={g}>{g}</option>)}
                                    </select>
                                </div>
                                <p className="text-[11px] text-slate-400 font-bold mt-2">선택하면 아래 기관명·약칭이 자동으로 채워집니다. 직접 수정도 가능합니다.</p>
                            </div>
                            <div><label className={labelCls}>기관명 *</label>
                                <input className={inputCls} value={orgName} onChange={e => setOrgName(e.target.value)} placeholder="예: ○○시정신건강복지센터" autoFocus /></div>
                            <div className="grid grid-cols-2 gap-4">
                                <div><label className={labelCls}>약칭 (화면 표시용)</label>
                                    <input className={inputCls} value={orgShortName} onChange={e => setOrgShortName(e.target.value)} placeholder="예: 춘천시" /></div>
                                <div><label className={labelCls}>지역</label>
                                    <input className={inputCls} value={region} onChange={e => setRegion(e.target.value)} placeholder="예: ○○시" /></div>
                            </div>
                        </div>
                    )}

                    {step === 1 && (
                        <div className="space-y-3">
                            <p className="text-xs text-slate-500 font-bold">의뢰를 분배할 팀/부서와 의뢰번호에 쓰일 코드(영문 2자)를 입력하세요.</p>
                            {teams.map((t, i) => (
                                <div key={i} className="flex gap-2 items-center">
                                    <input className={inputCls} value={t.name} onChange={e => updateTeam(i, 'name', e.target.value)} placeholder="팀 이름" />
                                    <input className={inputCls + " max-w-[110px] uppercase"} value={t.code} onChange={e => updateTeam(i, 'code', e.target.value)} placeholder="코드" maxLength={4} />
                                    <button onClick={() => removeTeam(i)} disabled={teams.length <= 1} className="shrink-0 w-10 h-10 rounded-xl bg-red-50 text-red-400 hover:bg-red-100 font-bold disabled:opacity-30">×</button>
                                </div>
                            ))}
                            <button onClick={addTeam} className="w-full py-3 border-2 border-dashed border-slate-200 rounded-xl text-slate-400 text-sm font-bold hover:border-blue-300 hover:text-blue-500">+ 팀 추가</button>
                            <div className="pt-2 border-t border-slate-100">
                                <label className={labelCls}>세부팀 사용 (선택사항)</label>
                                <p className="text-[11px] text-slate-400 font-bold mb-2">예: 분소가 있고 그 아래 세부 분류가 필요한 경우</p>
                                <div className="flex gap-2">
                                    <select value={subTeamParent} onChange={e => setSubTeamParent(e.target.value)} className={inputCls}>
                                        <option value="">사용 안 함</option>
                                        {teams.filter(t => t.name.trim()).map(t => <option key={t.name} value={t.name.trim()}>{t.name.trim()}</option>)}
                                    </select>
                                    <input value={subTeamsText} onChange={e => setSubTeamsText(e.target.value)} placeholder="세부팀 (쉼표 구분)" className={inputCls} disabled={!subTeamParent} />
                                </div>
                            </div>
                        </div>
                    )}

                    {step === 2 && (
                        <div className="space-y-4">
                            {/* 전국 읍면동 자동 입력 */}
                            <div className="bg-blue-50/60 border border-blue-100 rounded-xl p-4">
                                <label className={labelCls}>🏢 시군구로 읍면동 자동 입력 (선택사항)</label>
                                <div className="grid grid-cols-2 gap-3 mb-3">
                                    <select className={inputCls} value={selSido} onChange={e => { setSelSido(e.target.value); setSelSgg(''); }}>
                                        <option value="">시도 선택</option>
                                        {Object.keys(KOREAN_REGIONS as any).map(s => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                    <select className={inputCls} value={selSgg} onChange={e => setSelSgg(e.target.value)} disabled={!selSido}>
                                        <option value="">시군구 선택</option>
                                        {sggList.map(g => <option key={g} value={g}>{g}</option>)}
                                    </select>
                                </div>
                                {emdList.length > 0 && (
                                    <div>
                                        <div className="flex items-center justify-between mb-2">
                                            <span className="text-xs font-bold text-slate-500">{selSgg} · {emdList.length}개 (클릭해서 추가/제외)</span>
                                            <button type="button" onClick={addAllEmd} className="text-xs font-bold text-blue-600 hover:underline">전체 추가</button>
                                        </div>
                                        <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                                            {emdList.map(e => {
                                                const active = regionsText.split('\n').map(s => s.trim()).includes(e);
                                                return (
                                                    <button key={e} type="button" onClick={() => toggleEmd(e)}
                                                        className={`px-2.5 py-1 rounded-full text-xs font-bold transition-all ${active ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 border border-slate-200 hover:border-blue-400'}`}>
                                                        {e}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div><label className={labelCls}>지역 목록 (줄바꿈으로 구분) *</label>
                                    <textarea className={inputCls + " h-48 resize-none"} value={regionsText} onChange={e => setRegionsText(e.target.value)} placeholder="시군구를 선택해 추가하거나 줄바꿈으로 직접 입력하세요" /></div>
                                <div><label className={labelCls}>의뢰경로 목록 (줄바꿈으로 구분)</label>
                                    <textarea className={inputCls + " h-48 resize-none"} value={pathsText} onChange={e => setPathsText(e.target.value)} /></div>
                            </div>
                        </div>
                    )}

                    {step === 3 && (
                        <div className="space-y-4">
                            <p className="text-xs text-slate-500 font-bold">시스템을 관리할 최초 관리자 계정을 만듭니다.</p>
                            <div><label className={labelCls}>아이디 *</label>
                                <input className={inputCls} value={adminId} onChange={e => setAdminId(e.target.value)} /></div>
                            <div className="grid grid-cols-2 gap-4">
                                <div><label className={labelCls}>비밀번호 (4자 이상) *</label>
                                    <input type="password" className={inputCls} value={adminPw} onChange={e => setAdminPw(e.target.value)} /></div>
                                <div><label className={labelCls}>비밀번호 확인 *</label>
                                    <input type="password" className={inputCls} value={adminPw2} onChange={e => setAdminPw2(e.target.value)} /></div>
                            </div>
                            <div><label className={labelCls}>이름</label>
                                <input className={inputCls} value={adminName} onChange={e => setAdminName(e.target.value)} /></div>
                            {requiresBootstrapLogin && (
                                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
                                    <p className="text-xs font-bold text-amber-800">임시 관리자 인증 확인 (설치 창에 표시된 초기 비밀번호 입력)</p>
                                    <div className="grid grid-cols-2 gap-3">
                                        <div>
                                            <label className={labelCls}>임시 관리자 아이디 *</label>
                                            <input className={inputCls} value={bootstrapLoginId} onChange={e => setBootstrapLoginId(e.target.value)} />
                                        </div>
                                        <div>
                                            <label className={labelCls}>임시 초기 비밀번호 *</label>
                                            <input type="password" className={inputCls} value={bootstrapLoginPw} onChange={e => setBootstrapLoginPw(e.target.value)} />
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    <div className="flex justify-between mt-8">
                        <button onClick={() => { setError(''); setStep(s => s - 1); }} disabled={step === 0} className={btnGhost + " disabled:opacity-30"}>이전</button>
                        {step < steps.length - 1 ? (
                            <button onClick={() => { setError(''); setStep(s => s + 1); }} disabled={!canNext()} className={btnPrimary}>다음</button>
                        ) : (
                            <button onClick={handleFinish} disabled={loading} className={btnPrimary}>{loading ? '설정 중...' : '설정 완료'}</button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default SetupWizard;
