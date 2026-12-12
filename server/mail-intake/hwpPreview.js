import zlib from 'node:zlib';
import CFB from 'cfb';
import { unzipSync, strFromU8 } from 'fflate';

const HWP_SIGNATURE = 'HWP Document File';
const FLAG_COMPRESSED = 1;
const FLAG_PASSWORD = 2;
const FLAG_DISTRIBUTION = 4;

const TAG_BIN_DATA = 18;
const TAG_CHAR_SHAPE = 21;
const TAG_PARA_SHAPE = 25;
const TAG_PARA_HEADER = 66;
const TAG_PARA_TEXT = 67;
const TAG_PARA_CHAR_SHAPE = 68;
const TAG_PARA_LINE_SEG = 69;
const TAG_CTRL_HEADER = 71;
const TAG_LIST_HEADER = 72;
const TAG_TABLE = 77;
const TAG_SHAPE_COMPONENT_PICTURE = 85;

const EIGHT_UNIT_CONTROLS = new Set([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
]);
const KNOWN_CTRL_IDS = new Set([
    'tbl ', 'gso ', '$pic', '$con', '$rec', 'secd', 'cold',
    'head', 'foot', 'fn  ', 'en  ', 'atno', 'pghd', 'pgnp', 'pgct', 'bokm', 'eqed', 'form',
]);
const NON_BODY_CTRL_IDS = new Set(['head', 'foot', 'fn  ', 'en  ', 'pghd', 'pgnp', 'pgct', 'bokm']);

export const DEFAULT_MAX_PREVIEW_SECTION_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_PREVIEW_TOTAL_BYTES = 48 * 1024 * 1024;
export const DEFAULT_MAX_PREVIEW_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_PREVIEW_PAGES = 100;
const A4_PAGE_LINE_BUDGET = 42;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const GIF87_MAGIC = Buffer.from('GIF87a', 'ascii');
const GIF89_MAGIC = Buffer.from('GIF89a', 'ascii');
const RIFF_MAGIC = Buffer.from('RIFF', 'ascii');
const WEBP_MAGIC = Buffer.from('WEBP', 'ascii');
const BMP_MAGIC = Buffer.from('BM', 'ascii');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function resolvePreviewLimits(options = {}) {
    const hasExplicitMax = Number.isFinite(options.maxOutputLength) && options.maxOutputLength > 0;
    const maxSectionBytes = hasExplicitMax
        ? Math.floor(options.maxOutputLength)
        : DEFAULT_MAX_PREVIEW_SECTION_BYTES;
    const maxTotalBytes =
        Number.isFinite(options.maxTotalOutputLength) && options.maxTotalOutputLength > 0
            ? Math.floor(options.maxTotalOutputLength)
            : hasExplicitMax
                ? maxSectionBytes
                : DEFAULT_MAX_PREVIEW_TOTAL_BYTES;
    const maxImageBytes =
        Number.isFinite(options.maxImageBytes) && options.maxImageBytes > 0
            ? Math.floor(options.maxImageBytes)
            : Math.min(DEFAULT_MAX_PREVIEW_IMAGE_BYTES, maxTotalBytes);
    return { maxSectionBytes, maxTotalBytes, maxImageBytes };
}

function isOutputLimitError(err) {
    return Boolean(
        err &&
            (err.code === 'ERR_BUFFER_TOO_LARGE' ||
                err instanceof RangeError ||
                /maxOutputLength|OUTPUT_LIMIT_EXCEEDED/i.test(err.message || '')),
    );
}

export function detectRasterImageMime(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
    if (buffer.subarray(0, 8).equals(PNG_MAGIC)) return 'image/png';
    if (buffer.subarray(0, 3).equals(JPEG_MAGIC)) return 'image/jpeg';
    if (buffer.subarray(0, 6).equals(GIF87_MAGIC) || buffer.subarray(0, 6).equals(GIF89_MAGIC)) {
        return 'image/gif';
    }
    if (buffer.subarray(0, 4).equals(RIFF_MAGIC) && buffer.subarray(8, 12).equals(WEBP_MAGIC)) {
        return 'image/webp';
    }
    if (buffer.length >= 26 && buffer.subarray(0, 2).equals(BMP_MAGIC)) {
        return 'image/bmp';
    }
    return null;
}

function toRasterDataUrl(buffer) {
    const mime = detectRasterImageMime(buffer);
    if (!mime) return null;
    return `data:${mime};base64,${buffer.toString('base64')}`;
}

function parseHwpRecords(data) {
    const records = [];
    for (let i = 0; i + 4 <= data.length; ) {
        const header = data.readUInt32LE(i);
        i += 4;
        const tag = header & 0x3ff;
        const level = (header >>> 10) & 0x3ff;
        let size = header >>> 20;
        if (size === 0xfff) {
            if (i + 4 > data.length) break;
            size = data.readUInt32LE(i);
            i += 4;
        }
        if (i + size > data.length) break;
        records.push({ tag, level, size, data: data.subarray(i, i + size) });
        i += size;
    }
    return records;
}

function inflateStreamWithBudget(raw, compressed, budget) {
    if (budget <= 0 && raw.length > 0) {
        throw new RangeError('OUTPUT_LIMIT_EXCEEDED');
    }
    if (!compressed) {
        if (raw.length > budget) {
            throw new RangeError('OUTPUT_LIMIT_EXCEEDED');
        }
        return raw;
    }
    try {
        return zlib.inflateRawSync(raw, { maxOutputLength: budget });
    } catch (err) {
        if (isOutputLimitError(err)) {
            throw new RangeError('OUTPUT_LIMIT_EXCEEDED');
        }
        throw err;
    }
}

function decodeHwpCtrlId(buf, offset = 0) {
    if (offset + 4 > buf.length) return '';
    const b0 = buf[offset];
    const b1 = buf[offset + 1];
    const b2 = buf[offset + 2];
    const b3 = buf[offset + 3];
    const le = String.fromCharCode(b3, b2, b1, b0);
    if (KNOWN_CTRL_IDS.has(le)) return le;
    const be = String.fromCharCode(b0, b1, b2, b3);
    if (KNOWN_CTRL_IDS.has(be)) return be;
    return le;
}

