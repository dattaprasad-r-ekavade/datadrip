export interface CompleteDatePeriod {
  since: string;
  until: string;
  previousSince: string;
  previousUntil: string;
  startDate: Date;
  endDate: Date;
  previousStartDate: Date;
  previousEndDate: Date;
  timezone: string;
}

const YYYY_MM_DD_RE = /^\d{4}-\d{2}-\d{2}$/;

const formatLocalYmd = (date: Date, timezone: string): string => {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  }
};

const shiftYmd = (ymd: string, deltaDays: number): string => {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
};

export const isValidYmd = (value: string | undefined): value is string =>
  Boolean(value && YYYY_MM_DD_RE.test(value));

/**
 * Computes complete account-local calendar day boundaries, excluding the
 * incomplete current day by default so period-over-period metrics are accurate.
 */
export function getCompleteAccountLocalPeriod(
  days: number,
  timezone = "Asia/Kolkata",
  options?: { includeToday?: boolean; now?: Date; since?: string; until?: string }
): CompleteDatePeriod {
  const normalizedDays = Math.min(90, Math.max(1, Math.floor(days)));
  const now = options?.now ?? new Date();

  let until: string;
  let since: string;

  if (isValidYmd(options?.since) && isValidYmd(options?.until)) {
    since = options.since;
    until = options.until;
  } else {
    const todayLocal = formatLocalYmd(now, timezone);
    until = options?.includeToday ? todayLocal : shiftYmd(todayLocal, -1);
    since = shiftYmd(until, -(normalizedDays - 1));
  }

  const spanDays = Math.max(
    1,
    Math.round(
      (new Date(`${until}T00:00:00.000Z`).getTime() -
        new Date(`${since}T00:00:00.000Z`).getTime()) /
        (24 * 60 * 60 * 1000)
    ) + 1
  );

  const previousUntil = shiftYmd(since, -1);
  const previousSince = shiftYmd(previousUntil, -(spanDays - 1));

  return {
    since,
    until,
    previousSince,
    previousUntil,
    startDate: new Date(`${since}T00:00:00.000Z`),
    endDate: new Date(`${until}T23:59:59.999Z`),
    previousStartDate: new Date(`${previousSince}T00:00:00.000Z`),
    previousEndDate: new Date(`${previousUntil}T23:59:59.999Z`),
    timezone,
  };
}
