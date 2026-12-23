// Reads a coach's Viber message without AI. It only claims to understand a
// message when every line fits a known pattern ("confident"); anything else
// goes to Claude in the chat.
//
// A statement says what one day looks like for the player:
//   { date, kind: 'training' | 'training_time_unknown' | 'rest',
//     scope: 'whole_day' | 'coach_only', coach, sessions: [{ coach, start, end }], source }
(function (root) {
  'use strict';
  const VC = (root.VC = root.VC || {});
  const D = VC.dates;

  const COACHES = { 'АА': 'Алекс', 'КК': 'Кристиян', 'ВН': 'Виктор' };
  // Latin letters that look like Cyrillic ones, in case initials were typed on a Latin keyboard.
  const LATIN = { A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У' };

  const HEADER = /^(\d{1,2})(?:\.(\d{1,2}))?\.?\s*(?:-\s*(\d{1,2})\.(\d{1,2})\.?)?(?=[\s(]|$)/;
  const RANGE_DOT = /(\d{1,2})[:.](\d{2})\s*(?:-|до)\s*(\d{1,2})[:.](\d{2})/;
  const RANGE_COLON = /(\d{1,2}):(\d{2})\s*(?:-|до)\s*(\d{1,2}):(\d{2})/;
  const SINGLE_COLON = /(\d{1,2}):(\d{2})/;
  const SINGLE_HOUR = /(?:от|в)\s*(\d{1,2})\s*(?:ч|часа)(?![а-я])/i;
  const GROUP = /[UУ]\s*-?\s*(\d{2})/gi;

  function normalizeText(text) {
    return text
      .replace(/\r\n?/g, '\n')
      .replace(/[\u00A0\u2007\u202F]/g, ' ')
      .replace(/[\u2010-\u2015\u2212]/g, '-');
  }

  function coachFromInitials(raw) {
    const letters = raw
      .toUpperCase()
      .replace(/[A-Z]/g, (ch) => LATIN[ch] || ch)
      .replace(/[^А-ЯЁ]/g, '');
    return COACHES[letters] || null;
  }

  function hhmm(h, m) {
    h = Number(h);
    m = Number(m);
    if (h > 23 || m > 59) return null;
    return D.pad(h) + ':' + D.pad(m);
  }

  // allowDot: "9.30 - 11.00" is read as times only in lines that cannot hold a date.
  function parseTimes(line, allowDot) {
    const r = (allowDot ? RANGE_DOT : RANGE_COLON).exec(line);
    if (r) {
      const start = hhmm(r[1], r[2]);
      const end = hhmm(r[3], r[4]);
      if (start && end) return { start, end };
    }
    const s = SINGLE_COLON.exec(line);
    if (s && hhmm(s[1], s[2])) return { start: hhmm(s[1], s[2]), end: '' };
    const h = SINGLE_HOUR.exec(line);
    if (h && hhmm(h[1], 0)) return { start: hhmm(h[1], 0), end: '' };
    return null;
  }

  function parseHeader(line, refIso) {
    const m = HEADER.exec(line);
    if (!m) return null;
    const d1 = Number(m[1]);
    const m1 = m[2] ? Number(m[2]) : null;
    if (!m1 && !m[3]) return null;
    let start;
    let end;
    if (m[3]) {
      const d2 = Number(m[3]);
      const m2 = Number(m[4]);
      start = D.resolve(d1, m1 || m2, refIso);
      if (!start) return null;
      end = D.resolve(d2, m2, start);
      if (!end || end < start) return null;
    } else {
      start = D.resolve(d1, m1, refIso);
      if (!start) return null;
      end = start;
    }
    const rest = line
      .slice(m[0].length)
      .trim()
      .replace(/^\(\s*[А-Яа-яA-Za-z]+\s*\)/, '')
      .trim();
    return { dates: D.range(start, end, 31), rest };
  }

  function groupsOf(line) {
    const out = [];
    let g;
    GROUP.lastIndex = 0;
    while ((g = GROUP.exec(line))) out.push(Number(g[1]));
    return out;
  }

  function normalizeName(s) {
    return s
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[^a-zа-я\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Returns an item for a line inside a dated block, or null if the line is not understood.
  function classify(line, author) {
    const bracket = /<([^>]*)>/.exec(line);
    if (bracket) {
      const coach = coachFromInitials(bracket[1]);
      const times = parseTimes(line, true);
      if (!coach || !times) return null;
      const groups = groupsOf(line);
      return { type: 'session', coach, start: times.start, end: times.end, mine: !groups.length || groups.includes(18) };
    }
    if (/почива|няма\s+тренировк/i.test(line)) return { type: 'rest' };
    if (/тренир/i.test(line)) {
      const times = parseTimes(line, false);
      if (!times) return { type: 'allday' };
      const groups = groupsOf(line);
      return { type: 'session', coach: author, start: times.start, end: times.end, mine: !groups.length || groups.includes(18) };
    }
    return null;
  }

  function blockToStatements(block, result) {
    const sessions = block.items.filter((i) => i.type === 'session');
    const rest = block.items.some((i) => i.type === 'rest');
    const allday = block.items.some((i) => i.type === 'allday');
    if (!block.items.length || (rest && (sessions.length || allday))) {
      result.unrecognized.push(block.header);
      return;
    }
    const mine = sessions.filter((s) => s.mine).map((s) => ({ coach: s.coach, start: s.start, end: s.end }));
    if (sessions.length && !mine.length) {
      result.notes.push(block.header + ': тренировката не е за U18.');
    }
    for (const date of block.dates) {
      const st = { date, scope: 'whole_day', coach: '', sessions: [], source: block.header };
      if (rest) st.kind = 'rest';
      else if (sessions.length) {
        st.kind = 'training';
        st.sessions = mine.slice();
      } else st.kind = 'training_time_unknown';
      result.statements.push(st);
    }
  }

  function parseCallUp(lines, opts, result) {
    const mentions = [];
    let times = null;
    let dates = null;
    for (const line of lines) {
      if (line.startsWith('@')) {
        line
          .split('@')
          .map((s) => s.trim())
          .filter(Boolean)
          .forEach((s) => mentions.push(s));
        continue;
      }
      let text = line;
      const h = parseHeader(line, opts.msgDate);
      if (h) {
        dates = h.dates;
        text = h.rest;
      }
      if (!times) times = parseTimes(text, false);
    }

    const me = normalizeName(opts.myName);
    const firstName = me.split(' ')[0];
    const named = mentions.map(normalizeName);
    const isMe = named.some((n) => n === me || n.startsWith(me + ' '));
    const maybeMe = !isMe && named.some((n) => n === firstName || n.startsWith(firstName + ' '));

    if (maybeMe) {
      result.confident = false;
      result.unrecognized.push('Има повикан с вашето малко име, но не съм сигурен, че сте вие.');
      return result;
    }
    if (!isMe) {
      result.notes.push('Не сте в списъка с повиканите (' + mentions.length + ' души). Нищо не се променя.');
      return result;
    }
    if (!times) {
      result.confident = false;
      result.unrecognized.push('Повикани сте, но не намирам час в съобщението.');
      return result;
    }
    for (const date of dates || [opts.msgDate]) {
      result.statements.push({
        date,
        kind: 'training',
        scope: 'coach_only',
        coach: opts.author,
        sessions: [{ coach: opts.author, start: times.start, end: times.end }],
        source: 'повикване от ' + opts.author,
      });
    }
    return result;
  }

  // opts: { author: 'Алекс' | 'Кристиян', msgDate: 'YYYY-MM-DD', myName }
  function parseMessage(text, opts) {
    const result = { confident: true, statements: [], unrecognized: [], notes: [] };
    const lines = normalizeText(text)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) {
      result.confident = false;
      return result;
    }
    if (lines.some((l) => l.startsWith('@'))) return parseCallUp(lines, opts, result);

    const blocks = [];
    let block = null;
    for (const line of lines) {
      const h = parseHeader(line, opts.msgDate);
      if (h) {
        block = { dates: h.dates, header: line, items: [] };
        blocks.push(block);
        if (h.rest) {
          const item = classify(h.rest, opts.author);
          if (item) block.items.push(item);
          else result.unrecognized.push(line);
        }
        continue;
      }
      const item = block ? classify(line, opts.author) : null;
      if (item) block.items.push(item);
      else result.unrecognized.push(line);
    }
    blocks.forEach((b) => blockToStatements(b, result));
    if (result.unrecognized.length || !blocks.length) result.confident = false;
    return result;
  }

  // Viber puts "[23.12.2026 10:15] Кристиян Киряков:" in front of copied messages.
  // Returns the text without those prefixes plus whatever they reveal.
  function stripViberHeaders(text) {
    let author = null;
    let date = null;
    const re = /^\s*\[(\d{1,2})\.(\d{1,2})\.(\d{4})[^\]]*\]\s*([^:\n]+):[ \t]*/gm;
    const clean = text.replace(re, (_, d, m, y, name) => {
      date = D.iso(Number(y), Number(m), Number(d));
      if (/кристиян|киряков/i.test(name)) author = 'Кристиян';
      else if (/алекс/i.test(name)) author = 'Алекс';
      return '';
    });
    if (!author && /кристиян\s+киряков/i.test(text)) author = 'Кристиян';
    return { text: clean.trim(), author, date };
  }

  VC.parser = { parseMessage, stripViberHeaders, coachFromInitials, parseTimes, normalizeName };
})(typeof window !== 'undefined' ? window : globalThis);