function parseHwpDocInfo(docInfoPlain) {
    const binDataEntries = [];
    const charShapes = [];
    const paraShapes = [];
    if (!docInfoPlain || docInfoPlain.length === 0) {
        return { binDataEntries, charShapes, paraShapes };
    }
    for (const rec of parseHwpRecords(docInfoPlain)) {
        if (rec.tag === TAG_BIN_DATA && rec.data.length >= 2) {
            const flags = rec.data.readUInt16LE(0);
            const binType = flags & 0x0f;
            const compressMode = (flags >>> 4) & 0x03;
            if (binType === 1 && rec.data.length >= 6) {
                const binDataId = rec.data.readUInt16LE(2);
                const extLen = rec.data.readUInt16LE(4);
                const extEnd = Math.min(rec.data.length, 6 + extLen * 2);
                const ext = rec.data.subarray(6, extEnd).toString('utf16le').replace(/\0/g, '').trim();
                binDataEntries.push({ binType, compressMode, binDataId, ext });
            } else {
                binDataEntries.push({ binType, compressMode, binDataId: binDataEntries.length + 1, ext: '' });
            }
        } else if (rec.tag === TAG_CHAR_SHAPE && rec.data.length >= 50) {
            const baseSize = rec.data.readInt32LE(42);
            const attr = rec.data.readUInt32LE(46);
            const fontSizePt = baseSize >= 400 && baseSize <= 7200 ? Math.round(baseSize / 10) / 10 : undefined;
            const bold = (attr & 0x02) !== 0;
            charShapes.push({ fontSizePt, bold });
        } else if (rec.tag === TAG_PARA_SHAPE && rec.data.length >= 4) {
            const attr1 = rec.data.readUInt32LE(0);
            const alignCode = (attr1 >>> 2) & 0x07;
            const align =
                alignCode === 1
                    ? 'left'
                    : alignCode === 2
                        ? 'right'
                        : alignCode === 3
                            ? 'center'
                            : 'justify';
            paraShapes.push({ align });
        }
    }
    return { binDataEntries, charShapes, paraShapes };
}

function loadHwpBinDataImage(container, docCompressed, binDataEntries, binItemId, imageBudgetState) {
    if (!Number.isInteger(binItemId) || binItemId < 1) return null;
    const entry = binDataEntries[binItemId - 1] || {
        binType: 1,
        compressMode: 0,
        binDataId: binItemId,
        ext: '',
    };
    const hexId = Number(entry.binDataId || binItemId)
        .toString(16)
        .toUpperCase()
        .padStart(4, '0');
    const prefixLower = `root entry/bindata/bin${hexId.toLowerCase()}`;

    let matchedIndex = -1;
    for (let idx = 0; idx < container.FullPaths.length; idx += 1) {
        const fullLower = String(container.FullPaths[idx] || '').toLowerCase();
        if (fullLower === prefixLower || fullLower.startsWith(`${prefixLower}.`)) {
            matchedIndex = idx;
            break;
        }
    }
    if (matchedIndex < 0) return null;

    const raw = Buffer.from(container.FileIndex[matchedIndex].content || []);
    if (raw.length === 0) return null;

    const remaining = imageBudgetState.remaining;
    if (remaining <= 0) return null;

    let candidate = null;
    const shouldTryRawFirst = entry.compressMode === 2 || (!docCompressed && entry.compressMode === 0);
    if (shouldTryRawFirst && raw.length <= remaining && detectRasterImageMime(raw)) {
        candidate = raw;
    }
    if (!candidate && entry.compressMode !== 2) {
        if (detectRasterImageMime(raw) && raw.length <= remaining && entry.compressMode === 0) {
            candidate = raw;
        } else {
            try {
                const inflated = zlib.inflateRawSync(raw, { maxOutputLength: remaining });
                if (detectRasterImageMime(inflated)) {
                    candidate = inflated;
                }
            } catch (err) {
                if (isOutputLimitError(err)) {
                    throw new RangeError('OUTPUT_LIMIT_EXCEEDED');
                }
            }
        }
    }
    if (!candidate && raw.length <= remaining && detectRasterImageMime(raw)) {
        candidate = raw;
    }
    if (!candidate) return null;

    imageBudgetState.remaining -= candidate.length;
    return toRasterDataUrl(candidate);
}

function decodeHwpParagraphText(data) {
    let text = '';
    let hasFormFeed = false;
    for (let i = 0; i + 1 < data.length; ) {
        const code = data.readUInt16LE(i);
        if (code >= 32) {
            text += String.fromCharCode(code);
            i += 2;
        } else if (EIGHT_UNIT_CONTROLS.has(code)) {
            if (code === 9) text += '\t';
            i += 16;
        } else {
            if (code === 10) text += '\n';
            else if (code === 12) hasFormFeed = true;
            else if (code === 13) {
                if (i + 2 < data.length) text += '\n';
            } else if (code === 24) text += '-';
            else if (code === 30 || code === 31) text += ' ';
            i += 2;
        }
    }
    return { text: text.replace(/\n+$/, ''), hasFormFeed };
}

