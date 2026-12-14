'use strict';

function zonedParts(date = new Date(), timeZone = 'Europe/Amsterdam') {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
}
function dateKey(year, month, day) {
  return `${year}-${month}-${day}`;
}
function latestSundayKey(date = new Date(), timeZone = 'Europe/Amsterdam') {
  const parts = zonedParts(date, timeZone);
  if (parts.weekday === 'Sun' && Number(parts.hour) < 12) return null;
  const weekdayOffset = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday];
  const day = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - weekdayOffset));
  return dateKey(String(day.getUTCFullYear()), String(day.getUTCMonth() + 1).padStart(2, '0'), String(day.getUTCDate()).padStart(2, '0'));
}
function isSundayBeforeNoon(date = new Date(), timeZone = 'Europe/Amsterdam') {
  const parts = zonedParts(date, timeZone);
  return parts.weekday === 'Sun' && Number(parts.hour) < 12;
}
module.exports = { zonedParts, latestSundayKey, isSundayBeforeNoon };
