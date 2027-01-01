import { AsyncLocalStorage } from 'node:async_hooks';
import { withFileLock } from '../storage/sharedFileLockRegistry.js';

const MHIS_QUEUE_FILE = 'MhisQueue';
const MHIS_SNAPSHOTS_FILE = 'MhisRowSnapshots';
const MHIS_LOCK_KEY = 'MhisTransferTransactionLock';

const MIRRORED_STATUS_FIELDS = [
    'counselingTime',
    'counselingDurationMinutes',
    'mhisTransferStatus',
    'mhisLastFailureReason',
    'mhisDedupeHash',
    'mhisActiveQueueId',
];

export function createMhisStorageAdapter({
    getData,
    persistData,
    mutateReferrals,
    runWithSuicideLock,
}) {
    if (!getData) throw new Error('createMhisStorageAdapter requires getData');
    if (!persistData) throw new Error('createMhisStorageAdapter requires persistData');

    const txContext = new AsyncLocalStorage();

    const getQueueList = () => {
        const raw = getData(MHIS_QUEUE_FILE, []);
        return Array.isArray(raw) ? raw : [];
    };

    const getSnapshotMap = () => {
        const raw = getData(MHIS_SNAPSHOTS_FILE, {});
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    };

    const findReferralIndex = (refs, rowId) => {
        let idx = refs.findIndex((r) => r && r.referralId && r.referralId === rowId);
        if (idx === -1) {
            idx = refs.findIndex((r) => r && (r.refNo === rowId || r.clientId === rowId));
        }
        return idx;
    };

    const canonicalReferralRowId = (r) => r.referralId || r.refNo || r.clientId;

    const toStoredReferralRow = (r, snapshots) => {
        const rowId = canonicalReferralRowId(r);
        return {
            rowId,
            ledgerType: 'REFERRAL',
            name: r.name || '',
            birthDate: r.birthDate || '',
            phone: r.phone || '',
            counselingDate: r.requestDate || '',
            counselingTime: r.counselingTime,
            counselingDurationMinutes: r.counselingDurationMinutes ?? null,
            mhisTransferStatus: r.mhisTransferStatus,
            mhisLastFailureReason: r.mhisLastFailureReason ?? null,
            mhisDedupeHash: r.mhisDedupeHash ?? null,
            mhisActiveQueueId: r.mhisActiveQueueId ?? null,
            sourceSaUid: r.sourceSaUid ?? null,
            lastConfirmedRequestSnapshot: snapshots[`REFERRAL:${rowId}`] ?? null,
            updatedAt: String(r.updatedAt || r.createdAt || new Date().toISOString()),
        };
    };

    const toStoredSaRow = (sa, snapshots) => ({
        rowId: sa.uid,
        ledgerType: 'SUICIDE_ATTEMPTER',
        name: sa.name || '',
        birthDate: sa.birthDate || '',
        phone: sa.phoneNumber || '',
        counselingDate: sa.receiptDate || '',
        counselingTime: sa.counselingTime,
        counselingDurationMinutes: sa.counselingDurationMinutes ?? null,
        mhisTransferStatus: sa.mhisTransferStatus,
        mhisLastFailureReason: sa.mhisLastFailureReason ?? null,
        mhisDedupeHash: sa.mhisDedupeHash ?? null,
        mhisActiveQueueId: sa.mhisActiveQueueId ?? null,
        lastConfirmedRequestSnapshot: snapshots[`SUICIDE_ATTEMPTER:${sa.uid}`] ?? null,
        updatedAt: String(sa.updatedAt || new Date().toISOString()),
    });

    const applyStatusPatchToRecord = (target, patch, nowIso) => {
        const next = { ...target };
        for (const field of MIRRORED_STATUS_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(patch, field)) {
                next[field] = patch[field];
            }
        }
        next.updatedAt = nowIso;
        return next;
    };

    const updateSingleReferral = async (rowId, mutatorFn) => {
        const refs = getData('Referrals', []);
        const idx = findReferralIndex(refs, rowId);
        if (idx === -1) return null;
        const current = refs[idx];

        if (mutateReferrals && current.referralId) {
            let updatedRecord = null;
            await mutateReferrals(
                {
                    opType: 'UPDATE',
                    targetId: current.referralId,
                    actorUserId: 'mhis-queue',
                },
                async (liveRefs) => {
                    const liveIdx = findReferralIndex(liveRefs, current.referralId);
                    if (liveIdx === -1) return;
                    const base = liveRefs[liveIdx];
                    updatedRecord = mutatorFn(base);
                    if (updatedRecord.version !== undefined || base.version !== undefined) {
                        updatedRecord.version = (Number(base.version) || 1) + 1;
                    }
                    liveRefs[liveIdx] = updatedRecord;
                },
            );
            return updatedRecord;
        }

        const updatedRecord = mutatorFn(current);
        refs[idx] = updatedRecord;
        await persistData('Referrals', refs);
        return updatedRecord;
    };

    const updateSingleSa = async (uid, mutatorFn) => {
        const applySaUpdate = async () => {
            const liveRecords = getData('SuicideAttempters', []);
            const idx = liveRecords.findIndex((r) => r && r.uid === uid);
            if (idx === -1) return null;
            const current = liveRecords[idx];
            const updated = mutatorFn(current);
            if (updated.version !== undefined || current.version !== undefined) {
                updated.version = (Number(current.version) || 1) + 1;
            }
            const nextRecords = [...liveRecords];
            nextRecords[idx] = updated;
            await persistData('SuicideAttempters', nextRecords);
            return updated;
        };
        if (typeof runWithSuicideLock === 'function') {
            return runWithSuicideLock(applySaUpdate);
        }
        return applySaUpdate();
    };

    return {
        async runInTransaction(fn) {
            if (txContext.getStore()) {
                return fn();
            }
            return withFileLock(MHIS_LOCK_KEY, () => txContext.run(true, fn));
        },

        async getRowForUpdate(ledgerType, rowId) {
            const snapshots = getSnapshotMap();
            if (ledgerType === 'REFERRAL') {
                const refs = getData('Referrals', []);
                const idx = findReferralIndex(refs, rowId);
                if (idx === -1) return null;
                return toStoredReferralRow(refs[idx], snapshots);
            }
            if (ledgerType === 'SUICIDE_ATTEMPTER') {
                const records = getData('SuicideAttempters', []);
                const sa = records.find((r) => r && r.uid === rowId);
                if (!sa) return null;
                return toStoredSaRow(sa, snapshots);
            }
            return null;
        },

        async updateRowMhisFields(ledgerType, rowId, patch) {
            const nowIso = new Date().toISOString();
            let canonicalKey = `${ledgerType}:${rowId}`;
            let linkedCounterpart = null;

            if (ledgerType === 'REFERRAL') {
                const updatedRef = await updateSingleReferral(rowId, (cur) => {
                    const next = applyStatusPatchToRecord(cur, patch, nowIso);
                    if (patch.confirmedCounselingContent !== undefined) {
                        next.interventionContent = patch.confirmedCounselingContent;
                    }
                    if (patch.confirmedCounselingResult !== undefined) {
                        next.actionResult = patch.confirmedCounselingResult;
                    }
                    return next;
                });
                if (updatedRef) {
                    canonicalKey = `REFERRAL:${canonicalReferralRowId(updatedRef)}`;
                    if (updatedRef.sourceSaUid) {
                        linkedCounterpart = { ledgerType: 'SUICIDE_ATTEMPTER', rowId: updatedRef.sourceSaUid };
                    }
                }
            } else if (ledgerType === 'SUICIDE_ATTEMPTER') {
                const updatedSa = await updateSingleSa(rowId, (cur) => {
                    const next = applyStatusPatchToRecord(cur, patch, nowIso);
                    if (
                        typeof patch.confirmedCounselingContent === 'string' &&
                        patch.confirmedCounselingContent.trim() !== ''
                    ) {
                        const existingNotes = Array.isArray(cur.notes) ? [...cur.notes] : [];
                        if (existingNotes.length > 0) {
                            const lastIdx = existingNotes.length - 1;
                            existingNotes[lastIdx] = {
                                ...existingNotes[lastIdx],
                                content: patch.confirmedCounselingContent,
                            };
                        } else {
                            existingNotes.push({
                                id: `note_mhis_${Date.now()}`,
                                content: patch.confirmedCounselingContent,
                                createdAt: nowIso,
                                author: 'MHIS 확정',
                            });
                        }
                        next.notes = existingNotes;
                    }
                    return next;
                });
                if (updatedSa) {
                    canonicalKey = `SUICIDE_ATTEMPTER:${updatedSa.uid}`;
                    const refs = getData('Referrals', []);
                    const linkedRef = refs.find((r) => r && r.sourceSaUid === updatedSa.uid);
                    if (linkedRef) {
                        linkedCounterpart = {
                            ledgerType: 'REFERRAL',
                            rowId: canonicalReferralRowId(linkedRef),
                        };
                    }
                }
            }

            if (linkedCounterpart) {
                if (linkedCounterpart.ledgerType === 'SUICIDE_ATTEMPTER') {
                    await updateSingleSa(linkedCounterpart.rowId, (cur) =>
                        applyStatusPatchToRecord(cur, patch, nowIso),
                    );
                } else {
                    await updateSingleReferral(linkedCounterpart.rowId, (cur) =>
                        applyStatusPatchToRecord(cur, patch, nowIso),
                    );
                }
            }

            if (Object.prototype.hasOwnProperty.call(patch, 'lastConfirmedRequestSnapshot')) {
                const snapshots = { ...getSnapshotMap() };
                if (patch.lastConfirmedRequestSnapshot === null || patch.lastConfirmedRequestSnapshot === undefined) {
                    delete snapshots[canonicalKey];
                    if (linkedCounterpart) {
                        delete snapshots[`${linkedCounterpart.ledgerType}:${linkedCounterpart.rowId}`];
                    }
                } else {
                    snapshots[canonicalKey] = structuredClone(patch.lastConfirmedRequestSnapshot);
                    if (linkedCounterpart) {
                        snapshots[`${linkedCounterpart.ledgerType}:${linkedCounterpart.rowId}`] = structuredClone({
                            ...patch.lastConfirmedRequestSnapshot,
                            ledgerType: linkedCounterpart.ledgerType,
                            rowId: linkedCounterpart.rowId,
                        });
                    }
                }
                await persistData(MHIS_SNAPSHOTS_FILE, snapshots);
            }
        },

        async hasActiveOrCompletedDedupeHash(dedupeHash, excludeRowKey) {
            const refs = getData('Referrals', []);
            const saRecords = getData('SuicideAttempters', []);

            const excludedKeys = new Set();
            if (excludeRowKey) {
                excludedKeys.add(excludeRowKey);
                const [exLedger, exId] = excludeRowKey.split(':');
                if (exLedger === 'REFERRAL') {
                    const targetRef = refs.find((r) => r && canonicalReferralRowId(r) === exId);
                    if (targetRef?.sourceSaUid) {
                        excludedKeys.add(`SUICIDE_ATTEMPTER:${targetRef.sourceSaUid}`);
                    }
                } else if (exLedger === 'SUICIDE_ATTEMPTER') {
                    const linkedRef = refs.find((r) => r && r.sourceSaUid === exId);
                    if (linkedRef) {
                        excludedKeys.add(`REFERRAL:${canonicalReferralRowId(linkedRef)}`);
                    }
                }
            }

            for (const r of refs) {
                if (!r) continue;
                const key = `REFERRAL:${canonicalReferralRowId(r)}`;
                if (excludedKeys.has(key)) continue;
                if (
                    r.mhisDedupeHash === dedupeHash &&
                    r.mhisTransferStatus &&
                    r.mhisTransferStatus !== 'CANCELLED'
                ) {
                    return true;
                }
            }

            for (const sa of saRecords) {
                if (!sa) continue;
                const key = `SUICIDE_ATTEMPTER:${sa.uid}`;
                if (excludedKeys.has(key)) continue;
                if (
                    sa.mhisDedupeHash === dedupeHash &&
                    sa.mhisTransferStatus &&
                    sa.mhisTransferStatus !== 'CANCELLED'
                ) {
                    return true;
                }
            }

            return false;
        },

        async insertQueueRecord(record) {
            const next = [...getQueueList(), structuredClone(record)];
            await persistData(MHIS_QUEUE_FILE, next);
        },

        async getQueueRecordForUpdate(queueId) {
            const found = getQueueList().find((q) => q && q.queueId === queueId);
            return found ? structuredClone(found) : null;
        },

        async updateQueueRecord(queueId, patch) {
            const list = getQueueList();
            const idx = list.findIndex((q) => q && q.queueId === queueId);
            if (idx === -1) return;
            const next = [...list];
            next[idx] = { ...next[idx], ...structuredClone(patch) };
            await persistData(MHIS_QUEUE_FILE, next);
        },

        async findExpiredQueuedRecords(nowIso) {
            const nowMs = new Date(nowIso).getTime();
            return getQueueList()
                .filter((q) => q && q.status === 'QUEUED' && new Date(q.expiresAt).getTime() < nowMs)
                .map((q) => structuredClone(q));
        },

        async findOldestDueQueuedRecordForUpdate(nowIso) {
            const nowMs = new Date(nowIso).getTime();
            const candidates = getQueueList()
                .filter((q) => q && q.status === 'QUEUED' && new Date(q.scheduledAt).getTime() <= nowMs)
                .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
            return candidates[0] ? structuredClone(candidates[0]) : null;
        },

        async countQueuedRecords() {
            return getQueueList().filter((q) => q && q.status === 'QUEUED').length;
        },

        async listStatsDownloadRecords(limit = 10) {
            return getQueueList()
                .filter((q) => q && q.jobType === 'STATS_DOWNLOAD')
                .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                .slice(0, limit)
                .map((q) => structuredClone(q));
        },

        async listIssueRows() {
            const snapshots = getSnapshotMap();
            const refs = getData('Referrals', []);
            const saRecords = getData('SuicideAttempters', []);
            const issues = [];
            const coveredSaUids = new Set();

            for (const r of refs) {
                if (!r) continue;
                if (
                    r.mhisTransferStatus === 'FAILED_BEFORE_SAVE' ||
                    r.mhisTransferStatus === 'SAVE_UNCERTAIN_MANUAL_CHECK'
                ) {
                    issues.push(toStoredReferralRow(r, snapshots));
                    if (r.sourceSaUid) {
                        coveredSaUids.add(r.sourceSaUid);
                    }
                }
            }

            for (const sa of saRecords) {
                if (!sa || coveredSaUids.has(sa.uid)) continue;
                if (
                    sa.mhisTransferStatus === 'FAILED_BEFORE_SAVE' ||
                    sa.mhisTransferStatus === 'SAVE_UNCERTAIN_MANUAL_CHECK'
                ) {
                    issues.push(toStoredSaRow(sa, snapshots));
                }
            }

            return issues;
        },
    };
}