function normalizeTableGrid(rowCountHint, colCountHint, rawCells) {
    let maxRow = Math.max(1, Number(rowCountHint) || 0);
    let maxCol = Math.max(1, Number(colCountHint) || 0);
    for (const cell of rawCells) {
        maxRow = Math.max(maxRow, cell.row + cell.rowSpan);
        maxCol = Math.max(maxCol, cell.col + cell.colSpan);
    }
    maxRow = Math.min(maxRow, 500);
    maxCol = Math.min(maxCol, 64);

    const occupied = Array.from({ length: maxRow }, () => Array(maxCol).fill(false));
    const cellAtStart = new Map();

    for (const cell of rawCells) {
        let r = Math.max(0, Math.min(cell.row, maxRow - 1));
        let c = Math.max(0, Math.min(cell.col, maxCol - 1));
        if (occupied[r][c]) {
            let placed = false;
            for (let scanR = r; scanR < maxRow && !placed; scanR += 1) {
                for (let scanC = 0; scanC < maxCol; scanC += 1) {
                    if (!occupied[scanR][scanC]) {
                        r = scanR;
                        c = scanC;
                        placed = true;
                        break;
                    }
                }
            }
            if (!placed) continue;
        }
        const rowSpan = Math.max(1, Math.min(cell.rowSpan || 1, maxRow - r));
        let maxAvailColSpan = 1;
        while (
            maxAvailColSpan < Math.min(cell.colSpan || 1, maxCol - c) &&
            !occupied[r][c + maxAvailColSpan]
        ) {
            maxAvailColSpan += 1;
        }
        const colSpan = Math.max(1, maxAvailColSpan);

        for (let dr = 0; dr < rowSpan; dr += 1) {
            for (let dc = 0; dc < colSpan; dc += 1) {
                occupied[r + dr][c + dc] = true;
            }
        }
        cellAtStart.set(`${r}:${c}`, {
            row: r,
            col: c,
            rowSpan,
            colSpan,
            ...(cell.width ? { width: cell.width } : {}),
            blocks: cell.blocks.length > 0 ? cell.blocks : [{ kind: 'paragraph', text: '' }],
        });
    }

    const covered = Array.from({ length: maxRow }, () => Array(maxCol).fill(false));
    const rows = [];
    for (let r = 0; r < maxRow; r += 1) {
        const rowCells = [];
        for (let c = 0; c < maxCol; c += 1) {
            if (covered[r][c]) continue;
            const existing = cellAtStart.get(`${r}:${c}`);
            if (existing) {
                for (let dr = 0; dr < existing.rowSpan; dr += 1) {
                    for (let dc = 0; dc < existing.colSpan; dc += 1) {
                        if (dr !== 0 || dc !== 0) {
                            covered[r + dr][c + dc] = true;
                        }
                    }
                }
                rowCells.push(existing);
            } else {
                rowCells.push({
                    row: r,
                    col: c,
                    rowSpan: 1,
                    colSpan: 1,
                    blocks: [{ kind: 'paragraph', text: '' }],
                });
            }
        }
        rows.push(rowCells);
    }

    return {
        kind: 'table',
        rowCount: maxRow,
        colCount: maxCol,
        rows,
    };
}

function parseHwpCellAttributes(buf, rowCount, colCount, fallbackIndex) {
    const candidates = buf.length === 32 ? [6, 8] : [8, 6];
    for (const offset of candidates) {
        if (offset + 16 > buf.length) continue;
        const col = buf.readUInt16LE(offset);
        const row = buf.readUInt16LE(offset + 2);
        const colSpan = buf.readUInt16LE(offset + 4);
        const rowSpan = buf.readUInt16LE(offset + 6);
        const width = buf.readUInt32LE(offset + 8);
        if (
            colSpan >= 1 &&
            rowSpan >= 1 &&
            col < Math.max(colCount, 1) + 16 &&
            row < Math.max(rowCount, 1) + 256 &&
            (colCount === 0 || col + colSpan <= colCount) &&
            (rowCount === 0 || row + rowSpan <= rowCount)
        ) {
            return { row, col, rowSpan, colSpan, width };
        }
    }
    const safeCols = Math.max(1, colCount || 1);
    return {
        row: Math.floor(fallbackIndex / safeCols),
        col: fallbackIndex % safeCols,
        rowSpan: 1,
        colSpan: 1,
        width: 0,
    };
}

