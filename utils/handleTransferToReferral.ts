import type { Referral, ReferralNote, SuicideAttempterReferral, Team } from '../types';

export class DuplicateSaTransferError extends Error {
    readonly statusCode = 409;
    readonly code = 'DUPLICATE_SA_TRANSFER';

    constructor(sourceSaUid: string) {
        super(`이미 의뢰관리 대장으로 이전된 대상입니다. (sourceSaUid=${sourceSaUid})`);
        this.name = 'DuplicateSaTransferError';
    }
}

export interface BuildTransferredReferralOptions {
    existingReferrals?: ReadonlyArray<Pick<Referral, 'sourceSaUid'>>;
    defaultTeam?: Team;
    actorName?: string;
    combineIntoTransferNote?: boolean;
}

export function buildTransferredReferralDraft(
    sa: SuicideAttempterReferral,
    options: BuildTransferredReferralOptions = {},
): Omit<Referral, 'refNo' | 'clientId'> {
    if (!sa.uid) {
        throw new Error('MISSING_SOURCE_SA_UID');
    }

    if (options.existingReferrals?.some((r) => r && r.sourceSaUid === sa.uid)) {
        throw new DuplicateSaTransferError(sa.uid);
    }

    const actorName = options.actorName || '시스템';
    const preservedDate = sa.receiptDate || '';
    const sourceNotes = Array.isArray(sa.notes) ? sa.notes : [];

    let convertedNotes: ReferralNote[];
    if (options.combineIntoTransferNote) {
        let combinedNoteContent = `[자살시도자 이력 이전]\n접수일: ${sa.receiptDate || '미상'} | 의뢰기관: ${sa.requestAgency || '미상'} | 담당자: ${sa.pic || '미상'}`;
        if (sourceNotes.length > 0) {
            const lastNote = sourceNotes[sourceNotes.length - 1];
            if (lastNote?.content?.trim()) {
                combinedNoteContent += `\n\n[상담이력 (최종본)]\n${lastNote.content.trim()}`;
            }
        }
        convertedNotes = [
            {
                id: `trans_${Date.now()}`,
                content: combinedNoteContent,
                author: actorName,
                createdAt: preservedDate || new Date().toISOString().split('T')[0],
            },
        ];
    } else {
        convertedNotes = [...sourceNotes].reverse().map((n) => ({
            id: n.id,
            content: n.content,
            createdAt: n.createdAt,
            author: n.author || actorName,
        }));
    }

    const validGender: Referral['gender'] =
        sa.gender === '남성' || sa.gender === '여성' || sa.gender === '기타' ? sa.gender : '기타';

    return {
        name: sa.name,
        phone: sa.phoneNumber || '',
        birthDate: sa.birthDate || '',
        address: sa.address || '',
        gender: validGender,
        age: sa.age || 0,
        requestDate: preservedDate,
        referralPath: '직접의뢰',
        requestAgency: sa.requestAgency || '',
        requestorName: sa.pic || '',
        requesterName: sa.pic || '',
        diagnosisProtectionRequest: false,
        writtenRequest: false,
        phoneRequest: false,
        diagnosisName: '',
        interventionContent: '',
        actionResult: '',
        closureStatus: '미종결',
        policeIntervention: false,
        criLevel: 'c',
        region: sa.region || '',
        assignee: sa.assignee || '',
        reply: false,
        team: (options.defaultTeam || '자살예방센터') as Team,
        attachments: [],
        notes: convertedNotes,
        sourceSaUid: sa.uid,
        counselingTime: sa.counselingTime ?? '',
        counselingDurationMinutes: sa.counselingDurationMinutes ?? null,
        mhisTransferStatus: sa.mhisTransferStatus,
        mhisLastFailureReason: sa.mhisLastFailureReason ?? null,
        mhisDedupeHash: sa.mhisDedupeHash ?? null,
        mhisActiveQueueId: sa.mhisActiveQueueId ?? null,
    };
}

export interface ReferralTransferRepository {
    existsReferralBySourceSaUid(sourceSaUid: string): Promise<boolean>;
    createReferral(data: Omit<Referral, 'refNo' | 'clientId'>): Promise<Referral>;
}

export async function handleTransferToReferral(
    source: SuicideAttempterReferral,
    repo: ReferralTransferRepository,
    options: Omit<BuildTransferredReferralOptions, 'existingReferrals'> = {},
): Promise<Referral> {
    const alreadyExists = await repo.existsReferralBySourceSaUid(source.uid);
    if (alreadyExists) {
        throw new DuplicateSaTransferError(source.uid);
    }

    const draft = buildTransferredReferralDraft(source, options);
    return repo.createReferral(draft);
}
