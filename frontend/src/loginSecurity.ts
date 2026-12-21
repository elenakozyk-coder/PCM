import { PCM_STORAGE_KEYS } from "./storageKeys";

const STORAGE_KEY = PCM_STORAGE_KEYS.LOGIN_THROTTLE;
const LOCK_ATTEMPTS = 5;
const LOCK_MS = 5 * 60 * 1000; // 5 minutes

export interface LoginAttemptRecord {
  failedAttempts: number;
  lockedUntil: number | null; // Unix ms
}

function getRecords(): Record<string, LoginAttemptRecord> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, LoginAttemptRecord>) : {};
  } catch {
    return {};
  }
}

function setRecords(records: Record<string, LoginAttemptRecord>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Quota exceeded or private mode — degrade gracefully.
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function getLockStatus(email: string): LoginAttemptRecord {
  const records = getRecords();
  const record = records[normalizeEmail(email)];
  if (!record || (record.lockedUntil && record.lockedUntil <= Date.now())) {
    return { failedAttempts: 0, lockedUntil: null };
  }
  return record;
}

export function isLocked(email: string): boolean {
  const record = getLockStatus(email);
  return record.lockedUntil != null && Date.now() < record.lockedUntil;
}

export function remainingLockSeconds(email: string): number {
  const record = getLockStatus(email);
  if (!record.lockedUntil) return 0;
  const remaining = Math.ceil((record.lockedUntil - Date.now()) / 1000);
  return Math.max(0, remaining);
}

export function recordFailedAttempt(email: string): LoginAttemptRecord {
  const emailKey = normalizeEmail(email);
  const records = getRecords();
  const current = getLockStatus(emailKey);
  if (current.lockedUntil) return current;
  const next: LoginAttemptRecord = {
    failedAttempts: current.failedAttempts + 1,
    lockedUntil: null,
  };
  if (next.failedAttempts >= LOCK_ATTEMPTS) {
    next.lockedUntil = Date.now() + LOCK_MS;
  }
  records[emailKey] = next;
  setRecords(records);
  return next;
}

export function recordServerLock(email: string, lockedUntilMs: number): void {
  const emailKey = normalizeEmail(email);
  const records = getRecords();
  records[emailKey] = {
    failedAttempts: records[emailKey]?.failedAttempts ?? 0,
    lockedUntil: lockedUntilMs,
  };
  setRecords(records);
}

export function clearRecord(email: string): void {
  const emailKey = normalizeEmail(email);
  const records = getRecords();
  if (records[emailKey]) {
    delete records[emailKey];
    setRecords(records);
  }
}

export function formatRemaining(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