function parseHwpBlockSequence(records, startIdx, endIdx, baseLevel, ctx, isTopLevel = false) {
    const entries = [];
    let idx = startIdx;
    let prevTopVertPos = null;

    while (idx < endIdx) {
        const rec = records[idx];
        if (rec.tag === TAG_PARA_HEADER && rec.level === baseLevel) {
            const paraLevel = rec.level;
            let paraShapeId = null;
            let pageBreakBefore = false;
            if (rec.data.length >= 12) {
                paraShapeId = rec.data.readUInt16LE(8);
                const divideType = rec.data[11];
                if ((divideType & 0x04) !== 0 || (divideType & 0x01) !== 0) {
                    pageBreakBefore = true;
                }
            }

            idx += 1;
            let paraText = '';
            let hasTextRecord = false;
            let firstCharShapeId = null;
            let lineVertPos = null;
            const attachedBlocks = [];

            while (idx < endIdx) {
                const sub = records[idx];
                if (sub.level < paraLevel) break;
                if (sub.level === paraLevel && sub.tag === TAG_PARA_HEADER) break;
                if (sub.level === paraLevel && sub.tag === TAG_LIST_HEADER) break;

                if (sub.tag === TAG_PARA_TEXT && (sub.level === paraLevel || sub.level === paraLevel + 1)) {
                    const decoded = decodeHwpParagraphText(sub.data);
                    paraText += decoded.text;
                    hasTextRecord = true;
                    if (decoded.hasFormFeed) pageBreakBefore = true;
                    idx += 1;
                } else if (
                    sub.tag === TAG_PARA_CHAR_SHAPE &&
                    (sub.level === paraLevel || sub.level === paraLevel + 1)
                ) {
                    if (sub.data.length >= 8 && firstCharShapeId === null) {
                        firstCharShapeId = sub.data.readUInt32LE(4);
                    }
                    idx += 1;
                } else if (
                    sub.tag === TAG_PARA_LINE_SEG &&
                    (sub.level === paraLevel || sub.level === paraLevel + 1)
                ) {
                    if (sub.data.length >= 8 && lineVertPos === null) {
                        lineVertPos = sub.data.readInt32LE(4);
                    }
                    idx += 1;
                } else if (sub.tag === TAG_CTRL_HEADER) {
                    const ctrlLevel = sub.level;
                    const ctrlId = decodeHwpCtrlId(sub.data, 0);
                    let ctrlEnd = idx + 1;
                    while (ctrlEnd < endIdx && records[ctrlEnd].level > ctrlLevel) {
                        ctrlEnd += 1;
                    }
                    if (ctrlId === 'tbl ') {
                        const tableBlock = parseHwpTableControl(records, idx + 1, ctrlEnd, ctrlLevel, ctx);
                        if (tableBlock) attachedBlocks.push(tableBlock);
                    } else if (ctrlId === 'gso ' || ctrlId === '$pic') {
                        const gsoBlocks = parseHwpPictureOrShapeControl(records, idx + 1, ctrlEnd, ctrlLevel, ctx);
                        attachedBlocks.push(...gsoBlocks);
                    } else if (!NON_BODY_CTRL_IDS.has(ctrlId)) {
                        const nested = parseHwpBlockSequence(records, idx + 1, ctrlEnd, ctrlLevel + 1, ctx, false);
                        for (const item of nested) attachedBlocks.push(item.block);
                    }
                    idx = ctrlEnd;
                } else {
                    idx += 1;
                }
            }

            if (isTopLevel && lineVertPos !== null) {
                if (prevTopVertPos !== null && lineVertPos < prevTopVertPos && entries.length > 0) {
                    pageBreakBefore = true;
                }
                prevTopVertPos = lineVertPos;
            }

            const paraShape = paraShapeId !== null ? ctx.paraShapes[paraShapeId] : null;
            const charShape = firstCharShapeId !== null ? ctx.charShapes[firstCharShapeId] : null;
            const trimmedCheck = paraText.trim();

            let emittedBreak = false;
            if (hasTextRecord && (trimmedCheck.length > 0 || attachedBlocks.length === 0)) {
                const block = {
                    kind: 'paragraph',
                    text: paraText,
                    ...(paraShape?.align && paraShape.align !== 'justify' ? { align: paraShape.align } : {}),
                    ...(charShape?.bold ? { bold: true } : {}),
                    ...(charShape?.fontSizePt ? { fontSizePt: charShape.fontSizePt } : {}),
                };
                entries.push({ block, pageBreakBefore: pageBreakBefore && entries.length > 0 });
                emittedBreak = true;
            }
            for (const attached of attachedBlocks) {
                entries.push({
                    block: attached,
                    pageBreakBefore: !emittedBreak && pageBreakBefore && entries.length > 0,
                });
                emittedBreak = true;
            }
        } else if (rec.tag === TAG_CTRL_HEADER && rec.level >= baseLevel) {
            const ctrlLevel = rec.level;
            const ctrlId = decodeHwpCtrlId(rec.data, 0);
            let ctrlEnd = idx + 1;
            while (ctrlEnd < endIdx && records[ctrlEnd].level > ctrlLevel) {
                ctrlEnd += 1;
            }
            if (ctrlId === 'tbl ') {
                const tableBlock = parseHwpTableControl(records, idx + 1, ctrlEnd, ctrlLevel, ctx);
                if (tableBlock) entries.push({ block: tableBlock, pageBreakBefore: false });
            } else if (ctrlId === 'gso ' || ctrlId === '$pic') {
                const gsoBlocks = parseHwpPictureOrShapeControl(records, idx + 1, ctrlEnd, ctrlLevel, ctx);
                for (const b of gsoBlocks) entries.push({ block: b, pageBreakBefore: false });
            }
            idx = ctrlEnd;
        } else {
            idx += 1;
        }
    }

    return entries;
}

function parseHwpTableControl(records, startIdx, endIdx, ctrlLevel, ctx) {
    const childLevel = ctrlLevel + 1;
    let rowCount = 0;
    let colCount = 0;
    let cursor = startIdx;

    while (cursor < endIdx) {
        const rec = records[cursor];
        if (rec.tag === TAG_TABLE && rec.level === childLevel && rec.data.length >= 8) {
            rowCount = rec.data.readUInt16LE(4);
            colCount = rec.data.readUInt16LE(6);
            cursor += 1;
            break;
        }
        if (rec.tag === TAG_LIST_HEADER && rec.level === childLevel) {
            break;
        }
        cursor += 1;
    }

    const cellStarts = [];
    for (let i = cursor; i < endIdx; i += 1) {
        if (records[i].tag === TAG_LIST_HEADER && records[i].level === childLevel) {
            cellStarts.push(i);
        }
    }
    if (cellStarts.length === 0) return null;

    const rawCells = [];
    for (let cIdx = 0; cIdx < cellStarts.length; cIdx += 1) {
        const listHeaderIdx = cellStarts[cIdx];
        const cellEndIdx = cIdx + 1 < cellStarts.length ? cellStarts[cIdx + 1] : endIdx;
        const listHeaderRec = records[listHeaderIdx];
        const attrs = parseHwpCellAttributes(listHeaderRec.data, rowCount, colCount, cIdx);

        let cellParaLevel = childLevel;
        for (let probe = listHeaderIdx + 1; probe < cellEndIdx; probe += 1) {
            if (records[probe].tag === TAG_PARA_HEADER) {
                cellParaLevel = records[probe].level;
                break;
            }
        }
        const cellEntries = parseHwpBlockSequence(
            records,
            listHeaderIdx + 1,
            cellEndIdx,
            cellParaLevel,
            ctx,
            false,
        );
        rawCells.push({
            ...attrs,
            blocks: cellEntries.map((e) => e.block),
        });
    }

    return normalizeTableGrid(rowCount, colCount, rawCells);
}

