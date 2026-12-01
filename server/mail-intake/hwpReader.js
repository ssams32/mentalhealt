import zlib from 'node:zlib';
import CFB from 'cfb';
import { unzipSync, strFromU8 } from 'fflate';

const HWP_SIGNATURE = 'HWP Document File';
const FLAG_COMPRESSED = 1;
const FLAG_PASSWORD = 2;
const FLAG_DISTRIBUTION = 4;
const TAG_PARA_TEXT = 67;
const EIGHT_UNIT_CONTROLS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);

const locked = (reason) => ({ sections: [], locked: true, reason });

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
 * Reads the paragraph text of an HWP 5.0 file, following Hancom's published format. Tables come
 * out one cell paragraph per line. Password-protected and distribution-only documents are
 * encrypted with methods the format does not publish, so they are reported as locked.
 */
export function readHwp(buffer) {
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
    if (flags & FLAG_PASSWORD) return locked('HWP_PASSWORD_PROTECTED');
    if (flags & FLAG_DISTRIBUTION) return locked('HWP_DISTRIBUTION_DOCUMENT');

    const sections = [];
    for (let n = 0, raw = stream('BodyText/Section0'); raw; n += 1, raw = stream(`BodyText/Section${n}`)) {
        sections.push(sectionText(flags & FLAG_COMPRESSED ? zlib.inflateRawSync(raw) : raw));
    }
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

/**
 * Reads the paragraph text of an HWPX (OWPML) file. Encrypted packages, which list
 * encryption-data in META-INF/manifest.xml, are reported as locked.
 */
export function readHwpx(buffer) {
    const files = unzipSync(new Uint8Array(buffer));
    const manifest = files['META-INF/manifest.xml'] ? strFromU8(files['META-INF/manifest.xml']) : '';
    if (/encryption-data/.test(manifest)) return locked('HWPX_ENCRYPTED');
    const sectionNames = Object.keys(files)
        .map(name => ({ name, n: name.match(/^Contents\/section(\d+)\.xml$/)?.[1] }))
        .filter(entry => entry.n !== undefined)
        .sort((a, b) => Number(a.n) - Number(b.n));
    if (sectionNames.length === 0) throw new Error('not an HWPX document');
    return { sections: sectionNames.map(({ name }) => hwpxSectionText(strFromU8(files[name]))), locked: false };
}
