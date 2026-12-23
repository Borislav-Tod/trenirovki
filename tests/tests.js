(function () {
  'use strict';
  const { parser, planner } = window.VC;
  const out = [];
  let failed = 0;

  function eq(name, actual, expected) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) out.push('ok   ' + name);
    else {
      failed++;
      out.push('FAIL ' + name + '\n     got:      ' + a + '\n     expected: ' + e);
    }
  }

  const ME = 'Борислав Тодоров';
  const brief = (r) => r.statements.map((s) => [s.date, s.kind, s.scope, s.sessions.map((x) => x.coach + ' ' + x.start + '-' + x.end).join(', ')]);

  // --- The schedule from the coach, as pasted by the player ---
  const schedule = `21.12 (ПОНЕДЕЛНИК)
<А.А.> 9:30 - 11:00 /U18+U20/
<К.К > 15:00 - 16:30 /U18+U20/

22.12 (ВТОРНИК)
<А.А.> 9:30 - 11:00 /U18+U20/
<К.К > 15:00 - 16:30 /U18+U20/

23-26.12
ПОЧИВАТЕ

27 - 30.12
ТРЕНИРАМЕ (ще ви пиша допълнителн)

31.12 - 02.01
ПОЧИВАТЕ

03.01. (НЕДЕЛЯ)
ТРЕНИРАМЕ (ще ви пиша допълнително за час)`;

  const r1 = parser.parseMessage(schedule, { author: 'Алекс', msgDate: '2026-12-20', myName: ME });
  eq('schedule: confident', r1.confident, true);
  eq('schedule: unrecognized', r1.unrecognized, []);
  eq('schedule: statements', brief(r1), [
    ['2026-12-21', 'training', 'whole_day', 'Алекс 09:30-11:00, Кристиян 15:00-16:30'],
    ['2026-12-22', 'training', 'whole_day', 'Алекс 09:30-11:00, Кристиян 15:00-16:30'],
    ['2026-12-23', 'rest', 'whole_day', ''],
    ['2026-12-24', 'rest', 'whole_day', ''],
    ['2026-12-25', 'rest', 'whole_day', ''],
    ['2026-12-26', 'rest', 'whole_day', ''],
    ['2026-12-27', 'training_time_unknown', 'whole_day', ''],
    ['2026-12-28', 'training_time_unknown', 'whole_day', ''],
    ['2026-12-29', 'training_time_unknown', 'whole_day', ''],
    ['2026-12-30', 'training_time_unknown', 'whole_day', ''],
    ['2026-12-31', 'rest', 'whole_day', ''],
    ['2027-01-01', 'rest', 'whole_day', ''],
    ['2027-01-02', 'rest', 'whole_day', ''],
    ['2027-01-03', 'training_time_unknown', 'whole_day', ''],
  ]);

  // Pasted on 02.01: 21.12 still belongs to the previous year.
  const r1b = parser.parseMessage('21.12\n<В.Н> 10:00 - 12:00', { author: 'Алекс', msgDate: '2027-01-02', myName: ME });
  eq('year rollback + Viktor', brief(r1b), [['2026-12-21', 'training', 'whole_day', 'Виктор 10:00-12:00']]);

  // --- Group filtering and messy initials ---
  const r2 = parser.parseMessage('05.01\n<A.A..> 9:30 - 11:00 /U20/\n<  К . К  > 15.00 - 17.00 /U18/', {
    author: 'Алекс', msgDate: '2027-01-01', myName: ME,
  });
  eq('U20 skipped, latin initials, dotted times', brief(r2), [['2027-01-05', 'training', 'whole_day', 'Кристиян 15:00-17:00']]);

  const r3 = parser.parseMessage('06.01\n<А.А.> 9:30 - 11:00 /U20/', { author: 'Алекс', msgDate: '2027-01-01', myName: ME });
  eq('only U20 -> empty training day', brief(r3), [['2027-01-06', 'training', 'whole_day', '']]);

  // --- Call-up from Kristian ---
  const callUp = (names) =>
    'Изброените бъдете на тренировката от 19:00 [Ако някой не може да дойде, да пише]\n' + names.map((n) => '@' + n + ' ').join('\n');
  const others = ['Ivan', 'Nasko', 'Матей', 'Сами - Су', 'Николай Димов', 'emo', 'Борис Парашкевов', 'Vasil'];

  const r4 = parser.parseMessage(callUp(others), { author: 'Кристиян', msgDate: '2026-12-23', myName: ME });
  eq('call-up without me: confident', r4.confident, true);
  eq('call-up without me: no statements', r4.statements.length, 0);

  const r5 = parser.parseMessage(callUp(others.concat(['Борислав Тодоров'])), { author: 'Кристиян', msgDate: '2026-12-23', myName: ME });
  eq('call-up with me', brief(r5), [['2026-12-23', 'training', 'coach_only', 'Кристиян 19:00-']]);

  const r6 = parser.parseMessage(callUp(['Борислав']), { author: 'Кристиян', msgDate: '2026-12-23', myName: ME });
  eq('call-up first name only -> ask', r6.confident, false);

  // --- Things that must go to Claude ---
  const r7 = parser.parseMessage('Утре тренираме по-рано, в 17:30', { author: 'Кристиян', msgDate: '2026-12-23', myName: ME });
  eq('free text -> not confident', r7.confident, false);

  // --- Viber copy prefix ---
  const v = parser.stripViberHeaders('[23.12.2026 10:15] Кристиян Киряков: Изброените бъдете от 19:00\n@Борислав Тодоров');
  eq('viber prefix', [v.author, v.date, v.text.split('\n')[0]], ['Кристиян', '2026-12-23', 'Изброените бъдете от 19:00']);

  // --- Planner ---
  const ops = (plan) => plan.days.map((d) => d.date + ': ' + d.ops.map((o) => o.action + ' ' + planner.describe(o).slice(9)).join(' | '));

  const fresh = planner.computePlan(r1.statements.slice(0, 1).concat(r1.statements.slice(6, 7)), []);
  eq('plan on empty calendar', ops(fresh), [
    '2026-12-21: create 09:30–11:00 Алекс | create 15:00–16:30 Кристиян',
    '2026-12-27: create цял ден, час предстои',
  ]);

  const existing = [
    { id: 'a', date: '2026-12-21', allDay: false, start: '09:30', end: '11:00', coach: 'Алекс' },
    { id: 'b', date: '2026-12-21', allDay: false, start: '15:00', end: '16:30', coach: 'Кристиян' },
    { id: 'c', date: '2026-12-23', allDay: true, start: null, end: null, coach: null },
    { id: 'd', date: '2026-12-24', allDay: false, start: '10:00', end: '12:00', coach: 'Алекс' },
  ];
  eq('same schedule twice -> no changes', planner.computePlan(r1.statements.slice(0, 1), existing.slice(0, 2)).creates, 0);

  const kristian19 = [{ date: '2026-12-21', kind: 'training', scope: 'coach_only', coach: 'Кристиян', sessions: [{ coach: 'Кристиян', start: '19:00', end: '' }] }];
  eq('call-up replaces only Kristian, default 2h', ops(planner.computePlan(kristian19, existing)), [
    '2026-12-21: keep 09:30–11:00 Алекс | delete 15:00–16:30 Кристиян | create 19:00–21:00 Кристиян',
  ]);

  const allDayThenTime = [{ date: '2026-12-23', kind: 'training', scope: 'coach_only', coach: 'Кристиян', sessions: [{ coach: 'Кристиян', start: '10:00', end: '11:30' }] }];
  eq('time replaces all-day placeholder', ops(planner.computePlan(allDayThenTime, existing)), [
    '2026-12-23: delete цял ден, час предстои | create 10:00–11:30 Кристиян',
  ]);

  const rest = [{ date: '2026-12-24', kind: 'rest', scope: 'whole_day', coach: '', sessions: [] }];
  eq('rest deletes training', ops(planner.computePlan(rest, existing)), ['2026-12-24: delete 10:00–12:00 Алекс']);

  const unknown = [{ date: '2026-12-24', kind: 'training_time_unknown', scope: 'whole_day', coach: '', sessions: [] }];
  eq('time-unknown keeps known time', ops(planner.computePlan(unknown, existing)), ['2026-12-24: keep 10:00–12:00 Алекс']);

  const ev = planner.toGoogle({ action: 'create', date: '2026-12-27', allDay: true, coach: null }, { address: 'X', source: { author: 'Алекс', msgDate: '2026-12-20', text: 't' } });
  eq('all-day event shape', [ev.summary, ev.start, ev.end, ev.colorId, ev.reminders.overrides[0].minutes], ['🏐 Волейбол – час предстои', { date: '2026-12-27' }, { date: '2026-12-28' }, '5', 240]);
  const ev2 = planner.toGoogle({ action: 'create', date: '2026-12-21', allDay: false, start: '19:00', end: '21:00', coach: 'Кристиян' }, { address: 'X', source: {} });
  eq('timed event shape', [ev2.summary, ev2.start.dateTime, ev2.reminders.overrides[0].minutes], ['🏐 Волейбол – Кристиян', '2026-12-21T19:00:00', 60]);

  out.unshift(failed ? 'FAILED: ' + failed : 'ALL PASSED');
  document.getElementById('out').textContent = out.join('\n');
})();
