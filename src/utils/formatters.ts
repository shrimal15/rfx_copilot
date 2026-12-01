export function formatInr(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) {
    return '—';
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatIndianNumber(
  value: number | null | undefined,
  decimals = 0
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '—';
  }
  return new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function sanitizeFirestoreId(raw: string): string {
  const cleaned = String(raw || 'doc')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 120);
  return cleaned || 'doc';
}

export function deriveColoursFromPrintDesc(
  printDesc: string | undefined | null
): number {
  const text = String(printDesc || '').trim().toLowerCase();
  if (
    !text ||
    text === 'plain' ||
    text === 'unprinted' ||
    text === 'none' ||
    text === 'no print'
  ) {
    return 0;
  }
  const match = text.match(/(\d+)\s*-?\s*(?:colou?r|col\b|c\b)/i);
  if (match) {
    return Number(match[1]) || 0;
  }
  if (text.includes('single')) return 1;
  if (text.includes('two') || text.includes('double')) return 2;
  if (text.includes('four') || text.includes('cmyk')) return 4;
  return 0;
}

const MONTH_INDEX_MAP: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function parseOffsetMinutes(tzStr?: string): number {
  if (!tzStr) return 330; // default to +05:30 (IST) in Indian tender context
  const s = tzStr.trim().toUpperCase();
  if (s === 'IST') return 330;
  if (s === 'Z' || s === 'UTC' || s === 'GMT') return 0;
  const m1 = s.match(/^([+-])(\d{2})(\d{2})$/);
  if (m1) {
    const sign = m1[1] === '-' ? -1 : 1;
    return sign * (parseInt(m1[2], 10) * 60 + parseInt(m1[3], 10));
  }
  const m2 = s.match(/^([+-])(\d{2}):(\d{2})$/);
  if (m2) {
    const sign = m2[1] === '-' ? -1 : 1;
    return sign * (parseInt(m2[2], 10) * 60 + parseInt(m2[3], 10));
  }
  return 330;
}

export function parseDateFlexible(input: unknown): Date | null {
  if (input === null || input === undefined) return null;
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? null : input;
  }
  if (typeof input === 'object') {
    const obj = input as { toDate?: () => Date; seconds?: number };
    if (typeof obj.toDate === 'function') {
      const d = obj.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    }
    if (typeof obj.seconds === 'number') {
      const d = new Date(obj.seconds * 1000);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
  }
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // 1. RFC-2822 / Named month email date:
  // e.g. "Tue, 10 Nov 2026 16:42 +0530", "10 Nov 2026 16:42 +0530", "11-Nov-2026, 17:00 IST", "11-Nov-2026 17:00"
  const matchNamed = trimmed.match(
    /^(?:[A-Za-z]{3,9},?\s+)?(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s-]+(\d{2,4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*(IST|UTC|GMT|Z|[+-]\d{4}|[+-]\d{2}:?\d{2}))?$/i
  );
  if (matchNamed) {
    const day = parseInt(matchNamed[1], 10);
    const monIdx = MONTH_INDEX_MAP[matchNamed[2].toLowerCase()];
    if (monIdx !== undefined) {
      let yr = parseInt(matchNamed[3], 10);
      if (yr < 100) yr += 2000;
      const hh = matchNamed[4] ? parseInt(matchNamed[4], 10) : 0;
      const mm = matchNamed[5] ? parseInt(matchNamed[5], 10) : 0;
      const ss = matchNamed[6] ? parseInt(matchNamed[6], 10) : 0;
      const off = parseOffsetMinutes(matchNamed[7]);
      const utcMs = Date.UTC(yr, monIdx, day, hh, mm, ss) - off * 60 * 1000;
      const d = new Date(utcMs);
      if (!Number.isNaN(d.getTime())) return d;
    }
  }

  // 2. YYYY-MM-DD / RFx deadline format:
  // e.g. "2026-11-11 17:00 IST", "2026-11-11T17:00:00+05:30", "2026-11-02"
  const matchIsoLike = trimmed.match(
    /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*(IST|UTC|GMT|Z|[+-]\d{4}|[+-]\d{2}:?\d{2}))?$/i
  );
  if (matchIsoLike) {
    const yr = parseInt(matchIsoLike[1], 10);
    const monIdx = parseInt(matchIsoLike[2], 10) - 1;
    const day = parseInt(matchIsoLike[3], 10);
    const hh = matchIsoLike[4] ? parseInt(matchIsoLike[4], 10) : 0;
    const mm = matchIsoLike[5] ? parseInt(matchIsoLike[5], 10) : 0;
    const ss = matchIsoLike[6] ? parseInt(matchIsoLike[6], 10) : 0;
    const off = parseOffsetMinutes(matchIsoLike[7]);
    const utcMs = Date.UTC(yr, monIdx, day, hh, mm, ss) - off * 60 * 1000;
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) return d;
  }

  // 3. DD/MM/YYYY or DD-MM-YYYY format:
  const matchDmy = trimmed.match(
    /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*(IST|UTC|GMT|Z|[+-]\d{4}|[+-]\d{2}:?\d{2}))?$/i
  );
  if (matchDmy) {
    const day = parseInt(matchDmy[1], 10);
    const monIdx = parseInt(matchDmy[2], 10) - 1;
    const yr = parseInt(matchDmy[3], 10);
    const hh = matchDmy[4] ? parseInt(matchDmy[4], 10) : 0;
    const mm = matchDmy[5] ? parseInt(matchDmy[5], 10) : 0;
    const ss = matchDmy[6] ? parseInt(matchDmy[6], 10) : 0;
    const off = parseOffsetMinutes(matchDmy[7]);
    const utcMs = Date.UTC(yr, monIdx, day, hh, mm, ss) - off * 60 * 1000;
    const d = new Date(utcMs);
    if (!Number.isNaN(d.getTime())) return d;
  }

  // 4. ISO standard fallback (e.g. 2026-11-10T11:12:00.000Z)
  const normalizedFallback = trimmed.replace(/\bIST\b/gi, '+05:30');
  const parsed = new Date(normalizedFallback);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed;
  }
  return null;
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function getIstParts(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? '00';
  const monthIdx = Math.max(0, Math.min(11, Number(get('month')) - 1));
  const hour = get('hour') === '24' ? '00' : get('hour');
  return {
    day: get('day'),
    monthShort: SHORT_MONTHS[monthIdx],
    monthNum: get('month'),
    year: get('year'),
    hour,
    minute: get('minute'),
  };
}

