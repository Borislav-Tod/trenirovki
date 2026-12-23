// Date helpers. All dates are plain "YYYY-MM-DD" strings in the player's local time.
(function (root) {
  'use strict';
  const VC = (root.VC = root.VC || {});

  const WEEKDAYS = ['неделя', 'понеделник', 'вторник', 'сряда', 'четвъртък', 'петък', 'събота'];
  const WEEKDAYS_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const DAY_MS = 86400000;

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function iso(y, m, d) {
    return y + '-' + pad(m) + '-' + pad(d);
  }

  function toUtc(s) {
    const p = s.split('-').map(Number);
    return Date.UTC(p[0], p[1] - 1, p[2]);
  }

  function fromUtc(ms) {
    const d = new Date(ms);
    return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  function addDays(s, n) {
    return fromUtc(toUtc(s) + n * DAY_MS);
  }

  function isValid(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }

  // Coaches write "21.12" without a year. Pick the year that puts the date
  // closest to the reference date, so 02.01 written in late December is next year.
  function resolve(d, m, refIso) {
    const ref = toUtc(refIso);
    const refYear = Number(refIso.slice(0, 4));
    let best = null;
    let bestDiff = Infinity;
    for (const y of [refYear - 1, refYear, refYear + 1]) {
      if (!isValid(y, m, d)) continue;
      const diff = Math.abs(Date.UTC(y, m - 1, d) - ref);
      if (diff < bestDiff) {
        best = iso(y, m, d);
        bestDiff = diff;
      }
    }
    return best;
  }

  function range(start, end, max) {
    const out = [];
    let cur = start;
    while (cur <= end && out.length < (max || 62)) {
      out.push(cur);
      cur = addDays(cur, 1);
    }
    return out;
  }

  function today() {
    const d = new Date();
    return iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  function weekday(s) {
    return WEEKDAYS[new Date(toUtc(s)).getUTCDay()];
  }

  // "Пн 21.12"
  function short(s) {
    return WEEKDAYS_SHORT[new Date(toUtc(s)).getUTCDay()] + ' ' + s.slice(8, 10) + '.' + s.slice(5, 7);
  }

  // "21.12.2026"
  function full(s) {
    return s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4);
  }

  VC.dates = { pad, iso, addDays, isValid, resolve, range, today, weekday, short, full };
})(typeof window !== 'undefined' ? window : globalThis);
