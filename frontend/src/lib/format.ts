// Unambiguous English dates ("25 Sep 2026, 21:02"). Built by hand: Chrome's en-GB short
// month for September is "Sept".
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatDate(value: string | Date): string {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

export function formatDateTime(value: string | Date): string {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return `${formatDate(d)}, ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
