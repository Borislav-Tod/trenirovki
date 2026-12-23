// Turns statements about days into calendar operations, given the events the
// app already put in the calendar. Days no statement mentions are never touched.
(function (root) {
  'use strict';
  const VC = (root.VC = root.VC || {});
  const D = VC.dates;

  const DEFAULT_MINUTES = 120;
  const TIME_ZONE = 'Europe/Sofia';

  function defaultEnd(start) {
    const [h, m] = start.split(':').map(Number);
    const t = Math.min(h * 60 + m + DEFAULT_MINUTES, 23 * 60 + 59);
    return D.pad(Math.floor(t / 60)) + ':' + D.pad(t % 60);
  }

  // Google event -> { id, date, allDay, start, end, coach }
  function fromGoogle(ev) {
    const allDay = !!ev.start.date;
    const priv = (ev.extendedProperties && ev.extendedProperties.private) || {};
    return {
      id: ev.id,
      date: allDay ? ev.start.date : ev.start.dateTime.slice(0, 10),
      allDay,
      start: allDay ? null : ev.start.dateTime.slice(11, 16),
      end: allDay ? null : ev.end.dateTime.slice(11, 16),
      coach: priv.coach || null,
    };
  }

  // Several statements about one date in one message are combined.
  function merge(statements) {
    const byDate = new Map();
    for (const s of statements) {
      const prev = byDate.get(s.date);
      const copy = Object.assign({}, s, { sessions: (s.sessions || []).slice() });
      if (prev && prev.kind === 'training' && s.kind === 'training') {
        prev.sessions = prev.sessions.concat(copy.sessions);
        if (s.scope === 'whole_day') prev.scope = 'whole_day';
      } else {
        byDate.set(s.date, copy);
      }
    }
    return Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  function sameSession(e, d) {
    return !e.allDay && e.start === d.start && e.end === d.end && (e.coach || null) === (d.coach || null);
  }

  function planDay(st, existing) {
    const ops = [];
    const notes = [];
    const keep = (e) => ops.push({ action: 'keep', existing: e });
    const del = (e) => ops.push({ action: 'delete', existing: e });

    if (st.kind === 'rest') {
      existing.forEach(del);
      if (!existing.length) notes.push('Почивка.');
    } else if (st.kind === 'training_time_unknown') {
      const timed = existing.filter((e) => !e.allDay);
      const allDay = existing.filter((e) => e.allDay);
      if (timed.length) {
        existing.forEach(keep);
        notes.push('Вече има тренировка с точен час, оставям я.');
      } else if (allDay.length) {
        allDay.forEach((e, i) => (i === 0 ? keep(e) : del(e)));
      } else {
        ops.push({ action: 'create', date: st.date, allDay: true, coach: null });
      }
    } else {
      const coaches = new Set(st.sessions.map((s) => s.coach || null));
      if (st.coach) coaches.add(st.coach);
      const relevant =
        st.scope === 'whole_day' ? existing : existing.filter((e) => e.allDay || coaches.has(e.coach || null));
      const desired = [];
      for (const s of st.sessions) {
        const d = { start: s.start, end: s.end || defaultEnd(s.start), coach: s.coach || null };
        if (!desired.some((x) => x.start === d.start && x.end === d.end && x.coach === d.coach)) desired.push(d);
      }
      const used = new Set();
      for (const d of desired) {
        const match = relevant.find((e) => !used.has(e) && sameSession(e, d));
        if (match) {
          used.add(match);
          keep(match);
        } else {
          ops.push(Object.assign({ action: 'create', date: st.date, allDay: false }, d));
        }
      }
      relevant.filter((e) => !used.has(e)).forEach(del);
      existing.filter((e) => !relevant.includes(e)).forEach(keep);
      if (!desired.length) notes.push('Няма тренировка за U18 в този ден.');
    }

    const order = (op) => {
      const x = op.existing || op;
      return x.allDay ? '00:00' : x.start;
    };
    ops.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
    return { date: st.date, kind: st.kind, ops, notes };
  }

  function computePlan(statements, existing) {
    const byDate = {};
    for (const e of existing) (byDate[e.date] = byDate[e.date] || []).push(e);
    const days = merge(statements).map((st) => planDay(st, byDate[st.date] || []));
    let creates = 0;
    let deletes = 0;
    days.forEach((d) =>
      d.ops.forEach((op) => {
        if (op.action === 'create') creates++;
        if (op.action === 'delete') deletes++;
      })
    );
    return { days, creates, deletes };
  }

  function title(x) {
    return x.allDay ? '🏐 Волейбол – час предстои' : '🏐 Волейбол – ' + (x.coach || 'тренировка');
  }

  function describe(op) {
    const x = op.existing || op;
    const when = x.allDay ? 'цял ден, час предстои' : x.start + '–' + x.end + (x.coach ? ' ' + x.coach : '');
    return D.short(x.date) + ' ' + when;
  }

  // ctx: { address, source: { author, msgDate, text } }
  function toGoogle(op, ctx) {
    const src = ctx.source || {};
    const description = [
      op.allDay ? 'Часът още не е обявен.' : 'Треньор: ' + (op.coach || 'не е посочен'),
      'Източник: съобщение от ' + (src.author || '?') + (src.msgDate ? ' (' + D.full(src.msgDate) + ')' : ''),
      '',
      (src.text || '').slice(0, 3000),
      '',
      'Добавено от приложението „Тренировки“.',
    ].join('\n');
    const ev = {
      summary: title(op),
      location: ctx.address,
      description,
      colorId: '5',
      extendedProperties: { private: { volleyApp: '1', coach: op.coach || '', kind: op.allDay ? 'allday' : 'timed' } },
    };
    if (op.allDay) {
      ev.start = { date: op.date };
      ev.end = { date: D.addDays(op.date, 1) };
      // All-day events start at 00:00, so 240 minutes before is 20:00 the evening before.
      ev.reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: 240 }] };
    } else {
      ev.start = { dateTime: op.date + 'T' + op.start + ':00', timeZone: TIME_ZONE };
      ev.end = { dateTime: op.date + 'T' + op.end + ':00', timeZone: TIME_ZONE };
      ev.reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }] };
    }
    return ev;
  }

  VC.planner = { computePlan, fromGoogle, toGoogle, describe, defaultEnd, TIME_ZONE };
})(typeof window !== 'undefined' ? window : globalThis);
