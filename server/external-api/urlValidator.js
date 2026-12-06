import {
    validateOutboundBaseUrl,
    resolveSafeOutboundUrl,
    isPrivateOrReservedIp,
    stripIpv6Brackets,
} from '../security/outboundUrlValidator.js';

export function validateHomepageBaseUrl(rawUrl, mode = 'mock') {
    return validateOutboundBaseUrl(rawUrl, mode, { label: 'HOMEPAGE_API_BASE_URL' });
}

export function isValidHomepageBaseUrl(rawUrl, mode = 'mock') {
    try {
        validateHomepageBaseUrl(rawUrl, mode);
        return true;
    } catch {
        return false;
    }
}

export { resolveSafeOutboundUrl, isPrivateOrReservedIp, stripIpv6Brackets };
