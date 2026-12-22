const apiAt = (base: string) => async function call<T = any>(path: string, method: string = 'GET', body?: unknown): Promise<T> {
    const res = await fetch(`${base}${path}`, {
        method,
        credentials: 'include',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `요청을 처리하지 못했습니다 (${res.status}).`);
    return json;
};

export const assetApi = apiAt('/api/assets-v2');
export const softwareApi = apiAt('/api/software');
export const mhisApi = apiAt('/api/mhis');
