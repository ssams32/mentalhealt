import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    createReferralMutationEngine,
    ReferralIntegrityError,
    restoreCacheInPlace,
} from '../server/referralMutationEngine.js';

function makeSeedReferrals() {
    return [
        {
            referralId: 'ref-1',
            refNo: 'JJ-26-001',
            name: '김가짜',
            phone: '010-1000-0001',
            team: '증진팀',
            problem: '초기상담',
            version: 1,
            notes: [],
        },
        {
            referralId: 'ref-2',
            refNo: 'JJ-26-002',
            name: '이가짜',
            phone: '010-1000-0002',
            team: '증진팀',
            problem: '사례관리',
            version: 1,
            notes: [],
        },
        {
            referralId: 'ref-3',
            refNo: 'HB-26-001',
            name: '박가짜',
            phone: '010-1000-0003',
            team: '회복팀',
            problem: '위기개입',
            version: 1,
            notes: [],
        },
    ];
}

function createHarness(initial = makeSeedReferrals(), { failPersist = false, failCommitHook = false } = {}) {
    const cache = structuredClone(initial);
    const persistedSnapshots = [];
    const audits = [];
    const commits = [];

    const engine = createReferralMutationEngine({
        getData: (name, fallback = []) => (name === 'Referrals' ? cache : fallback),
        persistData: async (name, data) => {
            if (failPersist) {
                throw new Error('DISK_WRITE_FAILED');
            }
            persistedSnapshots.push({ name, data: structuredClone(data) });
        },
        referralAuditLogger: async (entry) => {
            audits.push(entry);
        },
        onCommitted: async (payload) => {
            if (failCommitHook) {
                throw new Error('COMMIT_HOOK_FAILED');
            }
            commits.push({
                actorUserId: payload.actorUserId,
                beforeCount: payload.before.length,
                afterCount: payload.after.length,
            });
        },
    });

    return { cache, persistedSnapshots, audits, commits, mutateReferrals: engine.mutateReferrals };
}

