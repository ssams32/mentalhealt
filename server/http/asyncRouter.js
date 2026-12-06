import express from 'express';

const ROUTER_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all', 'use'];

function wrapMiddlewareArg(arg) {
    if (Array.isArray(arg)) return arg.map(wrapMiddlewareArg);
    if (typeof arg !== 'function' || arg.length >= 4) return arg;
    if (arg.__asyncWrapped || Object.prototype.hasOwnProperty.call(arg, 'handle')) return arg;

    const asyncSafeHandler = function asyncSafeHandler(req, res, next) {
        try {
            const result = arg.call(this, req, res, next);
            if (result && typeof result.catch === 'function') {
                result.catch(next);
            }
            return result;
        } catch (err) {
            next(err);
        }
    };
    Object.defineProperty(asyncSafeHandler, '__asyncWrapped', { value: true });
    return asyncSafeHandler;
}

export function wrapAsyncTarget(target) {
    if (!target || target.__asyncTargetWrapped) return target;

    for (const method of ROUTER_METHODS) {
        if (typeof target[method] !== 'function') continue;
        const original = target[method].bind(target);
        target[method] = (...args) => {
            if (method === 'get' && args.length === 1 && typeof args[0] === 'string') {
                return original(...args);
            }
            return original(...args.map(wrapMiddlewareArg));
        };
    }

    if (typeof target.route === 'function') {
        const originalRoute = target.route.bind(target);
        target.route = (path) => wrapAsyncTarget(originalRoute(path));
    }

    Object.defineProperty(target, '__asyncTargetWrapped', { value: true });
    return target;
}

export function createAsyncRouter(options) {
    return wrapAsyncTarget(express.Router(options));
}

export function safeDecodeURIComponent(value, fallback) {
    if (value === null || value === undefined) {
        return fallback !== undefined ? fallback : '';
    }
    const raw = String(value);
    try {
        return decodeURIComponent(raw);
    } catch {
        return fallback !== undefined ? fallback : raw;
    }
}
