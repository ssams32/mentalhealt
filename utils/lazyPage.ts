import { lazy, ComponentType } from 'react';

const RELOADED_FLAG = 'lazyPageReloaded';

/**
 * React.lazy for a page chunk. After a new version is deployed the old chunk file no longer exists,
 * so a failed import reloads the app once to pick up the new file names.
 */
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
    return lazy(async () => {
        try {
            const page = await load();
            sessionStorage.removeItem(RELOADED_FLAG);
            return page;
        } catch (error) {
            if (sessionStorage.getItem(RELOADED_FLAG)) throw error;
            sessionStorage.setItem(RELOADED_FLAG, '1');
            window.location.reload();
            return new Promise<{ default: T }>(() => {});
        }
    });
}
