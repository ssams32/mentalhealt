import crypto from 'node:crypto';
import zlib from 'node:zlib';
import CFB from 'cfb';
import { unzipSync, strFromU8 } from 'fflate';

const HWP_SIGNATURE = 'HWP Document File';
const FLAG_COMPRESSED = 1;
const FLAG_PASSWORD = 2;
const FLAG_DISTRIBUTION = 4;
const ENCRYPT_VERSION_AES = 4;
const HWP_RECORD_TAG_MIN = 16;
const TAG_PARA_TEXT = 67;
const EIGHT_UNIT_CONTROLS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);

const locked = (reason) => ({ sections: [], locked: true, reason });

function deriveHwp5Key(pwBuf) {
    const input = Buffer.alloc(pwBuf.length * 2);
    for (let i = 0; i < pwBuf.length; i += 1) {
        const prev = i === 0 ? 0xec : pwBuf[i - 1];
        input[i * 2] = ((prev << 1) | (prev >> 7)) & 0xff;
        input[i * 2 + 1] = pwBuf[i];
    }
    return crypto.createHash('sha1').update(input).digest().subarray(0, 16);
}

function decryptHwp5Stream(input, pwBuf) {
    const key = deriveHwp5Key(pwBuf);
    const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
    cipher.setAutoPadding(false);
    const rem = input.length % 16;
    const padded = rem === 0 ? input : Buffer.concat([input, Buffer.alloc(16 - rem, 16 - rem)]);
    const register = Buffer.alloc(16, 0);
    const output = Buffer.alloc(padded.length);
    for (let off = 0; off < padded.length; off += 16) {
        for (let bit = 0; bit < 128; bit += 1) {
            const bi = bit >> 3;
            const shift = 7 - (bit & 7);
            const inputBit = (padded[off + bi] >> shift) & 1;
            const msb = (cipher.update(register)[0] >> 7) & 1;
            const resultBit = inputBit ^ msb;
            for (let j = 0; j < 15; j += 1) register[j] = ((register[j] << 1) | (register[j + 1] >> 7)) & 0xff;
            register[15] = ((register[15] << 1) | inputBit) & 0xff;
            output[off + bi] |= (resultBit << shift);
        }
    }
    return output.subarray(0, input.length);
}

function isValidRecordStream(data) {
    if (data.length < 4) return false;
    let i = 0;
    let count = 0;
    while (i < data.length) {
        if (i + 4 > data.length) return false;
        const header = data.readUInt32LE(i);
        i += 4;
        if ((header & 0x3ff) < HWP_RECORD_TAG_MIN) return false;
        let size = header >>> 20;
        if (size === 0xfff) {
            if (i + 4 > data.length) return false;
            size = data.readUInt32LE(i);
            i += 4;
        }
        if (i + size > data.length) return false;
        i += size;
        count += 1;
    }
    return count > 0;
}

function tryDecryptHwpSections(rawSections, compressed, passwords) {
    for (const candidate of passwords) {
        if (!candidate?.value) continue;
        const pwBuf = Buffer.from(String(candidate.value), 'utf8');
        const decoded = [];
        let ok = true;
        for (const raw of rawSections) {
            try {
                const decrypted = decryptHwp5Stream(raw, pwBuf);
                const plain = compressed ? zlib.inflateRawSync(decrypted) : decrypted;
                if (!isValidRecordStream(plain)) {
                    ok = false;
                    break;
                }
                decoded.push(sectionText(plain));
            } catch {
                ok = false;
                break;
            }
        }
        if (ok) return { sections: decoded, passwordSource: candidate.source ?? null };
    }
    return null;
}

function paragraphText(data) {
    let text = '';
    for (let i = 0; i + 1 < data.length;) {
        const code = data.readUInt16LE(i);
        if (code >= 32) {
            text += String.fromCharCode(code);
            i += 2;
        } else if (EIGHT_UNIT_CONTROLS.has(code)) {
            if (code === 9) text += '\t';
            i += 16;
        } else {
            if (code === 10 || code === 13) text += '\n';
            if (code === 30 || code === 31) text += ' ';
            if (code === 24) text += '-';
            i += 2;
        }
    }
    return text;
}

