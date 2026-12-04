import type { BudgetDocType } from '../../services/orgConfig';

export interface BudgetDocLabels {
    docShortName: string;
    historyTab: string;
    sumColumn: string;
    sampleSheetName: string;
    sampleFileName: string;
    sampleButtonTitle: string;
    sampleDownloadToast: string;
    emptyUploadToast: string;
    emptyYearHint: string;
    importFromHistoryTitle: string;
    readOnlyNotice: string;
}

export function isResolutionDocType(docType: BudgetDocType): boolean {
    return docType === 'resolution';
}

export function getBudgetDocLabels(docType: BudgetDocType): BudgetDocLabels {
    const isResolution = isResolutionDocType(docType);
    const docShortName = isResolution ? '결의서' : '품의';
    return {
        docShortName,
        historyTab: `${docShortName} 내역`,
        sumColumn: `${docShortName} 합계`,
        sampleSheetName: `${docShortName}업로드샘플`,
        sampleFileName: `예산_${docShortName}_업로드_샘플양식.xlsx`,
        sampleButtonTitle: `${docShortName} 업로드용 엑셀 샘플 양식 내려받기 (필수 열: ${isResolution ? '결의번호, 지출금액, 예산과목' : '품의번호, 품의금액, 예산과목'})`,
        sampleDownloadToast: `예산 ${docShortName} 업로드 샘플 양식을 내려받았습니다.`,
        emptyUploadToast: isResolution
            ? '업로드를 멈췄습니다. 읽을 수 있는 결의서가 0건입니다. 기존 데이터는 그대로입니다.'
            : '업로드를 멈췄습니다. 읽을 수 있는 품의가 0건입니다. 기존 데이터는 그대로입니다.',
        emptyYearHint: `${docShortName} 내역이 올라오면 해당 연도에 표시됩니다.`,
        importFromHistoryTitle: `${docShortName} 내역에서 항목 가져오기`,
        readOnlyNotice: isResolution
            ? '예산 금액·항목 수정은 예산 담당자만 할 수 있습니다.'
            : '예산 금액·항목 수정은 예산 담당자만 할 수 있습니다. 수기 내역은 입력할 수 있습니다.',
    };
}

export function resolveItemExecution(
    docType: BudgetDocType,
    manualExecution: number,
    uploadedExecution: number
): number {
    return isResolutionDocType(docType) ? uploadedExecution : manualExecution;
}

export function computeItemBudgetMetrics(
    docType: BudgetDocType,
    budgetAmount: number,
    manualExecution: number,
    uploadedExecution: number
): { execution: number; balance: number; ratio: number } {
    const execution = resolveItemExecution(docType, manualExecution, uploadedExecution);
    const balance = budgetAmount - execution;
    const ratio = budgetAmount > 0 ? (execution / budgetAmount) * 100 : 0;
    return { execution, balance, ratio };
}
