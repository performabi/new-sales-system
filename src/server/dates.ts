// Business days follow the shop's clock, not UTC (they differ by an hour all summer).
export const BUSINESS_TZ = process.env.BUSINESS_TZ || 'Europe/London';

function offsetMs(at: Date): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: BUSINESS_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(at).map((x) => [x.type, x.value]),
  );
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at.getTime() / 1000) * 1000;
}

export function isDay(day: unknown): day is string {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`));
}

/** UTC instant at which the given business day starts. */
export function dayStart(day: string): string {
  const guess = new Date(`${day}T00:00:00Z`);
  return new Date(guess.getTime() - offsetMs(new Date(guess.getTime() - offsetMs(guess)))).toISOString();
}

/** Last millisecond of the given business day. */
export function dayEnd(day: string): string {
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return new Date(Date.parse(dayStart(next)) - 1).toISOString();
}

export function localDate(at: string | Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

export function localDateTime(at: string | Date): string {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(at));
  return `${localDate(at)} ${time}`;
}
