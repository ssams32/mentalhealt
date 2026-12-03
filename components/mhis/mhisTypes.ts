export type MhisAction = 'fill' | 'skip' | 'manual';
export type MhisFormat = 'as-is' | 'digits';

export interface MhisStep {
    label: string;
    action: MhisAction;
    source: string | null;
    format: MhisFormat;
    fixedValue: string | null;
}

export interface MhisTemplate { id: string; name: string; steps: MhisStep[]; updatedAt: string | null; }
export interface MhisField { key: string; label: string; }
export interface MhisPrepared { title: string; steps: Array<{ label: string; action: MhisAction; value: string }>; missing: string[]; }

export const FIXED_SOURCE = 'fixed';

export const ACTION_LABEL: Record<MhisAction, string> = {
    fill: '값 넣기',
    skip: '건너뛰기 (Tab만)',
    manual: '직접 입력 (여기서 멈춤)',
};

export const helperLink = () => `/api/mhis/helper?${new URLSearchParams({ base: window.location.origin })}`;
