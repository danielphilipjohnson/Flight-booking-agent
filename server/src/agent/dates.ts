import { isValid, parseISO } from "date-fns";

export interface ParsedDate {
  date: Date;
  iso: string;
}

export function parseIsoDate(value: string): ParsedDate | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = parseISO(`${value}T00:00:00.000Z`);
  if (!isValid(date) || date.toISOString().slice(0, 10) !== value) return null;
  return { date, iso: value };
}

export function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function dayStartUtc(iso: string): Date {
  const parsed = parseIsoDate(iso);
  if (!parsed) throw new RangeError(`invalid ISO date: ${iso}`);
  return parsed.date;
}

export function dayEndUtc(iso: string): Date {
  return new Date(dayStartUtc(iso).getTime() + 86_400_000);
}

export function addDays(iso: string, days: number): string {
  return isoDay(new Date(dayStartUtc(iso).getTime() + days * 86_400_000));
}

export interface DateWindow {
  from: string;
  to: string;
  start: Date;
  end: Date;
}

export function dateWindow(fromIso: string, days: number): DateWindow {
  const start = dayStartUtc(fromIso);
  const to = addDays(fromIso, days - 1);
  return { from: fromIso, to, start, end: dayEndUtc(to) };
}

export function hhmmUtc(date: Date): string {
  return date.toISOString().slice(11, 16);
}

export function parseHhmm(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}