export function formatIstDateTime(input: unknown): string {
  if (!input) return '—';
  const date = parseDateFlexible(input);
  if (!date) return typeof input === 'string' ? input : '—';
  const p = getIstParts(date);
  return `${p.day}-${p.monthShort}-${p.year}, ${p.hour}:${p.minute} IST`;
}

export function formatIstDateTimeClean(input: unknown): string {
  if (!input) return '—';
  const date = parseDateFlexible(input);
  if (!date) return typeof input === 'string' ? input : '—';
  const p = getIstParts(date);
  return `${p.day}-${p.monthShort}-${p.year} ${p.hour}:${p.minute} IST`;
}

export function formatIstDate(input: unknown): string {
  if (!input) return '—';
  const date = parseDateFlexible(input);
  if (!date) return typeof input === 'string' ? input : '—';
  const p = getIstParts(date);
  return `${p.day}-${p.monthShort}-${p.year}`;
}

export function toIstEditableString(input: unknown): string {
  const date = parseDateFlexible(input);
  if (!date) return '';
  const p = getIstParts(date);
  return `${p.year}-${p.monthNum}-${p.day} ${p.hour}:${p.minute} IST`;
}

export function formatContractPeriod(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const startRaw = String(obj.start ?? obj.from ?? obj.startDate ?? '').trim();
    const endRaw = String(obj.end ?? obj.to ?? obj.endDate ?? '').trim();
    const startDate = startRaw ? parseDateFlexible(startRaw) : null;
    const endDate = endRaw ? parseDateFlexible(endRaw) : null;
    if (startDate && endDate) {
      return `${formatIstDate(startDate)} to ${formatIstDate(endDate)}`;
    }
    return [startRaw, endRaw].filter(Boolean).join(' to ').slice(0, 128);
  }
  const text = String(raw).trim();
  if (!text) return '';

  // Try splitting range like "<date1> to <date2>" or "<date1> - <date2>" or "<date1> – <date2>"
  const rangeParts = text.split(/\s+(?:to|until|through|–|—)\s+|\s+-\s+/i);
  if (rangeParts.length === 2) {
    const d1 = parseDateFlexible(rangeParts[0]);
    const d2 = parseDateFlexible(rangeParts[1]);
    if (d1 && d2) {
      const hasTime1 = /\d{1,2}:\d{2}/.test(rangeParts[0]);
      const hasTime2 = /\d{1,2}:\d{2}/.test(rangeParts[1]);
      const f1 = hasTime1 ? formatIstDateTime(d1) : formatIstDate(d1);
      const f2 = hasTime2 ? formatIstDateTime(d2) : formatIstDate(d2);
      return `${f1} to ${f2}`.slice(0, 128);
    }
  }

  const single = parseDateFlexible(text);
  if (single) {
    return (/\d{1,2}:\d{2}/.test(text)
      ? formatIstDateTime(single)
      : formatIstDate(single)
    ).slice(0, 128);
  }

  return text.slice(0, 128);
}

