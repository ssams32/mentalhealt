var OCRO_FEEDBACK_SCHEMA = 'OCRO_FEEDBACK_V1';
var MAX_MESSAGE_LENGTH = 2000;
var MAX_CENTER_CODE_LENGTH = 64;
var MAX_CENTER_NAME_LENGTH = 120;
var MAX_VERSION_LENGTH = 40;
var MASTER_SHEET_NAME = '전체_의견';
var SHEET_HEADERS = [
  '수신시각(KST)',
  '제출시각(UTC)',
  '센터코드',
  '센터명',
  '작성자역할',
  '앱버전',
  '의견내용'
];
var ALLOWED_KEYS = {
  schema: true,
  centerCode: true,
  centerName: true,
  submittedAt: true,
  appVersion: true,
  authorRole: true,
  message: true
};
var ALLOWED_ROLES = {
  admin: true,
  manager: true,
  user: true,
  staff: true
};

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getScriptProperty(key) {
  try {
    var props = PropertiesService.getScriptProperties();
    var val = props ? props.getProperty(key) : '';
    return typeof val === 'string' ? val.trim() : '';
  } catch (err) {
    return '';
  }
}

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function stripControlChars(value, allowNewline) {
  if (typeof value !== 'string') return '';
  if (allowNewline) {
    return value
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  }
  return value.replace(/[\u0000-\u001F\u007F]+/g, ' ');
}

function escapeSpreadsheetCell(value) {
  var text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    return "'" + text;
  }
  return text;
}

function toSafeCenterTabName(centerCode) {
  var cleaned = String(centerCode || '')
    .replace(/[\\/?*\[\]:]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) cleaned = 'UNKNOWN_CENTER';
  var tabName = '센터_' + cleaned;
  return tabName.length > 95 ? tabName.slice(0, 95) : tabName;
}

function toSafeCenterFileSlug(centerCode) {
  var slug = String(centerCode || '')
    .replace(/[^0-9A-Za-z가-힣_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug) slug = 'UNKNOWN_CENTER';
  return slug.slice(0, 48);
}

function formatKstTimestamp(dateObj) {
  try {
    if (typeof Utilities !== 'undefined' && Utilities && typeof Utilities.formatDate === 'function') {
      return Utilities.formatDate(dateObj, 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
    }
  } catch (err) {}
  var kstMs = dateObj.getTime() + 9 * 60 * 60 * 1000;
  return new Date(kstMs).toISOString().replace('T', ' ').slice(0, 19);
}

function validateOcroFeedbackPayload(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, error: 'EMPTY_BODY: 요청 본문이 비어 있습니다.' };
  }

  var parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return { ok: false, error: 'INVALID_JSON: 유효한 JSON 형식이 아닙니다.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'INVALID_OBJECT: JSON 객체 형식이어야 합니다.' };
  }

  var keys = Object.keys(parsed);
  for (var i = 0; i < keys.length; i += 1) {
    if (!ALLOWED_KEYS[keys[i]]) {
      return { ok: false, error: 'UNEXPECTED_FIELD: 허용되지 않은 필드가 포함되어 있습니다 (' + keys[i] + ').' };
    }
  }

  if (parsed.schema !== OCRO_FEEDBACK_SCHEMA) {
    return { ok: false, error: 'INVALID_SCHEMA: 지원하지 않는 스키마입니다.' };
  }

  if (typeof parsed.centerCode !== 'string') {
    return { ok: false, error: 'INVALID_CENTER_CODE: 센터 코드가 필요합니다.' };
  }
  var centerCode = stripControlChars(parsed.centerCode, false).replace(/\s+/g, ' ').trim();
  if (!centerCode || centerCode.length > MAX_CENTER_CODE_LENGTH) {
    return { ok: false, error: 'INVALID_CENTER_CODE: 센터 코드는 1~64자여야 합니다.' };
  }

  if (typeof parsed.message !== 'string') {
    return { ok: false, error: 'INVALID_MESSAGE: 의견 내용이 필요합니다.' };
  }
  var message = stripControlChars(parsed.message, true).trim();
  if (!message) {
    return { ok: false, error: 'EMPTY_MESSAGE: 의견 내용이 비어 있습니다.' };
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, error: 'MESSAGE_TOO_LONG: 의견 내용은 2000자 이내여야 합니다.' };
  }

  var centerName = '';
  if (parsed.centerName !== undefined && parsed.centerName !== null) {
    if (typeof parsed.centerName !== 'string') {
      return { ok: false, error: 'INVALID_CENTER_NAME: 센터명 형식이 올바르지 않습니다.' };
    }
    centerName = stripControlChars(parsed.centerName, false).replace(/\s+/g, ' ').trim().slice(0, MAX_CENTER_NAME_LENGTH);
  }

  var appVersion = '';
  if (parsed.appVersion !== undefined && parsed.appVersion !== null) {
    if (typeof parsed.appVersion !== 'string') {
      return { ok: false, error: 'INVALID_APP_VERSION: 앱 버전 형식이 올바르지 않습니다.' };
    }
    appVersion = stripControlChars(parsed.appVersion, false).trim();
    if (appVersion.length > MAX_VERSION_LENGTH) {
      return { ok: false, error: 'INVALID_APP_VERSION: 앱 버전 길이가 허용 범위를 초과했습니다.' };
    }
  }

  var authorRole = 'user';
  if (parsed.authorRole !== undefined && parsed.authorRole !== null) {
    if (typeof parsed.authorRole !== 'string' || !ALLOWED_ROLES[parsed.authorRole]) {
      return { ok: false, error: 'INVALID_AUTHOR_ROLE: 허용되지 않는 작성자 역할입니다.' };
    }
    authorRole = parsed.authorRole;
  }

  var submittedAt = '';
  if (parsed.submittedAt !== undefined && parsed.submittedAt !== null) {
    if (typeof parsed.submittedAt !== 'string' || isNaN(Date.parse(parsed.submittedAt))) {
      return { ok: false, error: 'INVALID_TIMESTAMP: 제출 시각 형식이 올바르지 않습니다.' };
    }
    submittedAt = new Date(Date.parse(parsed.submittedAt)).toISOString();
  }

  return {
    ok: true,
    record: {
      schema: OCRO_FEEDBACK_SCHEMA,
      centerCode: centerCode,
      centerName: centerName,
      submittedAt: submittedAt,
      appVersion: appVersion,
      authorRole: authorRole,
      message: message
    }
  };
}