function parseHwpPictureOrShapeControl(records, startIdx, endIdx, ctrlLevel, ctx) {
    const blocks = [];
    for (let i = startIdx; i < endIdx; i += 1) {
        const rec = records[i];
        if (rec.tag === TAG_SHAPE_COMPONENT_PICTURE) {
            let binItemId = 0;
            if (rec.data.length >= 73) {
                binItemId = rec.data.readUInt16LE(71);
            } else if (rec.data.length >= 2) {
                binItemId = rec.data.readUInt16LE(0);
            }
            const dataUrl = loadHwpBinDataImage(
                ctx.container,
                ctx.docCompressed,
                ctx.binDataEntries,
                binItemId,
                ctx.imageBudgetState,
            );
            if (dataUrl) {
                blocks.push({ kind: 'image', dataUrl, alt: `문서 내 그림 ${binItemId}` });
            }
        }
    }

    for (let i = startIdx; i < endIdx; i += 1) {
        if (records[i].tag === TAG_LIST_HEADER && records[i].level === ctrlLevel + 1) {
            let nextList = endIdx;
            for (let j = i + 1; j < endIdx; j += 1) {
                if (records[j].tag === TAG_LIST_HEADER && records[j].level === ctrlLevel + 1) {
                    nextList = j;
                    break;
                }
            }
            let captionParaLevel = ctrlLevel + 1;
            for (let probe = i + 1; probe < nextList; probe += 1) {
                if (records[probe].tag === TAG_PARA_HEADER) {
                    captionParaLevel = records[probe].level;
                    break;
                }
            }
            const captionEntries = parseHwpBlockSequence(records, i + 1, nextList, captionParaLevel, ctx, false);
            for (const entry of captionEntries) {
                if (entry.block.kind !== 'paragraph' || entry.block.text.trim().length > 0) {
                    blocks.push(entry.block);
                }
            }
        }
    }
    return blocks;
}

function estimateBlockLineWeight(block) {
    if (!block) return 1;
    if (block.kind === 'image') return 14;
    if (block.kind === 'table') {
        let weight = 1;
        for (const row of block.rows) {
            let maxCellLines = 1.6;
            for (const cell of row) {
                let cellLines = 0;
                for (const b of cell.blocks) {
                    if (b.kind === 'paragraph') {
                        const txt = b.text || '';
                        const subLines = txt.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 24)), 0);
                        cellLines += Math.max(1, subLines);
                    } else {
                        cellLines += 4;
                    }
                }
                const perRow = cellLines / Math.max(1, cell.rowSpan || 1);
                if (perRow + 0.6 > maxCellLines) maxCellLines = perRow + 0.6;
            }
            weight += maxCellLines;
        }
        return weight;
    }
    const text = block.text || '';
    if (!text.trim()) return 0.8;
    const scale = block.fontSizePt && block.fontSizePt >= 16 ? 1.5 : 1;
    const lines = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 46)), 0);
    return Math.max(1.2, lines * 1.15 * scale);
}

function paginateSectionEntries(sectionEntriesList) {
    const pages = [];

    for (const entries of sectionEntriesList) {
        const meaningful = entries.filter((entry, idx) => {
            if (entry.block.kind !== 'paragraph') return true;
            if (entry.block.text.trim().length > 0) return true;
            return idx > 0 && idx < entries.length - 1;
        });

        if (meaningful.length === 0) {
            if (sectionEntriesList.length > 1 && pages.length < MAX_PREVIEW_PAGES) {
                pages.push({ pageNum: pages.length + 1, blocks: [{ kind: 'paragraph', text: '' }] });
            }
            continue;
        }

        const hasExplicitBreaks = meaningful.some((e) => e.pageBreakBefore);
        let currentBlocks = [];
        let currentWeight = 0;

        const flushPage = () => {
            if (currentBlocks.length === 0) return;
            if (pages.length < MAX_PREVIEW_PAGES) {
                pages.push({ pageNum: pages.length + 1, blocks: currentBlocks });
            }
            currentBlocks = [];
            currentWeight = 0;
        };

        for (const entry of meaningful) {
            const weight = estimateBlockLineWeight(entry.block);
            if (entry.pageBreakBefore && currentBlocks.length > 0) {
                flushPage();
            } else if (
                !hasExplicitBreaks &&
                currentBlocks.length > 0 &&
                currentWeight + weight > A4_PAGE_LINE_BUDGET
            ) {
                flushPage();
            }
            currentBlocks.push(entry.block);
            currentWeight += weight;
        }
        flushPage();
    }

    if (pages.length === 0) {
        pages.push({ pageNum: 1, blocks: [{ kind: 'paragraph', text: '' }] });
    }
    return pages;
}

export function previewHwp(buffer, options = {}) {
    const limits = resolvePreviewLimits(options);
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
    if (flags & FLAG_DISTRIBUTION) {
        return { ok: false, format: 'hwp', locked: true, reason: 'HWP_DISTRIBUTION_DOCUMENT' };
    }
    if (flags & FLAG_PASSWORD) {
        return { ok: false, format: 'hwp', locked: true, reason: 'HWP_PASSWORD_PROTECTED' };
    }

    const docCompressed = Boolean(flags & FLAG_COMPRESSED);
    let remainingTotal = limits.maxTotalBytes;

    let docInfoPlain = null;
    const rawDocInfo = stream('DocInfo');
    if (rawDocInfo && rawDocInfo.length > 0) {
        const budget = Math.min(limits.maxSectionBytes, remainingTotal);
        docInfoPlain = inflateStreamWithBudget(rawDocInfo, docCompressed, budget);
        remainingTotal -= docInfoPlain.length;
    }
    const { binDataEntries, charShapes, paraShapes } = parseHwpDocInfo(docInfoPlain);

    const rawSections = [];
    for (let n = 0, raw = stream('BodyText/Section0'); raw; n += 1, raw = stream(`BodyText/Section${n}`)) {
        rawSections.push(raw);
    }
    if (rawSections.length === 0) {
        throw new Error('HWP document has no sections');
    }

    const imageBudgetState = { remaining: Math.min(limits.maxImageBytes, remainingTotal) };
    const ctx = {
        container,
        docCompressed,
        binDataEntries,
        charShapes,
        paraShapes,
        imageBudgetState,
    };

    const sectionEntriesList = [];
    for (const raw of rawSections) {
        const budget = Math.min(limits.maxSectionBytes, remainingTotal);
        const plain = inflateStreamWithBudget(raw, docCompressed, budget);
        remainingTotal -= plain.length;
        const records = parseHwpRecords(plain);
        const entries = parseHwpBlockSequence(records, 0, records.length, 0, ctx, true);
        sectionEntriesList.push(entries);
    }

    const pages = paginateSectionEntries(sectionEntriesList);
    return {
        ok: true,
        format: 'hwp',
        pageCount: pages.length,
        pages,
    };
}

