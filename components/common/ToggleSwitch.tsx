import React from 'react';

interface ToggleSwitchProps {
    checked: boolean;
    onChange: (checked: boolean) => void;
}

const ToggleSwitch: React.FC<ToggleSwitchProps> = ({ checked, onChange }) => {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            onClick={() => onChange(!checked)}
            className={`relative inline-flex items-center h-6 w-10 p-1 rounded transition-colors focus:outline-none ${checked ? 'bg-teal-700' : 'bg-slate-300'}`}
        >
            <span
                className={`inline-block w-4 h-4 transform bg-white rounded transition-transform ${checked ? 'translate-x-4' : 'translate-x-0'}`}
            />
        </button>
    );
};

export default ToggleSwitch;