function sectionText(data) {
    let text = '';
    for (let i = 0; i + 4 <= data.length;) {
        const header = data.readUInt32LE(i);
        i += 4;
        let size = header >>> 20;
        if (size === 0xfff) {
            size = data.readUInt32LE(i);
            i += 4;
        }
        if ((header & 0x3ff) === TAG_PARA_TEXT) text += paragraphText(data.subarray(i, i + size));
        i += size;
    }
    return text.replace(/\n+$/, '');
}

/**
 * Reads the paragraph text of an HWP 5.0 file. Tables come out one cell paragraph per line.
 * AES-encrypted (EncryptVersion 4) documents are tried with `passwords` ({ value, source }) in
 * order; only the winning source is returned, never the value. Distribution-only documents and
 * files that no candidate opens are reported as locked.
 */
export function readHwp(buffer, { passwords = [] } = {}) {
    const container = CFB.read(buffer, { type: 'buffer' });
    const stream = (name) => {
        const index = container.FullPaths.indexOf(`Root Entry/${name}`);
        return index < 0 ? null : Buffer.from(container.FileIndex[index].content);
    };
    const header = stream('FileHeader');
    if (!header || header.toString('latin1', 0, HWP_SIGNATURE.length) !== HWP_SIGNATURE) {
        throw new Error('not an HWP 5.0 document');
    }
    const flags = header.readUInt32LE(36);
    if (flags & FLAG_DISTRIBUTION) return locked('HWP_DISTRIBUTION_DOCUMENT');

    const rawSections = [];
    for (let n = 0, raw = stream('BodyText/Section0'); raw; n += 1, raw = stream(`BodyText/Section${n}`)) {
        rawSections.push(raw);
    }

    if (flags & FLAG_PASSWORD) {
        const encryptVersion = header.length >= 44 ? header.readUInt32LE(40) : 0;
        if (encryptVersion === ENCRYPT_VERSION_AES && rawSections.length > 0 && passwords.length > 0) {
            const opened = tryDecryptHwpSections(rawSections, Boolean(flags & FLAG_COMPRESSED), passwords);
            if (opened) return { sections: opened.sections, locked: false, passwordSource: opened.passwordSource };
        }
        return locked('HWP_PASSWORD_PROTECTED');
    }

    const sections = rawSections.map(raw => sectionText(flags & FLAG_COMPRESSED ? zlib.inflateRawSync(raw) : raw));
    return { sections, locked: false };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXmlText(text) {
    return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, dec, name) => {
        if (hex) return String.fromCodePoint(parseInt(hex, 16));
        if (dec) return String.fromCodePoint(Number(dec));
        return ENTITIES[name] ?? whole;
    });
}

function runText(inner) {
    return decodeXmlText(inner
        .replace(/<hp:tab\b[^>]*\/>/g, '\t')
        .replace(/<hp:lineBreak\b[^>]*\/>/g, '\n')
        .replace(/<[^>]+>/g, ''));
}

function hwpxSectionText(xml) {
    return xml.split('</hp:p>')
        .map(paragraph => [...paragraph.matchAll(/<hp:t(?:\s[^>]*)?>([\s\S]*?)<\/hp:t>/g)].map(m => runText(m[1])).join(''))
        .filter(Boolean)
        .join('\n');
}

function xmlAttr(tag, name) {
    const match = tag.match(new RegExp(`(?:^|\\s)(?:[\\w-]+:)?${name}="([^"]*)"`));
    return match ? decodeXmlText(match[1]) : null;
}