function decodeXmlText(text) {
    return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, dec, name) => {
        if (hex) return String.fromCodePoint(parseInt(hex, 16));
        if (dec) return String.fromCodePoint(Number(dec));
        return ENTITIES[name] ?? whole;
    });
}

function parseXmlAttrs(attrSource) {
    const attrs = Object.create(null);
    if (!attrSource) return attrs;
    const re = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (const match of attrSource.matchAll(re)) {
        const rawKey = match[1];
        const localKey = rawKey.includes(':') ? rawKey.slice(rawKey.indexOf(':') + 1) : rawKey;
        const val = decodeXmlText(match[2] ?? match[3] ?? '');
        attrs[localKey] = val;
        attrs[rawKey] = val;
    }
    return attrs;
}

function parseXmlTree(xml) {
    const root = { tag: '#root', attrs: Object.create(null), children: [] };
    const stack = [root];
    let cursor = 0;
    const len = xml.length;

    while (cursor < len) {
        const lt = xml.indexOf('<', cursor);
        if (lt === -1) {
            const tail = xml.slice(cursor);
            if (tail) stack[stack.length - 1].children.push({ text: decodeXmlText(tail) });
            break;
        }
        if (lt > cursor) {
            const textChunk = xml.slice(cursor, lt);
            stack[stack.length - 1].children.push({ text: decodeXmlText(textChunk) });
        }

        if (xml.startsWith('<!--', lt)) {
            const endComment = xml.indexOf('-->', lt + 4);
            cursor = endComment === -1 ? len : endComment + 3;
            continue;
        }
        if (xml.startsWith('<![CDATA[', lt)) {
            const endCdata = xml.indexOf(']]>', lt + 9);
            const cdata = endCdata === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, endCdata);
            stack[stack.length - 1].children.push({ text: cdata });
            cursor = endCdata === -1 ? len : endCdata + 3;
            continue;
        }
        if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
            const gt = xml.indexOf('>', lt + 2);
            cursor = gt === -1 ? len : gt + 1;
            continue;
        }

        let gt = lt + 1;
        let quote = '';
        while (gt < len) {
            const ch = xml[gt];
            if (quote) {
                if (ch === quote) quote = '';
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                break;
            }
            gt += 1;
        }
        if (gt >= len) break;

        const inner = xml.slice(lt + 1, gt).trim();
        cursor = gt + 1;
        if (!inner) continue;

        if (inner[0] === '/') {
            const rawClose = inner.slice(1).trim();
            const localClose = rawClose.includes(':') ? rawClose.slice(rawClose.indexOf(':') + 1) : rawClose;
            for (let s = stack.length - 1; s >= 1; s -= 1) {
                if (stack[s].tag === localClose) {
                    stack.length = s;
                    break;
                }
            }
            continue;
        }

        const selfClosing = inner.endsWith('/');
        const tagBody = selfClosing ? inner.slice(0, -1).trim() : inner;
        const spaceIdx = tagBody.search(/\s/);
        const rawName = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);
        const attrPart = spaceIdx === -1 ? '' : tagBody.slice(spaceIdx + 1);
        const localName = rawName.includes(':') ? rawName.slice(rawName.indexOf(':') + 1) : rawName;

        const node = {
            tag: localName,
            attrs: parseXmlAttrs(attrPart),
            children: [],
        };
        stack[stack.length - 1].children.push(node);
        if (!selfClosing && stack.length < 256) {
            stack.push(node);
        }
    }

    return root;
}

function findChildNodes(node, tagName) {
    const out = [];
    for (const child of node.children || []) {
        if (child.tag === tagName) out.push(child);
    }
    return out;
}

function findFirstDescendant(node, tagName) {
    for (const child of node.children || []) {
        if (!child.tag) continue;
        if (child.tag === tagName) return child;
        const found = findFirstDescendant(child, tagName);
        if (found) return found;
    }
    return null;
}

function parseHwpxStyles(headerXml) {
    const charStyles = new Map();
    const paraStyles = new Map();
    if (!headerXml) return { charStyles, paraStyles };

    const tree = parseXmlTree(headerXml);
    const walk = (node) => {
        for (const child of node.children || []) {
            if (!child.tag) continue;
            if (child.tag === 'charPr' && child.attrs.id !== undefined) {
                const height = Number(child.attrs.height);
                const fontSizePt =
                    Number.isFinite(height) && height >= 400 && height <= 7200
                        ? Math.round(height / 10) / 10
                        : undefined;
                const boldAttr = child.attrs.bold === '1' || child.attrs.bold === 'true';
                const hasBoldChild = Boolean(findFirstDescendant(child, 'bold'));
                charStyles.set(String(child.attrs.id), {
                    fontSizePt,
                    bold: boldAttr || hasBoldChild,
                });
            } else if (child.tag === 'paraPr' && child.attrs.id !== undefined) {
                const alignNode = findFirstDescendant(child, 'align');
                const horiz = String(alignNode?.attrs?.horizontal || '').toUpperCase();
                const align =
                    horiz === 'CENTER'
                        ? 'center'
                        : horiz === 'RIGHT'
                            ? 'right'
                            : horiz === 'LEFT'
                                ? 'left'
                                : 'justify';
                paraStyles.set(String(child.attrs.id), { align });
            } else {
                walk(child);
            }
        }
    };
    walk(tree);
    return { charStyles, paraStyles };
}

