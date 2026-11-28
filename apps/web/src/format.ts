const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const moment = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'short',
});

function format(formatter: Intl.DateTimeFormat, iso: string | undefined) {
  const date = new Date(iso ?? '');
  return Number.isNaN(date.getTime()) ? '—' : formatter.format(date);
}

export const formatDay = (iso: string | undefined) => format(day, iso);
export const formatMoment = (iso: string | undefined) => format(moment, iso);