function parseHwpxEncryptionEntries(manifest) {
    const entries = new Map();
    const entryRe = /<(?:[\w-]+:)?file-entry\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?file-entry>/g;
    for (const [, entryAttrs, body] of manifest.matchAll(entryRe)) {
        const encTag = body.match(/<(?:[\w-]+:)?encryption-data\b([^>]*)>/)?.[1];
        if (!encTag) continue;
        const fullPath = xmlAttr(entryAttrs, 'full-path');
        const checksum = xmlAttr(encTag, 'checksum');
        const algTag = body.match(/<(?:[\w-]+:)?algorithm\b([^>]*)\/?>/)?.[1];
        const keyTag = body.match(/<(?:[\w-]+:)?key-derivation\b([^>]*)\/?>/)?.[1];
        if (!fullPath || !checksum || !algTag || !keyTag) continue;
        const algName = xmlAttr(algTag, 'algorithm-name') || '';
        const iv = xmlAttr(algTag, 'initialisation-vector');
        const salt = xmlAttr(keyTag, 'salt');
        if (!/aes256-cbc/i.test(algName) || !iv || !salt) continue;
        const iterations = Number(xmlAttr(keyTag, 'iteration-count')) || 1024;
        const keySize = Number(xmlAttr(keyTag, 'key-size')) || 32;
        entries.set(fullPath, {
            checksum,
            iv: Buffer.from(iv, 'base64'),
            salt: Buffer.from(salt, 'base64'),
            iterations,
            keySize,
        });
    }
    return entries;
}

function inflatePaddedRaw(padded) {
    const minCut = Math.max(1, padded.length - 16);
    for (let cut = padded.length; cut >= minCut; cut -= 1) {
        try {
            return zlib.inflateRawSync(padded.subarray(0, cut));
        } catch {
            if (cut > minCut && padded[cut - 1] !== 0) break;
        }
    }
    return null;
}

function decryptHwpxEntry(cipherBytes, meta, startKey) {
    if (cipherBytes.length === 0 || cipherBytes.length % 16 !== 0) return null;
    try {
        const key = crypto.pbkdf2Sync(startKey, meta.salt, meta.iterations, meta.keySize, 'sha1');
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, meta.iv);
        decipher.setAutoPadding(false);
        const padded = Buffer.concat([decipher.update(cipherBytes), decipher.final()]);
        const plain = inflatePaddedRaw(padded);
        if (!plain) return null;
        const digest = crypto.createHash('sha256').update(plain.subarray(0, Math.min(1024, plain.length))).digest('base64');
        return digest === meta.checksum ? plain : null;
    } catch {
        return null;
    }
}

function tryDecryptHwpxSections(files, sectionNames, encryptedEntries, passwords) {
    if (!sectionNames.some(({ name }) => encryptedEntries.has(name))) return null;
    for (const candidate of passwords) {
        if (!candidate?.value) continue;
        const startKey = crypto.createHash('sha256').update(String(candidate.value), 'utf8').digest();
        const sections = [];
        let ok = true;
        for (const { name } of sectionNames) {
            const meta = encryptedEntries.get(name);
            if (!meta) {
                sections.push(hwpxSectionText(strFromU8(files[name])));
                continue;
            }
            const plain = decryptHwpxEntry(Buffer.from(files[name]), meta, startKey);
            if (!plain) {
                ok = false;
                break;
            }
            sections.push(hwpxSectionText(plain.toString('utf8')));
        }
        if (ok) return { sections, passwordSource: candidate.source ?? null };
    }
    return null;
}

/**
 * Reads the paragraph text of an HWPX (OWPML) file. Encrypted packages, which list
 * encryption-data in META-INF/manifest.xml, are tried with `passwords` ({ value, source }) in
 * order; only the winning source is returned, never the value.
 */
export function readHwpx(buffer, { passwords = [] } = {}) {
    const files = unzipSync(new Uint8Array(buffer));
    const manifest = files['META-INF/manifest.xml'] ? strFromU8(files['META-INF/manifest.xml']) : '';
    const sectionNames = Object.keys(files)
        .map(name => ({ name, n: name.match(/^Contents\/section(\d+)\.xml$/)?.[1] }))
        .filter(entry => entry.n !== undefined)
        .sort((a, b) => Number(a.n) - Number(b.n));
    if (/encryption-data/.test(manifest)) {
        if (sectionNames.length > 0 && passwords.length > 0) {
            const encryptedEntries = parseHwpxEncryptionEntries(manifest);
            const opened = tryDecryptHwpxSections(files, sectionNames, encryptedEntries, passwords);
            if (opened) return { sections: opened.sections, locked: false, passwordSource: opened.passwordSource };
        }
        return locked('HWPX_ENCRYPTED');
    }
    if (sectionNames.length === 0) throw new Error('not an HWPX document');
    return { sections: sectionNames.map(({ name }) => hwpxSectionText(strFromU8(files[name]))), locked: false };
}
