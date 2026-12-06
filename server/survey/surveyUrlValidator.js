import {
    validateOutboundBaseUrl,
    resolveSafeOutboundUrl,
    isPrivateOrReservedIp,
    stripIpv6Brackets,
} from '../security/outboundUrlValidator.js';

export function validateTrackABaseUrl(rawUrl, mode = 'mock') {
    return validateOutboundBaseUrl(rawUrl, mode, { label: 'TRACK_A_BASE_URL' });
}

export { resolveSafeOutboundUrl, isPrivateOrReservedIp, stripIpv6Brackets };