describe('referralMutationEngine behavioral invariants', () => {
    it('commits valid CREATE (+1 record, existing IDs preserved) and fires onCommitted', async () => {
        const h = createHarness();
        const created = await h.mutateReferrals({ opType: 'CREATE', actorUserId: 'staff-1' }, async (refs) => {
            const item = {
                referralId: 'ref-4',
                refNo: 'JJ-26-003',
                name: '최가짜',
                phone: '010-1000-0004',
                team: '증진팀',
                problem: '신규접수',
                version: 1,
                notes: [],
            };
            refs.push(item);
            return item;
        });

        assert.equal(created.referralId, 'ref-4');
        assert.equal(h.cache.length, 4);
        assert.equal(h.persistedSnapshots.length, 1);
        assert.equal(h.persistedSnapshots[0].data.length, 4);
        assert.equal(h.commits.length, 1);
        assert.equal(h.commits[0].beforeCount, 3);
        assert.equal(h.commits[0].afterCount, 4);
        assert.equal(h.audits.length, 0);
    });

    it('blocks CREATE when existing IDs are dropped or count increases by more than 1, rolling back cache in place without PII in audit', async () => {
        const h = createHarness();
        const beforeSnapshot = structuredClone(h.cache);

        await assert.rejects(
            () =>
                h.mutateReferrals({ opType: 'CREATE', actorUserId: 'staff-1' }, async (refs) => {
                    refs.splice(0, 1, { referralId: 'ref-x', name: '덮어쓰기' }, { referralId: 'ref-y', name: '추가' });
                }),
            (err) => err instanceof ReferralIntegrityError && err.code === 'REFERRAL_DATA_INTEGRITY_VIOLATION'
        );

        assert.deepEqual(h.cache, beforeSnapshot);
        assert.equal(h.persistedSnapshots.length, 0);
        assert.equal(h.audits.length, 1);
        assert.equal(h.audits[0].action, 'REFERRAL_DATA_INTEGRITY_VIOLATION');
        assert.equal(h.audits[0].result, 'BLOCKED');
        assert.equal(h.audits[0].reasonCode, 'CREATE');
        assert.equal(JSON.stringify(h.audits).includes('010-1000'), false);
    });

    it('enforces single-target mutation on UPDATE, NOTES, ASSIGNEE, and STATUS and rejects unguarded decrease or wrong target mutation', async () => {
        const h = createHarness();

        await h.mutateReferrals({ opType: 'UPDATE', targetId: 'ref-2', actorUserId: 'staff-1' }, async (refs) => {
            const target = refs.find((r) => r.referralId === 'ref-2');
            target.problem = '수정된문제';
            target.version += 1;
        });
        assert.equal(h.cache.find((r) => r.referralId === 'ref-2').problem, '수정된문제');

        const midSnapshot = structuredClone(h.cache);

        await assert.rejects(
            () =>
                h.mutateReferrals({ opType: 'UPDATE', targetId: 'ref-2', actorUserId: 'staff-1' }, async (refs) => {
                    refs.pop();
                }),
            (err) => err instanceof ReferralIntegrityError && err.code === 'REFERRAL_DATA_INTEGRITY_VIOLATION'
        );
        assert.deepEqual(h.cache, midSnapshot);

        await assert.rejects(
            () =>
                h.mutateReferrals({ opType: 'ASSIGNEE', targetId: 'ref-1', actorUserId: 'staff-1' }, async (refs) => {
                    refs.find((r) => r.referralId === 'ref-2').assignee = '타대상수정';
                }),
            ReferralIntegrityError
        );
        assert.deepEqual(h.cache, midSnapshot);

        await assert.rejects(
            () =>
                h.mutateReferrals({ opType: 'NOTES', targetId: 'ref-1', actorUserId: 'staff-1' }, async () => {}),
            ReferralIntegrityError
        );
        assert.deepEqual(h.cache, midSnapshot);
    });

    it('enforces exact expectedRemovalIds and non-target immutability on DELETE and BULK_DELETE', async () => {
        const h = createHarness();
        const initialSnapshot = structuredClone(h.cache);

        await assert.rejects(
            () =>
                h.mutateReferrals(
                    { opType: 'DELETE', expectedRemovalIds: ['ref-1'], actorUserId: 'admin-1' },
                    async (refs) => {
                        const idx = refs.findIndex((r) => r.referralId === 'ref-1');
                        refs.splice(idx, 1);
                        refs[0].problem = '부수변경';
                    }
                ),
            ReferralIntegrityError
        );
        assert.deepEqual(h.cache, initialSnapshot);

        await h.mutateReferrals(
            { opType: 'BULK_DELETE', expectedRemovalIds: ['ref-1', 'ref-3'], actorUserId: 'admin-1' },
            async (refs) => {
                const kept = refs.filter((r) => r.referralId === 'ref-2');
                restoreCacheInPlace(refs, kept);
            }
        );
        assert.deepEqual(
            h.cache.map((r) => r.referralId),
            ['ref-2']
        );
    });

    it('enforces exact expectedAdditionIds and existing-record immutability on RESTORE', async () => {
        const h = createHarness();
        const beforeSnapshot = structuredClone(h.cache);

        await assert.rejects(
            () =>
                h.mutateReferrals(
                    { opType: 'RESTORE', expectedAdditionIds: ['ref-restored'], actorUserId: 'admin-1' },
                    async (refs) => {
                        refs[0].problem = '훼손';
                        refs.push({ referralId: 'ref-restored', refNo: 'JJ-26-099', name: '복원대상' });
                    }
                ),
            ReferralIntegrityError
        );
        assert.deepEqual(h.cache, beforeSnapshot);

        await h.mutateReferrals(
            { opType: 'RESTORE', expectedAdditionIds: ['ref-restored'], actorUserId: 'admin-1' },
            async (refs) => {
                refs.push({ referralId: 'ref-restored', refNo: 'JJ-26-099', name: '복원대상', version: 2 });
            }
        );
        assert.equal(h.cache.length, 4);
        assert.equal(h.cache[3].referralId, 'ref-restored');
    });

    it('allows team/subTeam/version metadata updates on TEAM_RENAME while blocking non-team field edits', async () => {
        const h = createHarness();
        await h.mutateReferrals({ opType: 'TEAM_RENAME', actorUserId: 'admin-1' }, async (refs) => {
            for (const r of refs) {
                if (r.team === '증진팀') {
                    r.team = '통합증진팀';
                    r.version += 1;
                    r.updatedAt = '2026-12-06T00:00:00.000Z';
                }
            }
        });
        assert.equal(h.cache.filter((r) => r.team === '통합증진팀').length, 2);

        const afterRenameSnapshot = structuredClone(h.cache);
        await assert.rejects(
            () =>
                h.mutateReferrals({ opType: 'TEAM_RENAME', actorUserId: 'admin-1' }, async (refs) => {
                    refs[0].team = '새팀';
                    refs[0].name = '이름변조';
                }),
            ReferralIntegrityError
        );
        assert.deepEqual(h.cache, afterRenameSnapshot);
    });

    it('rolls back cache on unknown opType, callback error, or persistData error, and serializes concurrent mutations', async () => {
        const hUnknown = createHarness();
        const snapUnknown = structuredClone(hUnknown.cache);
        await assert.rejects(
            () => hUnknown.mutateReferrals({ opType: 'UNKNOWN_OP' }, async () => {}),
            ReferralIntegrityError
        );
        assert.deepEqual(hUnknown.cache, snapUnknown);

        const hCallbackErr = createHarness();
        await assert.rejects(
            () =>
                hCallbackErr.mutateReferrals({ opType: 'CREATE' }, async (refs) => {
                    refs.push({ referralId: 'ghost-1' });
                    throw new Error('CALLBACK_BOOM');
                }),
            /CALLBACK_BOOM/
        );
        assert.equal(hCallbackErr.cache.length, 3);

        const hPersistErr = createHarness(makeSeedReferrals(), { failPersist: true });
        await assert.rejects(
            () =>
                hPersistErr.mutateReferrals({ opType: 'CREATE' }, async (refs) => {
                    refs.push({ referralId: 'ghost-2' });
                }),
            /DISK_WRITE_FAILED/
        );
        assert.equal(hPersistErr.cache.length, 3);

        const hHookErr = createHarness(makeSeedReferrals(), { failCommitHook: true });
        await hHookErr.mutateReferrals({ opType: 'CREATE' }, async (refs) => {
            refs.push({ referralId: 'committed-despite-hook' });
        });
        assert.equal(hHookErr.cache.length, 4);

        const hConcurrent = createHarness();
        await Promise.all([
            hConcurrent.mutateReferrals({ opType: 'CREATE' }, async (refs) => {
                await new Promise((r) => setTimeout(r, 15));
                refs.push({ referralId: 'conc-1', name: '동시1' });
            }),
            hConcurrent.mutateReferrals({ opType: 'CREATE' }, async (refs) => {
                refs.push({ referralId: 'conc-2', name: '동시2' });
            }),
        ]);
        assert.equal(hConcurrent.cache.length, 5);
        assert.equal(hConcurrent.cache.some((r) => r.referralId === 'conc-1'), true);
        assert.equal(hConcurrent.cache.some((r) => r.referralId === 'conc-2'), true);
    });
});
