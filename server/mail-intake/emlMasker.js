export function maskSensitiveMailText(rawText) {
    if (typeof rawText !== 'string' || rawText.length === 0) return '';
    return rawText
        .replace(/(\d{6})(?:\s|&nbsp;|&#160;)*-(?:\s|&nbsp;|&#160;)*([1-8])\d{6}/gi, '$1-*******')
        .replace(
            /((?:비밀번호|비번|암호|패스워드|password|pw)(?:&nbsp;|&#160;|\s|<\/?(?:span|b|strong|em|font)[^>]*>)*[:：=](?:&nbsp;|&#160;|\s|<\/?(?:span|b|strong|em|font)[^>]*>)*)([^\s\r\n,;/<>&"]+)/gi,
            '$1[마스킹됨]',
        );
}

function normalizeCharsetLabel(rawCharset) {
    const cleaned = String(rawCharset || 'utf-8').trim().replace(/^["']|["']$/g, '').toLowerCase();
    if (!cleaned || cleaned === 'utf8' || cleaned === 'utf-8' || cleaned === 'us-ascii' || cleaned === 'ascii') {
        return { decoderLabel: 'utf-8', isUtf8Compatible: true };
    }
    if (
        cleaned === 'euc-kr'
        || cleaned === 'euckr'
        || cleaned === 'ks_c_5601-1987'
        || cleaned === 'ks-c-5601-1987'
        || cleaned === 'ksc5601'
        || cleaned === 'cp949'
        || cleaned === 'ms949'
        || cleaned === 'x-windows-949'
    ) {
        return { decoderLabel: 'euc-kr', isUtf8Compatible: false };
    }
    return { decoderLabel: cleaned, isUtf8Compatible: false };
}

function decodeMimeTextBytes(buf, rawCharset) {
    const { decoderLabel, isUtf8Compatible } = normalizeCharsetLabel(rawCharset);
    try {
        const text = new TextDecoder(decoderLabel, { fatal: false }).decode(buf);
        return { text, isUtf8Compatible };
    } catch {
        return { text: buf.toString('utf8'), isUtf8Compatible: true };
    }
}

function decodeQuotedPrintableToBuffer(qpLatin1) {
    const stripped = qpLatin1.replace(/=[ \t]*\r?\n/g, '');
    const bytes = [];
    for (let i = 0; i < stripped.length; i += 1) {
        const ch = stripped[i];
        if (ch === '=' && i + 2 < stripped.length) {
            const hex = stripped.slice(i + 1, i + 3);
            if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
                bytes.push(parseInt(hex, 16));
                i += 2;
                continue;
            }
        }
        bytes.push(stripped.charCodeAt(i) & 0xff);
    }
    return Buffer.from(bytes);
}

function encodeBufferToQuotedPrintable(buf, lineEnding) {
    const rawLatin1 = buf.toString('latin1');
    const sourceLines = rawLatin1.split(/\r?\n/);
    const encodedLines = [];
    for (const srcLine of sourceLines) {
        let current = '';
        for (let i = 0; i < srcLine.length; i += 1) {
            const code = srcLine.charCodeAt(i) & 0xff;
            const isLast = i === srcLine.length - 1;
            const isTrailingSpace = isLast && (code === 0x20 || code === 0x09);
            const isLiteral = !isTrailingSpace && (
                code === 0x09
                || code === 0x20
                || (code >= 0x21 && code <= 0x7e && code !== 0x3d)
            );
            const token = isLiteral
                ? String.fromCharCode(code)
                : `=${code.toString(16).toUpperCase().padStart(2, '0')}`;
            if (current.length + token.length > 75) {
                encodedLines.push(`${current}=`);
                current = token;
            } else {
                current += token;
            }
        }
        encodedLines.push(current);
    }
    return encodedLines.join(lineEnding);
}

function wrapBase64(b64, lineEnding) {
    if (!b64) return '';
    const chunks = [];
    for (let i = 0; i < b64.length; i += 76) {
        chunks.push(b64.slice(i, i + 76));
    }
    return chunks.join(lineEnding);
}

function parseMimeHeaders(headerBlockLatin1) {
    const unfolded = headerBlockLatin1.replace(/\r?\n[ \t]+/g, ' ');
    const map = {};
    for (const line of unfolded.split(/\r?\n/)) {
        const colonIdx = line.indexOf(':');
        if (colonIdx <= 0) continue;
        const name = line.slice(0, colonIdx).trim().toLowerCase();
        const val = line.slice(colonIdx + 1).trim();
        map[name] = map[name] ? `${map[name]}; ${val}` : val;
    }
    const contentTypeRaw = map['content-type'] || 'text/plain';
    const mimeType = (contentTypeRaw.split(';')[0] || 'text/plain').trim().toLowerCase();
    const boundaryMatch = contentTypeRaw.match(/boundary\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i);
    const charsetMatch = contentTypeRaw.match(/charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i);
    return {
        mimeType,
        boundary: boundaryMatch ? (boundaryMatch[1] ?? boundaryMatch[2] ?? boundaryMatch[3] ?? '') : '',
        charset: charsetMatch ? (charsetMatch[1] ?? charsetMatch[2] ?? charsetMatch[3] ?? '') : '',
        transferEncoding: (map['content-transfer-encoding'] || '').split(';')[0].trim().toLowerCase(),
    };
}

function decodeRfc2047Word(charset, encoding, payload) {
    let buf;
    if (encoding.toUpperCase() === 'B') {
        buf = Buffer.from(payload, 'base64');
    } else {
        const qp = payload.replace(/_/g, ' ');
        buf = decodeQuotedPrintableToBuffer(qp);
    }
    return decodeMimeTextBytes(buf, charset).text;
}

function maskHeaderBlockLatin1(headerBlockLatin1) {
    const joinedWords = headerBlockLatin1.replace(
        /(=\?[^?]+\?[BbQq]\?[^?]*\?=)\r?\n?[ \t]+(?==\?[^?]+\?[BbQq]\?[^?]*\?=)/g,
        '$1',
    );
    const withDecodedWordsMasked = joinedWords.replace(
        /(?:=\?([^?]+)\?([BbQq])\?([^?]*)\?=)+/g,
        (fullMatch) => {
            const wordRegex = /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g;
            let combined = '';
            let m;
            while ((m = wordRegex.exec(fullMatch)) !== null) {
                combined += decodeRfc2047Word(m[1], m[2], m[3]);
            }
            const masked = maskSensitiveMailText(combined);
            if (masked === combined) return fullMatch;
            return `=?UTF-8?B?${Buffer.from(masked, 'utf8').toString('base64')}?=`;
        },
    );
    const utf8Headers = Buffer.from(withDecodedWordsMasked, 'latin1').toString('utf8');
    const maskedPlain = maskSensitiveMailText(utf8Headers);
    if (maskedPlain === utf8Headers) {
        return withDecodedWordsMasked;
    }
    return Buffer.from(maskedPlain, 'utf8').toString('latin1');
}

function rewriteHeaderCharsetToUtf8(headerBlockLatin1) {
    if (/charset\s*=/i.test(headerBlockLatin1)) {
        return headerBlockLatin1.replace(
            /charset\s*=\s*(?:"[^"]+"|'[^']+'|[^;\s\r\n]+)/i,
            'charset="UTF-8"',
        );
    }
    return headerBlockLatin1;
}

function splitMultipartBody(bodyLatin1, boundary, depth) {
    const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const delimRegex = new RegExp(`(^|\\r?\\n)(--${escaped}(?:--)?[ \\t]*)(?=\\r?\\n|$)`, 'g');
    const markers = [];
    let match;
    while ((match = delimRegex.exec(bodyLatin1)) !== null) {
        const leadingLen = match[1].length;
        const markerStart = match.index + leadingLen;
        const markerEnd = markerStart + match[2].length;
        const isClosing = match[2].trimEnd().endsWith('--');
        markers.push({ matchStart: match.index, leading: match[1], markerText: match[2], markerStart, markerEnd, isClosing });
    }
    if (markers.length === 0) return null;

    let out = bodyLatin1.slice(0, markers[0].markerStart);
    for (let i = 0; i < markers.length; i += 1) {
        const cur = markers[i];
        out += cur.markerText;
        if (cur.isClosing || i + 1 >= markers.length) {
            const tailStart = cur.markerEnd;
            const nextPos = i + 1 < markers.length ? markers[i + 1].markerStart : bodyLatin1.length;
            out += bodyLatin1.slice(tailStart, nextPos);
            if (cur.isClosing && i + 1 < markers.length) {
                continue;
            }
            if (cur.isClosing) {
                out += bodyLatin1.slice(nextPos);
                break;
            }
        } else {
            const next = markers[i + 1];
            let partStart = cur.markerEnd;
            let leadingNewline = '';
            if (bodyLatin1.startsWith('\r\n', partStart)) {
                leadingNewline = '\r\n';
                partStart += 2;
            } else if (bodyLatin1.startsWith('\n', partStart)) {
                leadingNewline = '\n';
                partStart += 1;
            }
            const partSlice = bodyLatin1.slice(partStart, next.matchStart);
            out += leadingNewline + maskMimeEntityLatin1(partSlice, depth + 1) + next.leading;
        }
    }
    return out;
}

function maskMimeEntityLatin1(entityLatin1, depth = 0) {
    if (depth > 12 || !entityLatin1) return entityLatin1;
    const sepMatch = entityLatin1.match(/\r?\n\r?\n/);
    if (!sepMatch) {
        const asUtf8 = Buffer.from(entityLatin1, 'latin1').toString('utf8');
        const masked = maskSensitiveMailText(asUtf8);
        return masked === asUtf8 ? entityLatin1 : Buffer.from(masked, 'utf8').toString('latin1');
    }

    const sepIdx = sepMatch.index;
    const sepStr = sepMatch[0];
    const lineEnding = sepStr.includes('\r\n') ? '\r\n' : '\n';
    let headerBlock = maskHeaderBlockLatin1(entityLatin1.slice(0, sepIdx));
    const bodyBlock = entityLatin1.slice(sepIdx + sepStr.length);
    const { mimeType, boundary, charset, transferEncoding } = parseMimeHeaders(headerBlock);

    if (mimeType.startsWith('multipart/') && boundary) {
        const rebuilt = splitMultipartBody(bodyBlock, boundary, depth);
        if (rebuilt !== null) {
            return `${headerBlock}${sepStr}${rebuilt}`;
        }
    }

    if (mimeType === 'message/rfc822') {
        if (transferEncoding === 'base64') {
            const innerBuf = Buffer.from(bodyBlock.replace(/\s+/g, ''), 'base64');
            const maskedInner = maskMimeEntityLatin1(innerBuf.toString('latin1'), depth + 1);
            if (maskedInner === innerBuf.toString('latin1')) return `${headerBlock}${sepStr}${bodyBlock}`;
            const trailingNewline = /\r?\n$/.test(bodyBlock) ? lineEnding : '';
            return `${headerBlock}${sepStr}${wrapBase64(Buffer.from(maskedInner, 'latin1').toString('base64'), lineEnding)}${trailingNewline}`;
        }
        if (transferEncoding === 'quoted-printable') {
            const innerBuf = decodeQuotedPrintableToBuffer(bodyBlock);
            const maskedInner = maskMimeEntityLatin1(innerBuf.toString('latin1'), depth + 1);
            if (maskedInner === innerBuf.toString('latin1')) return `${headerBlock}${sepStr}${bodyBlock}`;
            return `${headerBlock}${sepStr}${encodeBufferToQuotedPrintable(Buffer.from(maskedInner, 'latin1'), lineEnding)}`;
        }
        return `${headerBlock}${sepStr}${maskMimeEntityLatin1(bodyBlock, depth + 1)}`;
    }

    if (mimeType.startsWith('text/')) {
        if (transferEncoding === 'base64') {
            const cleanB64 = bodyBlock.replace(/[^A-Za-z0-9+/=]/g, '');
            const decodedBytes = Buffer.from(cleanB64, 'base64');
            const { text, isUtf8Compatible } = decodeMimeTextBytes(decodedBytes, charset);
            const masked = maskSensitiveMailText(text);
            if (masked === text) {
                return `${headerBlock}${sepStr}${bodyBlock}`;
            }
            if (!isUtf8Compatible) {
                headerBlock = rewriteHeaderCharsetToUtf8(headerBlock);
            }
            const trailingNewline = /\r?\n$/.test(bodyBlock) ? lineEnding : '';
            const reencoded = wrapBase64(Buffer.from(masked, 'utf8').toString('base64'), lineEnding);
            return `${headerBlock}${sepStr}${reencoded}${trailingNewline}`;
        }

        if (transferEncoding === 'quoted-printable') {
            const decodedBytes = decodeQuotedPrintableToBuffer(bodyBlock);
            const { text, isUtf8Compatible } = decodeMimeTextBytes(decodedBytes, charset);
            const masked = maskSensitiveMailText(text);
            if (masked === text) {
                return `${headerBlock}${sepStr}${bodyBlock}`;
            }
            if (!isUtf8Compatible) {
                headerBlock = rewriteHeaderCharsetToUtf8(headerBlock);
            }
            const trailingNewline = /\r?\n$/.test(bodyBlock) ? lineEnding : '';
            const reencoded = encodeBufferToQuotedPrintable(Buffer.from(masked, 'utf8'), lineEnding);
            return `${headerBlock}${sepStr}${reencoded}${trailingNewline}`;
        }

        const rawBytes = Buffer.from(bodyBlock, 'latin1');
        const { text, isUtf8Compatible } = decodeMimeTextBytes(rawBytes, charset);
        const masked = maskSensitiveMailText(text);
        if (masked === text) {
            return `${headerBlock}${sepStr}${bodyBlock}`;
        }
        if (!isUtf8Compatible) {
            headerBlock = rewriteHeaderCharsetToUtf8(headerBlock);
        }
        return `${headerBlock}${sepStr}${Buffer.from(masked, 'utf8').toString('latin1')}`;
    }

    return `${headerBlock}${sepStr}${bodyBlock}`;
}

export function maskSensitiveEmlBuffer(rawInput) {
    if (rawInput === null || rawInput === undefined) return Buffer.alloc(0);
    const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(String(rawInput), 'utf8');
    if (buf.length === 0) return Buffer.alloc(0);
    const maskedLatin1 = maskMimeEntityLatin1(buf.toString('latin1'), 0);
    return Buffer.from(maskedLatin1, 'latin1');
}

export function maskSensitiveEml(rawInput) {
    return maskSensitiveEmlBuffer(rawInput).toString('utf8');
}
