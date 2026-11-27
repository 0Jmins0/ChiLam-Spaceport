const HONG_KONG_TIME_ZONE = 'Asia/Hong_Kong';
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

function partsFor(date: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: HONG_KONG_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

export function formatHongKongDateTimeLocal(value: string | Date | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = partsFor(date);
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function parseHongKongDateTime(value: string): Date {
  const trimmed = value.trim();
  const local = LOCAL_DATE_TIME.exec(trimmed);
  const date = local
    ? new Date(
        `${local[1]}-${local[2]}-${local[3]}T${local[4]}:${local[5]}:${local[6] ?? '00'}+08:00`,
      )
    : new Date(trimmed);
  if (Number.isNaN(date.getTime())) throw new Error('发布时间格式无效');
  if (local) {
    const parts = partsFor(date);
    const normalized = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
    const expected = `${local[1]}-${local[2]}-${local[3]}T${local[4]}:${local[5]}:${local[6] ?? '00'}`;
    if (normalized !== expected) throw new Error('发布时间格式无效');
  }
  return date;
}
