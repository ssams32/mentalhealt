import React from 'react';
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
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 overflow-y-auto p-4">
            <div className="bg-white w-full max-w-4xl h-full max-h-[90vh] rounded-lg border border-slate-200 shadow-md overflow-hidden relative flex flex-col">
                <button
                    type="button"
                    aria-label="닫기"
                    onClick={() => {
                        if (!referralData?.refNo && !window.confirm('작성 중인 신규 의뢰가 저장되지 않습니다. 창을 닫을까요?')) return;
                        onClose();
                    }}
                    className="absolute top-4 right-4 z-50 p-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded transition-colors"
                >
                    <X size={18} />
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
