/**
 * scheduler-utils.ts — pure helpers for trigger matching.
 *
 * Used by the scheduler engine and independently testable. All functions are
 * pure: they accept an explicit `now` Date rather than reading Date.now()
 * internally, so tests can drive them across time-zones, DST boundaries, and
 * edge cases without touching the system clock.
 *
 * Both daily and weekly matchers work in the LOCAL timezone of the host,
 * matching the semantics of platform cron / launchd StartCalendarInterval:
 * "Sunday 04:30" means 04:30 in the host's local time, not 04:30 UTC.
 */

export interface DailyTrigger {
  /** Hour of day (0–23). */
  hour: number;
  /** Minute of hour (0–59). */
  minute: number;
}

export interface WeeklyTrigger {
  /** Day of week: 0 = Sunday, 1 = Monday, …, 6 = Saturday (matches Date.getDay()). */
  weekday: number;
  /** Hour of day (0–23). */
  hour: number;
  /** Minute of hour (0–59). */
  minute: number;
}

/** True iff `now` is at the exact hour:minute specified by `trigger` (local time). */
export function matchesDailyTrigger(now: Date, trigger: DailyTrigger): boolean {
  return now.getHours() === trigger.hour && now.getMinutes() === trigger.minute;
}

/** True iff `now` is at the weekday + hour:minute specified by `trigger` (local time). */
export function matchesWeeklyTrigger(now: Date, trigger: WeeklyTrigger): boolean {
  return (
    now.getDay() === trigger.weekday &&
    now.getHours() === trigger.hour &&
    now.getMinutes() === trigger.minute
  );
}

/**
 * Compute the next wall-clock firing time for a weekly trigger.
 * Returns a Date in local time. Used for diagnostics ("next run at …").
 */
export function nextWeeklyFireTime(now: Date, trigger: WeeklyTrigger): Date {
  const result = new Date(now);
  result.setSeconds(0, 0);
  result.setHours(trigger.hour, trigger.minute, 0, 0);

  let dayDiff = (trigger.weekday - now.getDay() + 7) % 7;
  if (dayDiff === 0) {
    // Today is the trigger weekday — has the trigger time already passed?
    if (
      now.getHours() > trigger.hour ||
      (now.getHours() === trigger.hour && now.getMinutes() >= trigger.minute)
    ) {
      dayDiff = 7;
    }
  }
  result.setDate(result.getDate() + dayDiff);
  return result;
}

/**
 * Most recent past firing time for a daily trigger.
 * If today's fire time is still in the future, returns yesterday's.
 * Used by boot-time catch-up: "was the most recent expected run done?"
 */
export function lastDailyFireTime(now: Date, trigger: DailyTrigger): Date {
  const result = new Date(now);
  result.setHours(trigger.hour, trigger.minute, 0, 0);
  if (result.getTime() > now.getTime()) {
    result.setDate(result.getDate() - 1);
  }
  return result;
}

/**
 * Most recent past firing time for a weekly trigger.
 * If this week's fire time is still in the future, returns last week's.
 */
export function lastWeeklyFireTime(now: Date, trigger: WeeklyTrigger): Date {
  const result = new Date(now);
  result.setHours(trigger.hour, trigger.minute, 0, 0);
  let dayDiff = (now.getDay() - trigger.weekday + 7) % 7;
  if (dayDiff === 0 && result.getTime() > now.getTime()) {
    dayDiff = 7;
  }
  result.setDate(result.getDate() - dayDiff);
  return result;
}

/**
 * True iff `a` and `b` fall on the same calendar date in local time.
 *
 * Used by boot-time catch-up instead of a raw timestamp comparison:
 * a manual run at 09:00 should not re-trigger via catch-up after the
 * scheduled 11:00 on the same day.
 */
export function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * True iff `a` and `b` fall in the same calendar week (Sun–Sat, local time).
 * Week is anchored to Sunday to match Date.getDay() (0 = Sunday).
 */
export function sameCalendarWeek(a: Date, b: Date): boolean {
  const weekStart = (d: Date): number => {
    const sunday = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    sunday.setDate(sunday.getDate() - sunday.getDay());
    return sunday.getTime();
  };
  return weekStart(a) === weekStart(b);
}

/** Format a Date as "YYYY-MM-DD HH:MM (Day)" in local time. For log messages. */
export function formatLocalTime(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (${days[d.getDay()]})`;
}
