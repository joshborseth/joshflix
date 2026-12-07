import { Number, Order } from 'effect'

const pad = (value: number): string => value.toString().padStart(2, '0')

/** "42:10", or "1:02:03" past an hour. */
export const formatClock = (totalSecs: number): string => {
  const wholeSecs = Math.max(0, Math.floor(totalSecs))
  const hours = Math.floor(wholeSecs / 3600)
  const minutes = Math.floor((wholeSecs % 3600) / 60)
  const secs = wholeSecs % 60

  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(secs)}`
    : `${minutes}:${pad(secs)}`
}

/** "-12:04": what is left of a video. */
export const formatRemaining = (positionSecs: number, durationSecs: number) =>
  `-${formatClock(durationSecs - positionSecs)}`

/** "1 h 52 min" or "48 min". */
export const formatMinutes = (totalSecs: number): string => {
  const minutes = Math.round(totalSecs / 60)
  const hours = Math.floor(minutes / 60)
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`
}

/** How far through a video the position is, from 0 to 1. */
export const progressFraction = (
  positionSecs: number,
  durationSecs: number,
): number =>
  durationSecs > 0
    ? Order.clamp(Number.Order)({ minimum: 0, maximum: 1 })(
        positionSecs / durationSecs,
      )
    : 0

/** "Mar 14, 2027" from an RFC 3339 date. */
export const formatAirDate = (rfc3339: string): string =>
  new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    // Air dates are calendar days stored as midnight UTC.
    timeZone: 'UTC',
  }).format(new Date(rfc3339))
