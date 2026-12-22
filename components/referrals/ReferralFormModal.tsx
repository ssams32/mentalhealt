import React, { useEffect } from 'react';
import { Referral, User } from '../../types';
import ReferralEditor from './ReferralEditor';
import { X } from 'lucide-react';

interface ReferralFormModalProps {
    isOpen: boolean;
    isEditing: boolean;
    onClose: () => void;
    onSubmit: (referral: any, originalRefNo?: string, saveOptions?: { autoSave?: boolean }) => Promise<Referral | void> | void;
    onDelete?: (refNo: string) => void;
    referralData?: Referral | null;
    existingReferrals?: Referral[];
    currentUser: User;
    showToast: (message: string) => void;
    users: User[];
}

const ReferralFormModal: React.FC<ReferralFormModalProps> = ({
    isOpen,
    isEditing,
    onClose,
    onSubmit,
    onDelete,
    referralData,
    existingReferrals,
    currentUser,
    showToast,
    users
}) => {
    if (!isOpen) return null;

    const handleSubmitWrapper = async (data: any, originalId?: string, saveOptions?: { autoSave?: boolean }) => {
        const result = await onSubmit(data, originalId, saveOptions);
        if (!saveOptions?.autoSave) {
            onClose();
        }
        return result as Referral | undefined;
    };

    return (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-md flex items-center justify-center z-50 overflow-y-auto p-[var(--modal-padding)] animate-in fade-in duration-300">
            <div className="bg-white/95 w-full max-w-[var(--modal-w-2xl)] h-full max-h-[var(--modal-max-h)] rounded-[2rem] shadow-2xl overflow-hidden relative flex flex-col animate-in zoom-in-95 duration-300 ring-1 ring-white/20">
                <button
                    type="button"
                    onClick={() => {
                        if (!referralData?.refNo && !window.confirm('작성 중인 신규 의뢰가 저장되지 않습니다. 창을 닫을까요?')) return;
                        onClose();
                    }}
                    className="absolute top-3.5 right-3.5 md:top-5 md:right-5 z-50 p-2 bg-slate-100/80 hover:bg-slate-200 text-slate-500 rounded-full transition-all backdrop-blur-sm"
                >
                    <X size={20} />
                </button>

                <ReferralEditor
                    key={referralData?.refNo || 'new'}
                    referralData={referralData}
                    existingReferrals={existingReferrals}
                    currentUser={currentUser}
                    onSubmit={handleSubmitWrapper}
                    onDelete={onDelete}
                    onCancel={onClose}
                    users={users}
                    showToast={showToast}
                    isEditing={isEditing}
                    mode="modal"
                />
            </div>
        </div>
    );
};

export default ReferralFormModal;