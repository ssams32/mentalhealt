import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { User } from '../../types';
import { todayKST } from '../../utils/date';
import { SoftwareInstall, SoftwareLicense, SoftwarePc, softwareAlerts } from '../../utils/softwareView';
import { softwareApi } from './assetApi';
import SoftwareLicensePanel from './SoftwareLicensePanel';
import SoftwarePcPanel from './SoftwarePcPanel';

type View = 'pcs' | 'licenses';
const VIEWS: Array<[View, string]> = [['pcs', 'PC 대장'], ['licenses', '소프트웨어 대장']];
const namesOf = (rows: Array<{ name: string }>) => rows.map(row => row.name).join(', ');

const SoftwarePage: React.FC<{ currentUser: User }> = ({ currentUser }) => {
    const [licenses, setLicenses] = useState<SoftwareLicense[]>([]);
    const [pcs, setPcs] = useState<SoftwarePc[]>([]);
    const [installs, setInstalls] = useState<SoftwareInstall[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [view, setView] = useState<View>('pcs');
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const isAdmin = currentUser.role === 'admin';
    const canWrite = isAdmin || currentUser.role === 'manager';
    const today = todayKST();

    const load = useCallback(async () => {
        const [licenseList, pcList, installList] = await Promise.all([softwareApi('/licenses'), softwareApi('/pcs'), softwareApi('/installs')]);
        setLicenses(licenseList.data);
        setPcs(pcList.data);
        setInstalls(installList.data);
        setLoaded(true);
    }, []);

    useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

    const run = async (action: () => Promise<string>) => {
        setError(''); setMessage('');
        try {
            const done = await action();
            await load();
            setMessage(done);
        } catch (e: any) {
            setError(e.message);
        }
    };

    const alerts = softwareAlerts(pcs, licenses, installs, today);
    const warnings = [
        alerts.expired.length ? `만료된 소프트웨어 ${alerts.expired.length}개: ${namesOf(alerts.expired)}` : '',
        alerts.expiringSoon.length ? `30일 안에 만료 ${alerts.expiringSoon.length}개: ${namesOf(alerts.expiringSoon)}` : '',
        alerts.overInstalled.length ? `보유 수량보다 많이 설치 ${alerts.overInstalled.length}개: ${namesOf(alerts.overInstalled)}` : '',
        alerts.pcsWithoutAntivirus.length ? `백신 설치 기록이 없는 PC ${alerts.pcsWithoutAntivirus.length}대: ${namesOf(alerts.pcsWithoutAntivirus)}` : '',
    ].filter(Boolean);

    return (
        <div className="space-y-4">
            <div>
                <h2 className="font-bold text-slate-900">PC·소프트웨어</h2>
                <p className="text-sm text-slate-500 mt-1">센터 PC의 사양과, 보유한 소프트웨어(운영체제·백신·한글·MS 오피스 등)가 어느 PC에 깔려 있는지 관리합니다.</p>
            </div>
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            {message && <p className="text-sm text-green-700" role="status">{message}</p>}

            {loaded && (pcs.length > 0 || licenses.length > 0) && (
                <div className={`rounded-2xl border p-3 ${warnings.length ? 'bg-amber-50 border-amber-200' : 'bg-emerald-50 border-emerald-200'}`} aria-label="확인이 필요한 것">
                    {warnings.length === 0 && <p className="flex items-center gap-2 text-sm font-bold text-emerald-800"><CheckCircle2 size={16} />지금 확인이 필요한 것이 없습니다.</p>}
                    <ul className="space-y-1">
                        {warnings.map(warning => <li key={warning} className="flex items-start gap-2 text-sm font-semibold text-amber-900"><AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600" />{warning}</li>)}
                    </ul>
                </div>
            )}

            <div className="flex bg-slate-100 rounded-xl p-0.5 w-fit" role="group" aria-label="보기">
                {VIEWS.map(([key, label]) => (
                    <button key={key} onClick={() => setView(key)} aria-pressed={view === key} className={`px-4 py-2 rounded-lg text-sm font-bold ${view === key ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-500'}`}>
                        {label} <span className="font-semibold text-slate-400">{key === 'pcs' ? pcs.length : licenses.length}</span>
                    </button>
                ))}
            </div>

            {!loaded && !error && <p className="text-sm text-slate-500">불러오는 중…</p>}
            {loaded && view === 'pcs' && <SoftwarePcPanel pcs={pcs} licenses={licenses} installs={installs} today={today} canWrite={canWrite} myName={currentUser.name} run={run} />}
            {loaded && view === 'licenses' && <SoftwareLicensePanel pcs={pcs} licenses={licenses} installs={installs} today={today} canWrite={canWrite} isAdmin={isAdmin} run={run} />}
        </div>
    );
};

export default SoftwarePage;
