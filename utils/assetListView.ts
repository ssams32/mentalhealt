export type AssetSort = 'number' | 'name' | 'newest';

export interface AssetListView {
    roomId: string;
    categoryId: string;
    status: string;
    sort: AssetSort;
}

export const NO_ROOM = 'none';
export const EVERYTHING: AssetListView = { roomId: '', categoryId: '', status: '', sort: 'number' };

interface Listed {
    assetNumber: string;
    name: string;
    operationalStatus: string;
    categoryId?: string | null;
    location?: { roomId?: string | null } | null;
    createdAt?: string;
}

const byNumber = (a: Listed, b: Listed) => a.assetNumber.localeCompare(b.assetNumber, 'ko', { numeric: true });

const ORDER: Record<AssetSort, (a: Listed, b: Listed) => number> = {
    number: byNumber,
    name: (a, b) => a.name.localeCompare(b.name, 'ko') || byNumber(a, b),
    newest: (a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || byNumber(a, b),
};

/** The assets a list shows for the chosen room, category and state, in the chosen order. */
export function assetsInView<T extends Listed>(assets: T[], view: AssetListView): T[] {
    const roomIdOf = (asset: Listed) => asset.location?.roomId || NO_ROOM;
    return assets
        .filter(asset => (!view.roomId || roomIdOf(asset) === view.roomId)
            && (!view.categoryId || asset.categoryId === view.categoryId)
            && (!view.status || asset.operationalStatus === view.status))
        .sort(ORDER[view.sort]);
}
