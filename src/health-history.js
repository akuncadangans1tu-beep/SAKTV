import { classifyFailureReason } from '../public/diagnostics.js';

export const MAX_HEALTH_HISTORY_SNAPSHOTS = 90;

const URL_TEXT = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+|\b(?:localhost|\[[0-9a-f:.]+\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?(?:[/?#][^\s<>"']*)?|(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{1,5}(?:[/?#][^\s<>"']*)?|[/?#][^\s<>"']*)/gi;
const COOKIE_TEXT = /\bcookies?\s*[:=]\s*[^\r\n]+/gi;
const AUTH_TEXT = /\b((?:proxy-)?authorization)\s*[:=]\s*(?:(?:bearer|basic)\s+)?[^\s,;]+(?:\s+[^\s,;]+)?/gi;
const SECRET_TEXT = /\b(access[_-]?token|refresh[_-]?token|token|api[_-]?(?:key|token)|credential|signature|session|jwt|sig|auth|cookie|password|secret)\s*[:=]\s*[^\s,;]+/gi;

function safeText(value, maxLength = 160) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(URL_TEXT, '[URL disembunyikan]')
    .replace(COOKIE_TEXT, 'cookie=[disembunyikan]')
    .replace(AUTH_TEXT, '$1=[disembunyikan]')
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[kredensial disembunyikan]')
    .replace(SECRET_TEXT, '$1=[disembunyikan]')
    .trim()
    .slice(0, maxLength);
}

function safeTimestamp(value) {
  const timestamp = Date.parse(String(value || ''));
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : new Date().toISOString();
}

function safeCount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(Math.floor(number), 1_000_000_000)) : 0;
}

function reportRecords(report) {
  return [
    ...(Array.isArray(report?.available) ? report.available : []),
    ...(Array.isArray(report?.unavailable) ? report.unavailable : []),
  ].filter((record) => record && typeof record === 'object' && !Array.isArray(record));
}

function sanitizeStoredSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)
    || typeof snapshot.checkedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.checkedAt))) return null;
  return {
    checkedAt: safeTimestamp(snapshot.checkedAt),
    method: safeText(snapshot.method, 160),
    candidates: safeCount(snapshot.candidates),
    checked: safeCount(snapshot.checked),
    available: safeCount(snapshot.available),
    unavailable: safeCount(snapshot.unavailable),
    availabilityPercent: Math.max(0, Math.min(100, safeCount(snapshot.availabilityPercent))),
    bySource: Array.isArray(snapshot.bySource)
      ? snapshot.bySource.slice(0, 32).map((source) => ({
        id: safeText(source?.id, 80),
        candidates: safeCount(source?.candidates),
        available: safeCount(source?.available),
        unavailable: safeCount(source?.unavailable),
      })).filter((source) => source.id)
      : [],
    failureKinds: Array.isArray(snapshot.failureKinds)
      ? snapshot.failureKinds.slice(0, 32).map((failure) => ({
        kind: safeText(failure?.kind, 80),
        count: safeCount(failure?.count),
      })).filter((failure) => failure.kind)
      : [],
  };
}

export function createHealthSnapshot(report = {}) {
  const value = report && typeof report === 'object' ? report : {};
  const records = reportRecords(value);
  const availableRecords = Array.isArray(value.available) ? value.available : [];
  const unavailableRecords = Array.isArray(value.unavailable) ? value.unavailable : [];
  const summary = value.summary && typeof value.summary === 'object' && !Array.isArray(value.summary)
    ? value.summary
    : {};
  const candidates = Number.isInteger(summary.candidates) ? summary.candidates : records.length;
  const available = Number.isInteger(summary.available) ? summary.available : availableRecords.length;
  const unavailable = Number.isInteger(summary.unavailable) ? summary.unavailable : unavailableRecords.length;
  const checked = Number.isInteger(summary.checked) ? summary.checked : records.length;
  const bySource = new Map();
  const failureKinds = new Map();

  for (const record of records) {
    const status = record.status === 'available' ? 'available' : 'unavailable';
    for (const source of Array.isArray(record.sources) ? record.sources : []) {
      if (typeof source !== 'string' || !source.trim()) continue;
      const id = safeText(source, 80);
      if (!id) continue;
      const item = bySource.get(id) || { id, candidates: 0, available: 0, unavailable: 0 };
      item.candidates += 1;
      item[status] += 1;
      bySource.set(id, item);
    }
    if (status === 'unavailable') {
      const kind = classifyFailureReason(record.reason, record.httpStatus);
      failureKinds.set(kind, (failureKinds.get(kind) || 0) + 1);
    }
  }

  return {
    checkedAt: safeTimestamp(value.checkedAt),
    method: safeText(value.method, 160),
    candidates: safeCount(candidates),
    checked: safeCount(checked),
    available: safeCount(available),
    unavailable: safeCount(unavailable),
    availabilityPercent: candidates ? Math.max(0, Math.min(100, Math.round((available / candidates) * 100))) : 0,
    bySource: [...bySource.values()].sort((left, right) => left.id.localeCompare(right.id)),
    failureKinds: [...failureKinds.entries()]
      .map(([kind, count]) => ({ kind, count }))
      .sort((left, right) => right.count - left.count || left.kind.localeCompare(right.kind)),
  };
}

export function appendHealthSnapshot(history, report, { limit = MAX_HEALTH_HISTORY_SNAPSHOTS } = {}) {
  const safeLimit = Math.max(1, Math.min(Math.floor(Number(limit) || MAX_HEALTH_HISTORY_SNAPSHOTS), 365));
  const previous = Array.isArray(history?.snapshots)
    ? history.snapshots.map(sanitizeStoredSnapshot).filter(Boolean)
    : [];
  const current = createHealthSnapshot(report);
  const snapshots = previous.filter((snapshot) => snapshot.checkedAt !== current.checkedAt);
  snapshots.push(current);

  return {
    version: 1,
    retention: safeLimit,
    snapshots: snapshots.slice(-safeLimit),
  };
}
