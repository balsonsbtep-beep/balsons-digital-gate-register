// JTRWF operates on Indian Standard Time, UTC+05:30 year-round.
export function siteDay(value: string | Date = new Date()): string {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms + 330 * 60000).toISOString().slice(0, 10) : '';
}
