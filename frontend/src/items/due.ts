// Due dates: a calendar day (`YYYY-MM-DD`, no time, no time zone), compared with the day it
// is where the browser is.

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY = 24 * 60 * 60 * 1000

interface Day {
  year: number
  month: number
  day: number
}

function parseDay(iso: string): Day {
  const [year, month, day] = iso.split('-').map(Number)
  return { year, month, day }
}

/** Days since 1970 of a calendar day: no time zone or daylight saving time in between. */
function dayNumber({ year, month, day }: Day): number {
  return Math.round(Date.UTC(year, month - 1, day) / DAY)
}

function localDay(now: Date): Day {
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() }
}

/** The calendar day it is at `moment` where the browser is, as `YYYY-MM-DD`. */
export function isoDay(moment: Date): string {
  const { year, month, day } = localDay(moment)
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** "24 Dec 2026": the day in full, for the details and the activity log. */
export function formatDueDate(iso: string): string {
  const { year, month, day } = parseDay(iso)
  return `${day} ${MONTHS[month - 1]} ${year}`
}

export interface DueLabel {
  /** What the row shows: "Today", "Tomorrow", "Yesterday", "Mon", "15 Dec" or "15 Dec 2027". */
  text: string
  /** The day has passed and the item is not done. */
  overdue: boolean
  /** The accessible name: "Due today", "Due 10 Dec, overdue". */
  name: string
}

/**
 * How a row shows a due date, seen from `now`: the nearest days by name, the next six by
 * their weekday, then the date (with the year when it is not this year). An item is overdue
 * when the day has passed and it is not `done`: a done item's date is history.
 */
export function dueLabel(iso: string, { now = new Date(), done = false }: { now?: Date; done?: boolean } = {}): DueLabel {
  const due = parseDay(iso)
  const today = localDay(now)
  const days = dayNumber(due) - dayNumber(today)
  let text: string
  if (days === 0) {
    text = 'Today'
  } else if (days === 1) {
    text = 'Tomorrow'
  } else if (days === -1) {
    text = 'Yesterday'
  } else if (days > 1 && days < 7) {
    text = WEEKDAYS[new Date(Date.UTC(due.year, due.month - 1, due.day)).getUTCDay()]
  } else {
    text = `${due.day} ${MONTHS[due.month - 1]}${due.year === today.year ? '' : ` ${due.year}`}`
  }
  const overdue = days < 0 && !done
  const spoken = Math.abs(days) <= 1 ? text.toLowerCase() : text
  return { text, overdue, name: `Due ${spoken}${overdue ? ', overdue' : ''}` }
}