function ensureSheetWithHeaders(spreadsheet, sheetName) {
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(sheetName);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(SHEET_HEADERS);
  }
  return sheet;
}

function resolveTargetSpreadsheet() {
  var spreadsheetId = getScriptProperty('SPREADSHEET_ID');
  if (spreadsheetId) {
    return SpreadsheetApp.openById(spreadsheetId);
  }
  if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp && typeof SpreadsheetApp.getActiveSpreadsheet === 'function') {
    return SpreadsheetApp.getActiveSpreadsheet();
  }
  return null;
}

function appendRecordToSpreadsheet(spreadsheet, rowValues, centerCode) {
  var masterSheet = ensureSheetWithHeaders(spreadsheet, MASTER_SHEET_NAME);
  masterSheet.appendRow(rowValues);

  var centerSheetName = toSafeCenterTabName(centerCode);
  var centerSheet = ensureSheetWithHeaders(spreadsheet, centerSheetName);
  centerSheet.appendRow(rowValues);
  return centerSheetName;
}

function appendRecordToDriveJsonl(folderId, record, receivedAtIso) {
  var folder = DriveApp.getFolderById(folderId);
  var fileName = 'ocro-feedback-' + toSafeCenterFileSlug(record.centerCode) + '.jsonl';
  var line = JSON.stringify({
    receivedAt: receivedAtIso,
    submittedAt: record.submittedAt,
    centerCode: record.centerCode,
    centerName: record.centerName,
    authorRole: record.authorRole,
    appVersion: record.appVersion,
    message: record.message
  }) + '\n';

  var files = folder.getFilesByName(fileName);
  if (files && files.hasNext()) {
    var existingFile = files.next();
    var prevContent = existingFile.getBlob().getDataAsString('UTF-8');
    if (prevContent && prevContent.charAt(prevContent.length - 1) !== '\n') {
      prevContent += '\n';
    }
    existingFile.setContent(prevContent + line);
  } else {
    folder.createFile(fileName, line, 'application/json');
  }
  return fileName;
}

function doPost(e) {
  var expectedToken = getScriptProperty('SHARED_TOKEN');
  if (expectedToken) {
    var providedToken = e && e.parameter && typeof e.parameter.token === 'string'
      ? e.parameter.token.trim()
      : '';
    if (!constantTimeEquals(providedToken, expectedToken)) {
      return jsonResponse({ ok: false, error: 'UNAUTHORIZED: 수집 토큰이 일치하지 않습니다.' });
    }
  }

  var rawBody = e && e.postData && typeof e.postData.contents === 'string'
    ? e.postData.contents
    : '';
  var checked = validateOcroFeedbackPayload(rawBody);
  if (!checked.ok) {
    return jsonResponse({ ok: false, error: checked.error });
  }

  var record = checked.record;
  var now = new Date();
  var receivedAtIso = now.toISOString();
  var receivedAtKst = formatKstTimestamp(now);
  var submittedAtIso = record.submittedAt || receivedAtIso;

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonResponse({ ok: false, error: 'LOCK_TIMEOUT: 잠시 후 다시 시도해 주세요.' });
  }

  try {
    var spreadsheet = resolveTargetSpreadsheet();
    var folderId = getScriptProperty('DRIVE_FOLDER_ID');

    if (!spreadsheet && !folderId) {
      return jsonResponse({
        ok: false,
        error: 'STORAGE_NOT_CONFIGURED: 스프레드시트 연결(또는 SPREADSHEET_ID / DRIVE_FOLDER_ID 속성)이 필요합니다.'
      });
    }

    var rowValues = [
      escapeSpreadsheetCell(receivedAtKst),
      escapeSpreadsheetCell(submittedAtIso),
      escapeSpreadsheetCell(record.centerCode),
      escapeSpreadsheetCell(record.centerName),
      escapeSpreadsheetCell(record.authorRole),
      escapeSpreadsheetCell(record.appVersion),
      escapeSpreadsheetCell(record.message)
    ];

    var targets = {};
    if (spreadsheet) {
      targets.centerSheet = appendRecordToSpreadsheet(spreadsheet, rowValues, record.centerCode);
    }
    if (folderId) {
      targets.driveFile = appendRecordToDriveJsonl(folderId, {
        centerCode: record.centerCode,
        centerName: record.centerName,
        submittedAt: submittedAtIso,
        authorRole: record.authorRole,
        appVersion: record.appVersion,
        message: record.message
      }, receivedAtIso);
    }

    return jsonResponse({
      ok: true,
      centerCode: record.centerCode,
      recordedAt: receivedAtIso,
      targets: targets
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: 'INTERNAL_ERROR: 의견 저장 중 오류가 발생했습니다.'
    });
  } finally {
    lock.releaseLock();
  }
}