export function toIstDatetimeLocalValue(date: Date): string {
  const p = getIstParts(date);
  return `${p.year}-${p.monthNum}-${p.day}T${p.hour}:${p.minute}`;
}

export function computeDeadlineStatus(
  deadlineVal: unknown,
  nowMs: number
): {
  isClosed: boolean;
  hasDeadline: boolean;
  label: string;
  urgency: 'nominal' | 'warning' | 'closed';
} {
  const deadline = parseDateFlexible(deadlineVal);
  if (!deadline) {
    return {
      isClosed: false,
      hasDeadline: false,
      label: 'No deadline',
      urgency: 'warning',
    };
  }
  const diffMs = deadline.getTime() - nowMs;
  if (diffMs <= 0) {
    return { isClosed: true, hasDeadline: true, label: 'Closed', urgency: 'closed' };
  }
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;

  let label = '';
  if (days > 0) {
    label = `${days}d ${hours}h left`;
  } else if (hours > 0) {
    label = `${hours}h ${mins}m left`;
  } else {
    label = `${mins}m left`;
  }

  return {
    isClosed: false,
    hasDeadline: true,
    label,
    urgency: diffMs <= 24 * 60 * 60 * 1000 ? 'warning' : 'nominal',
  };
}

export interface SubmissionTimingDetails {
  status: 'on_time' | 'late' | 'unknown' | 'no_deadline';
  receivedText: string;
  deadlineText: string;
  diffText: string;
  fullDetailText: string;
  badgeText: string | null;
  hours: number;
  minutes: number;
}

export function formatSubmissionTiming(
  receivedAtVal: unknown,
  deadlineVal: unknown
): SubmissionTimingDetails {
  const deadlineDate = parseDateFlexible(deadlineVal);
  const deadlineText = deadlineDate ? formatIstDateTimeClean(deadlineDate) : 'No deadline';

  if (!receivedAtVal) {
    return {
      status: 'unknown',
      receivedText: 'Unknown',
      deadlineText,
      diffText: 'Received time unknown — please set',
      fullDetailText: `Deadline: ${deadlineText} · Received time unknown — please set`,
      badgeText: null,
      hours: 0,
      minutes: 0,
    };
  }

  const receivedDate = parseDateFlexible(receivedAtVal);
  if (!receivedDate) {
    return {
      status: 'unknown',
      receivedText: String(receivedAtVal),
      deadlineText,
      diffText: 'Received time unknown — please set',
      fullDetailText: `Deadline: ${deadlineText} · Received time unknown — please set`,
      badgeText: null,
      hours: 0,
      minutes: 0,
    };
  }

  const receivedText = formatIstDateTimeClean(receivedDate);

  if (!deadlineDate) {
    return {
      status: 'no_deadline',
      receivedText,
      deadlineText: 'No deadline',
      diffText: 'No deadline set',
      fullDetailText: `Received: ${receivedText} · No deadline set`,
      badgeText: null,
      hours: 0,
      minutes: 0,
    };
  }

  const diffMs = deadlineDate.getTime() - receivedDate.getTime();
  if (diffMs >= 0) {
    const diffSeconds = Math.round(diffMs / 1000);
    const hours = Math.floor(diffSeconds / 3600);
    const minutes = Math.floor((diffSeconds % 3600) / 60);
    const timeStr = `${hours}h ${minutes}m before deadline`;
    return {
      status: 'on_time',
      receivedText,
      deadlineText,
      diffText: `On time (${timeStr})`,
      fullDetailText: `Received: ${receivedText} · Deadline: ${deadlineText} · On time (${timeStr})`,
      badgeText: `On time (${timeStr})`,
      hours,
      minutes,
    };
  } else {
    const lateMs = Math.abs(diffMs);
    const lateSeconds = Math.round(lateMs / 1000);
    const hours = Math.floor(lateSeconds / 3600);
    const minutes = Math.floor((lateSeconds % 3600) / 60);
    const timeStr = `${hours}h ${minutes}m after deadline`;
    return {
      status: 'late',
      receivedText,
      deadlineText,
      diffText: `LATE (${timeStr})`,
      fullDetailText: `Received: ${receivedText} · Deadline: ${deadlineText} · LATE (${timeStr})`,
      badgeText: `LATE (${timeStr})`,
      hours,
      minutes,
    };
  }
}

export function formatLateBadgeText(
  receivedAtVal: unknown,
  deadlineVal: unknown
): string | null {
  const timing = formatSubmissionTiming(receivedAtVal, deadlineVal);
  if (timing.status === 'late') {
    return timing.badgeText;
  }
  return null;
}