function parseHwpxPackageImages(files, imageBudgetBytes) {
    const idToZipPath = new Map();
    if (files['Contents/content.hpf']) {
        const hpfTree = parseXmlTree(strFromU8(files['Contents/content.hpf']));
        const walkHpf = (node) => {
            for (const child of node.children || []) {
                if (!child.tag) continue;
                if (child.tag === 'item' && child.attrs.id && child.attrs.href) {
                    idToZipPath.set(String(child.attrs.id), String(child.attrs.href));
                }
                walkHpf(child);
            }
        };
        walkHpf(hpfTree);
    }

    const binEntries = Object.keys(files).filter((name) => /^(?:Contents\/)?BinData\/[^/]+$/i.test(name));
    const resolvedCache = new Map();
    let remainingBudget = imageBudgetBytes;

    return function resolveHwpxImage(binaryItemId) {
        if (!binaryItemId) return null;
        const key = String(binaryItemId);
        if (resolvedCache.has(key)) return resolvedCache.get(key);

        const candidates = [];
        const mappedHref = idToZipPath.get(key);
        if (mappedHref) {
            const clean = mappedHref.replace(/^\.?\//, '');
            candidates.push(clean, `Contents/${clean}`);
        }
        for (const entryName of binEntries) {
            const base = entryName.slice(entryName.lastIndexOf('/') + 1);
            const stem = base.includes('.') ? base.slice(0, base.lastIndexOf('.')) : base;
            if (base === key || stem.toLowerCase() === key.toLowerCase()) {
                candidates.push(entryName);
            }
        }

        let dataUrl = null;
        for (const pathCandidate of candidates) {
            const rawU8 = files[pathCandidate];
            if (!rawU8) continue;
            const buf = Buffer.from(rawU8);
            if (buf.length > remainingBudget) break;
            const url = toRasterDataUrl(buf);
            if (url) {
                remainingBudget -= buf.length;
                dataUrl = url;
                break;
            }
        }
        resolvedCache.set(key, dataUrl);
        return dataUrl;
    };
}

function extractHwpxTextFromInline(node) {
    if (node.text !== undefined) return '';
    if (node.tag === 't') {
        let out = '';
        for (const child of node.children) {
            if (child.text !== undefined) out += child.text;
            else if (child.tag === 'tab') out += '\t';
            else if (child.tag === 'lineBreak') out += '\n';
            else out += extractHwpxTextFromInline(child);
        }
        return out;
    }
    if (node.tag === 'tab') return '\t';
    if (node.tag === 'lineBreak') return '\n';
    if (node.tag === 'tbl' || node.tag === 'pic' || node.tag === 'subList') return '';
    let acc = '';
    for (const child of node.children || []) {
        acc += extractHwpxTextFromInline(child);
    }
    return acc;
}

function convertHwpxTableNode(tblNode, ctx) {
    const rowCountHint = Number(tblNode.attrs.rowCnt) || 0;
    const colCountHint = Number(tblNode.attrs.colCnt) || 0;
    const rawCells = [];
    const trNodes = findChildNodes(tblNode, 'tr');

    trNodes.forEach((trNode, rIdx) => {
        const tcNodes = findChildNodes(trNode, 'tc');
        tcNodes.forEach((tcNode, cIdx) => {
            const addrNode = findChildNodes(tcNode, 'cellAddr')[0];
            const spanNode = findChildNodes(tcNode, 'cellSpan')[0];
            const szNode = findChildNodes(tcNode, 'cellSz')[0];

            const row = addrNode?.attrs?.rowAddr !== undefined ? Number(addrNode.attrs.rowAddr) : rIdx;
            const col = addrNode?.attrs?.colAddr !== undefined ? Number(addrNode.attrs.colAddr) : cIdx;
            const rowSpan = spanNode?.attrs?.rowSpan !== undefined ? Number(spanNode.attrs.rowSpan) : 1;
            const colSpan = spanNode?.attrs?.colSpan !== undefined ? Number(spanNode.attrs.colSpan) : 1;
            const width = szNode?.attrs?.width !== undefined ? Number(szNode.attrs.width) : 0;

            const cellBlocks = [];
            const subLists = findChildNodes(tcNode, 'subList');
            const targetContainers = subLists.length > 0 ? subLists : [tcNode];
            for (const container of targetContainers) {
                for (const entry of convertHwpxParagraphContainer(container, ctx, false)) {
                    cellBlocks.push(entry.block);
                }
            }
            rawCells.push({
                row: Number.isFinite(row) && row >= 0 ? row : rIdx,
                col: Number.isFinite(col) && col >= 0 ? col : cIdx,
                rowSpan: Number.isFinite(rowSpan) && rowSpan >= 1 ? rowSpan : 1,
                colSpan: Number.isFinite(colSpan) && colSpan >= 1 ? colSpan : 1,
                width: Number.isFinite(width) && width > 0 ? width : 0,
                blocks: cellBlocks,
            });
        });
    });

    if (rawCells.length === 0) return null;
    return normalizeTableGrid(rowCountHint, colCountHint, rawCells);
}

function collectHwpxInlineBlocksAndText(node, ctx, out) {
    for (const child of node.children || []) {
        if (child.text !== undefined) continue;
        if (child.tag === 'tbl') {
            const tableBlock = convertHwpxTableNode(child, ctx);
            if (tableBlock) out.attachedBlocks.push(tableBlock);
        } else if (child.tag === 'pic') {
            const imgNode = child.tag === 'img' ? child : findFirstDescendant(child, 'img');
            const binRef = imgNode?.attrs?.binaryItemIDRef || child.attrs?.binaryItemIDRef;
            const dataUrl = ctx.resolveImage(binRef);
            if (dataUrl) {
                out.attachedBlocks.push({ kind: 'image', dataUrl, alt: String(binRef || '문서 내 그림') });
            }
        } else if (child.tag === 'img' && child.attrs?.binaryItemIDRef) {
            const dataUrl = ctx.resolveImage(child.attrs.binaryItemIDRef);
            if (dataUrl) {
                out.attachedBlocks.push({
                    kind: 'image',
                    dataUrl,
                    alt: String(child.attrs.binaryItemIDRef),
                });
            }
        } else if (child.tag === 'pageBreak') {
            out.pageBreak = true;
        } else if (child.tag === 'linesegarray') {
            const firstSeg = findChildNodes(child, 'lineseg')[0];
            if (firstSeg?.attrs?.vertpos !== undefined && out.lineVertPos === null) {
                const vp = Number(firstSeg.attrs.vertpos);
                if (Number.isFinite(vp)) out.lineVertPos = vp;
            }
        } else if (child.tag === 'header' || child.tag === 'footer' || child.tag === 'footNote' || child.tag === 'endNote') {
            continue;
        } else if (child.tag === 'run') {
            if (out.firstCharPrId === null && child.attrs.charPrIDRef !== undefined) {
                out.firstCharPrId = String(child.attrs.charPrIDRef);
            }
            out.text += extractHwpxTextFromInline(child);
            collectHwpxInlineBlocksAndText(child, ctx, out);
        } else if (child.tag === 't' || child.tag === 'tab' || child.tag === 'lineBreak') {
            out.text += extractHwpxTextFromInline(child);
        } else {
            collectHwpxInlineBlocksAndText(child, ctx, out);
        }
    }
}

function convertHwpxParagraphContainer(containerNode, ctx, isTopLevel) {
    const entries = [];
    let prevTopVertPos = null;

    for (const child of containerNode.children || []) {
        if (!child.tag) continue;
        if (child.tag === 'p') {
            let pageBreakBefore = child.attrs.pageBreak === '1' || child.attrs.pageBreak === 'true';
            const paraStyle =
                child.attrs.paraPrIDRef !== undefined
                    ? ctx.paraStyles.get(String(child.attrs.paraPrIDRef))
                    : null;

            const state = {
                text: '',
                firstCharPrId: null,
                lineVertPos: null,
                pageBreak: false,
                attachedBlocks: [],
            };
            collectHwpxInlineBlocksAndText(child, ctx, state);
            if (state.pageBreak) pageBreakBefore = true;

            if (isTopLevel && state.lineVertPos !== null) {
                if (prevTopVertPos !== null && state.lineVertPos < prevTopVertPos && entries.length > 0) {
                    pageBreakBefore = true;
                }
                prevTopVertPos = state.lineVertPos;
            }

            const charStyle = state.firstCharPrId ? ctx.charStyles.get(state.firstCharPrId) : null;
            const cleanText = state.text.replace(/\n+$/, '');
            let emittedBreak = false;

            if (cleanText.trim().length > 0 || state.attachedBlocks.length === 0) {
                entries.push({
                    block: {
                        kind: 'paragraph',
                        text: cleanText,
                        ...(paraStyle?.align && paraStyle.align !== 'justify' ? { align: paraStyle.align } : {}),
                        ...(charStyle?.bold ? { bold: true } : {}),
                        ...(charStyle?.fontSizePt ? { fontSizePt: charStyle.fontSizePt } : {}),
                    },
                    pageBreakBefore: pageBreakBefore && entries.length > 0,
                });
                emittedBreak = true;
            }
            for (const attached of state.attachedBlocks) {
                entries.push({
                    block: attached,
                    pageBreakBefore: !emittedBreak && pageBreakBefore && entries.length > 0,
                });
                emittedBreak = true;
            }
        } else if (child.tag === 'tbl') {
            const tableBlock = convertHwpxTableNode(child, ctx);
            if (tableBlock) entries.push({ block: tableBlock, pageBreakBefore: false });
        } else {
            entries.push(...convertHwpxParagraphContainer(child, ctx, isTopLevel));
        }
    }

    return entries;
}

export function previewHwpx(buffer, options = {}) {
    const limits = resolvePreviewLimits(options);
    let unzippedBytes = 0;
    const files = unzipSync(new Uint8Array(buffer), {
        filter(file) {
            const isMeta =
                file.name === 'META-INF/manifest.xml' ||
                file.name === 'Contents/header.xml' ||
                file.name === 'Contents/content.hpf';
            const isSection = /^Contents\/section\d+\.xml$/.test(file.name);
            const isBinImage = /^(?:Contents\/)?BinData\/[^/]+\.(?:png|jpe?g|gif|webp|bmp)$/i.test(file.name);
            if (!isMeta && !isSection && !isBinImage) return false;

            const expectedBytes = file.compression === 0 ? file.size : file.originalSize;
            const entryLimit = isBinImage ? limits.maxImageBytes : limits.maxSectionBytes;
            if (expectedBytes > entryLimit || unzippedBytes + expectedBytes > limits.maxTotalBytes) {
                throw new RangeError('OUTPUT_LIMIT_EXCEEDED');
            }
            unzippedBytes += expectedBytes;
            return true;
        },
    });

    let actualTotal = 0;
    for (const u8 of Object.values(files)) {
        actualTotal += u8.byteLength;
        if (actualTotal > limits.maxTotalBytes) {
            throw new RangeError('OUTPUT_LIMIT_EXCEEDED');
        }
    }

    const manifest = files['META-INF/manifest.xml'] ? strFromU8(files['META-INF/manifest.xml']) : '';
    if (/encryption-data/.test(manifest)) {
        return { ok: false, format: 'hwpx', locked: true, reason: 'HWPX_ENCRYPTED' };
    }

    const sectionNames = Object.keys(files)
        .map((name) => ({ name, n: name.match(/^Contents\/section(\d+)\.xml$/)?.[1] }))
        .filter((entry) => entry.n !== undefined)
        .sort((a, b) => Number(a.n) - Number(b.n));

    if (sectionNames.length === 0) {
        throw new Error('not an HWPX document');
    }

    const headerXml = files['Contents/header.xml'] ? strFromU8(files['Contents/header.xml']) : '';
    const { charStyles, paraStyles } = parseHwpxStyles(headerXml);
    const resolveImage = parseHwpxPackageImages(files, limits.maxImageBytes);
    const ctx = { charStyles, paraStyles, resolveImage };

    const sectionEntriesList = sectionNames.map(({ name }) => {
        const xml = strFromU8(files[name]);
        const tree = parseXmlTree(xml);
        const secRoot = findFirstDescendant(tree, 'sec') || tree;
        return convertHwpxParagraphContainer(secRoot, ctx, true);
    });

    const pages = paginateSectionEntries(sectionEntriesList);
    return {
        ok: true,
        format: 'hwpx',
        pageCount: pages.length,
        pages,
    };
}
