import React from 'react';
import { Expiry } from '../../utils/softwareView';

export interface Field {
    key: string;
    label: string;
    type?: 'text' | 'date' | 'number' | 'select';
    options?: Array<[string, string]>;
    placeholder?: string;
    required?: boolean;
    wide?: boolean;
}

export type Values = Record<string, string>;

const INPUT = 'mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white';

export const FieldsForm: React.FC<{
    title: string;
    fields: Field[];
    values: Values;
    submitLabel: string;
    onChange: (values: Values) => void;
    onSubmit: () => void;
    onCancel: () => void;
}> = ({ title, fields, values, submitLabel, onChange, onSubmit, onCancel }) => (
    <form aria-label={title} onSubmit={(event) => { event.preventDefault(); onSubmit(); }} className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3">
        <h3 className="font-bold text-slate-900">{title}</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {fields.map(field => (
                <label key={field.key} className={`text-sm text-slate-700 ${field.wide ? 'md:col-span-3' : ''}`}>{field.label}{field.required ? ' *' : ''}
                    {field.type === 'select' ? (
                        <select required={field.required} value={values[field.key] || ''} onChange={(e) => onChange({ ...values, [field.key]: e.target.value })} className={INPUT}>
                            {(field.options || []).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                    ) : (
                        <input type={field.type || 'text'} min={field.type === 'number' ? 1 : undefined} required={field.required} placeholder={field.placeholder}
                            value={values[field.key] || ''} onChange={(e) => onChange({ ...values, [field.key]: e.target.value })} className={INPUT} />
                    )}
                </label>
            ))}
        </div>
        <div className="flex gap-2">
            <button type="submit" className="px-4 py-2 rounded-xl bg-orange-600 text-white text-sm font-semibold">{submitLabel}</button>
            <button type="button" onClick={onCancel} className="px-4 py-2 rounded-xl bg-white border border-slate-200 text-slate-600 text-sm">취소</button>
        </div>
    </form>
);

export const valuesOf = (fields: Field[], row?: object | null): Values => Object.fromEntries(fields.map(field => {
    const value = row ? (row as Record<string, unknown>)[field.key] : undefined;
    return [field.key, value === null || value === undefined ? (field.type === 'select' && !row ? (field.options || [])[0][0] : '') : String(value)];
}));

const EXPIRY_STYLE: Record<Expiry, string> = {
    none: 'text-slate-400',
    ok: 'text-slate-600',
    soon: 'bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 rounded',
    expired: 'bg-rose-100 text-rose-800 font-bold px-1.5 py-0.5 rounded',
};

export const ExpiryText: React.FC<{ expiresOn: string | null; expiry: Expiry; daysLeft: number | null }> = ({ expiresOn, expiry, daysLeft }) => (
    <span className={`text-xs ${EXPIRY_STYLE[expiry]}`}>
        {expiry === 'none' && '기한 없음'}
        {expiry === 'ok' && `${expiresOn}까지`}
        {expiry === 'soon' && `${expiresOn}까지 (${daysLeft === 0 ? '오늘 만료' : `${daysLeft}일 남음`})`}
        {expiry === 'expired' && `${expiresOn} 만료됨`}
    </span>
);
