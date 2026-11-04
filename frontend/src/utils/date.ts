/**
 * date.ts — robust date parser & formatter for CampusPrint.
 * Handles Postgres ISO strings, Unix timestamps in seconds (10 digits),
 * Unix timestamps in milliseconds (13 digits), and invalid/null dates safely.
 */

export function parseDateSafe(input: unknown): Date | null {
  if (input === null || input === undefined || input === '') {
    return null;
  }

  // If already a Date object
  if (input instanceof Date) {
    return isNaN(input.getTime()) ? null : input;
  }

  // If number or numeric string
  if (typeof input === 'number' || (typeof input === 'string' && /^\d+$/.test(input.trim()))) {
    const num = Number(input);
    if (isNaN(num) || num <= 0) return null;
    // Unix epoch in seconds (typically < 100000000000)
    const ms = num < 1e11 ? num * 1000 : num;
    const d = new Date(ms);
    return isNaN(d.getTime()) ? null : d;
  }

  // If ISO string or formatted string
  if (typeof input === 'string') {
    const d = new Date(input);
    return isNaN(d.getTime()) ? null : d;
  }

  return null;
}

export function formatOrderDate(input: unknown, fallback = 'Recently'): string {
  const d = parseDateSafe(input);
  if (!d) return fallback;

  const now = new Date();
  const isSameDay =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday =
    d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();

  const timeStr = d.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  if (isSameDay) {
    return `Today, ${timeStr}`;
  }

  if (isYesterday) {
    return `Yesterday, ${timeStr}`;
  }

  const dateStr = d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
  });

  return `${dateStr}, ${timeStr}`;
}
