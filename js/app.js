(function () {
  'use strict';
  const VC = window.VC;
  const D = VC.dates;

  const DEFAULT_SETTINGS = {
    anthropicKey: '',
    model: 'claude-haiku-5-5',
    googleClientId: '',
    myName: 'Борислав Тодоров',
    address: 'ж.к. Лозенец, бул. „Драган Цанков“, 1164 София',
  };
  const MAX_HISTORY = 500;

  // ---------- small helpers ----------
  const $ = (sel) => document.querySelector(sel);

  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem('vc.' + key);
        return v ? JSON.parse(v) : fallback;
      } catch (e) {
        return fallback;
      }
    },
    set(key, value) {
      localStorage.setItem('vc.' + key, JSON.stringify(value));
    },
    del(key) {
      localStorage.removeItem('vc.' + key);
    },
  };

  function settings() {
    return Object.assign({}, DEFAULT_SETTINGS, store.get('settings', {}));
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  let toastTimer = null;
  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
  }

  function card(cls, title, bodyHtml) {
    return '<div class="card ' + cls + '">' + (title ? '<h3>' + esc(title) + '</h3>' : '') + (bodyHtml || '') + '</div>';
  }

  // ---------- navigation ----------
  function showView(name) {
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
    if (name === 'history') renderHistory();
    if (name === 'settings') renderSettings();
    if (name === 'chat') Chat.scroll();
  }

  function renderGoogleBadge() {
    const b = $('#googleBadge');
    const on = VC.google.isConnected();
    b.textContent = on ? 'Google ✓' : 'Свържи Google';
    b.classList.toggle('on', on);
  }

  function connectGoogle(pending) {
    const s = settings();
    if (!s.googleClientId) {
      toast('Първо въведете Google Client ID в Настройки.');
      showView('settings');
      return;
    }
    if (pending) store.set('pending', pending);
    VC.google.startLogin(s.googleClientId);
  }

  // ---------- history ----------
  function addHistory(source, result) {
    const list = store.get('history', []);
    list.unshift({
      id: Date.now().toString(36),
      savedAt: new Date().toISOString(),
      author: source.author,
      msgDate: source.msgDate,
      text: source.text,
      status: result.status,
      summary: result.summary,
      lines: result.lines || [],
    });
    store.set('history', list.slice(0, MAX_HISTORY));
  }

  const STATUS = { applied: 'Добавено', no_changes: 'Без промени', cancelled: 'Отказано', error: 'Грешка' };

  function renderHistory() {
    const list = store.get('history', []);
    const el = $('#historyList');
    if (!list.length) {
      el.innerHTML = card('', 'Още няма записи', '<p class="muted">Тук ще се пазят всички съобщения от треньорите и какво е направено по тях.</p>');
      return;
    }
    el.innerHTML = list
      .map((h) => {
        const when = new Date(h.savedAt);
        const whenText = D.short(D.iso(when.getFullYear(), when.getMonth() + 1, when.getDate())) + ' ' + D.pad(when.getHours()) + ':' + D.pad(when.getMinutes());
        return (
          '<details class="card entry"><summary>' +
          '<div class="meta"><span>' + esc(h.author || '') + (h.msgDate ? ' · ' + esc(D.full(h.msgDate)) : '') + '</span>' +
          '<span class="status ' + esc(h.status) + '">' + esc(STATUS[h.status] || h.status) + '</span></div>' +
          '<div class="summary">' + esc(h.summary || '') + '</div>' +
          '<div class="meta"><span>' + esc(whenText) + '</span></div>' +
          '</summary>' +
          (h.lines.length ? '<ul>' + h.lines.map((l) => '<li>' + esc(l) + '</li>').join('') + '</ul>' : '') +
          '<pre>' + esc(h.text || '') + '</pre>' +
          '</details>'
        );
      })
      .join('');
  }

  // ---------- plan preview and execution ----------
  const SIGN = { create: '+', delete: '−', keep: '=' };

  function planHtml(plan) {
    return plan.days
      .map((day) => {
        const ops = day.ops
          .map((op) => '<div class="op ' + op.action + '"><span class="sign">' + SIGN[op.action] + '</span><span>' + esc(VC.planner.describe(op).slice(9)) + '</span></div>')
          .join('');
        const notes = day.notes.map((n) => '<div class="note">' + esc(n) + '</div>').join('');
        return '<div class="day"><div class="day-name">' + esc(D.short(day.date)) + '</div>' + ops + notes + '</div>';
      })
      .join('');
  }

  function changeLines(plan) {
    const lines = [];
    plan.days.forEach((d) =>
      d.ops.forEach((op) => {
        if (op.action === 'create') lines.push('Добавено: ' + VC.planner.describe(op));
        if (op.action === 'delete') lines.push('Изтрито: ' + VC.planner.describe(op));
      })
    );
    return lines;
  }

  async function execute(plan, source) {
    const s = settings();
    const errors = [];
    for (const day of plan.days) {
      for (const op of day.ops) {
        try {
          if (op.action === 'delete') await VC.google.deleteEvent(op.existing.id);
          if (op.action === 'create') await VC.google.insertEvent(VC.planner.toGoogle(op, { address: s.address, source }));
        } catch (err) {
          if (err instanceof VC.google.NeedsAuthError) throw err;
          errors.push(VC.planner.describe(op) + ': ' + err.message);
        }
      }
    }
    return errors;
  }

  // Shows the preview for statements in container. opts.onDone(textForClaude) is called once
  // the player confirms or cancels, or when nothing needs to change.
  async function showPlan(container, statements, source, opts) {
    opts = opts || {};
    const done = (text) => opts.onDone && opts.onDone(text);
    const pending = { statements, source, toolUseId: opts.toolUseId || null };

    if (!VC.google.isConnected()) {
      container.innerHTML = card('warn', 'Нужна е връзка с Google Calendar', '<p>Свържете се, за да видя какво вече има в календара.</p><button class="primary" type="button">Свържи Google</button>');
      container.querySelector('button').onclick = () => connectGoogle(pending);
      return;
    }

    container.innerHTML = card('', '', '<span class="spinner"></span>Проверявам календара…');
    let plan;
    try {
      const dates = statements.map((x) => x.date).sort();
      const existing = await VC.google.listAppEvents(dates[0], dates[dates.length - 1]);
      plan = VC.planner.computePlan(statements, existing);
    } catch (err) {
      renderGoogleBadge();
      if (err instanceof VC.google.NeedsAuthError) {
        container.innerHTML = card('warn', 'Връзката с Google изтече', '<button class="primary" type="button">Свържи отново</button>');
        container.querySelector('button').onclick = () => connectGoogle(pending);
      } else {
        container.innerHTML = card('error', 'Не успях да прочета календара', '<p>' + esc(err.message) + '</p>');
      }
      return;
    }

    const extra = (opts.notes || []).map((n) => '<p class="muted">' + esc(n) + '</p>').join('');
    if (!plan.creates && !plan.deletes) {
      container.innerHTML = card('', 'Календарът вече е актуален', extra + planHtml(plan));
      addHistory(source, { status: 'no_changes', summary: opts.summary || 'Календарът вече съвпада с графика.' });
      done('Няма нужда от промени: календарът вече съвпада.');
      return;
    }

    const counts = [plan.creates ? plan.creates + ' за добавяне' : '', plan.deletes ? plan.deletes + ' за изтриване' : ''].filter(Boolean).join(', ');
    container.innerHTML = card(
      '',
      'Промени в календара (' + counts + ')',
      (opts.summary ? '<p>' + esc(opts.summary) + '</p>' : '') + extra + planHtml(plan) +
        '<div class="actions"><button class="ghost" data-act="cancel" type="button">Откажи</button><button class="primary" data-act="ok" type="button">Потвърди</button></div>'
    );

    const buttons = container.querySelectorAll('.actions button');
    container.querySelector('[data-act="cancel"]').onclick = () => {
      container.innerHTML = card('', 'Отказано', '<p class="muted">Календарът не е променен.</p>');
      addHistory(source, { status: 'cancelled', summary: opts.summary || 'Промените бяха отказани.', lines: changeLines(plan) });
      done('Играчът отказа промените.');
    };
    container.querySelector('[data-act="ok"]').onclick = async () => {
      buttons.forEach((b) => (b.disabled = true));
      container.querySelector('[data-act="ok"]').innerHTML = '<span class="spinner"></span>Записвам…';
      let errors;
      try {
        errors = await execute(plan, source);
      } catch (err) {
        renderGoogleBadge();
        container.innerHTML = card('warn', 'Връзката с Google изтече', '<p>Нищо не е изгубено. Свържете се отново и потвърдете пак.</p><button class="primary" type="button">Свържи отново</button>');
        container.querySelector('button').onclick = () => connectGoogle(pending);
        return;
      }
      const lines = changeLines(plan);
      if (errors.length) {
        container.innerHTML = card('error', 'Част от промените не минаха', '<ul>' + errors.map((e) => '<li>' + esc(e) + '</li>').join('') + '</ul><p class="muted">Разчетете съобщението отново, за да довършите.</p>');
        addHistory(source, { status: 'error', summary: errors.length + ' грешки при запис.', lines: lines.concat(errors) });
        done('Записът мина частично. Грешки: ' + errors.join('; '));
      } else {
        container.innerHTML = card('', '✅ Готово', '<ul>' + lines.map((l) => '<li>' + esc(l) + '</li>').join('') + '</ul>');
        addHistory(source, { status: 'applied', summary: opts.summary || counts, lines });
        toast('Календарът е обновен');
        done('Играчът потвърди. Направено: ' + lines.join('; '));
      }
    };
  }

  // ---------- new schedule view ----------
  let author = null;

  function setAuthor(name) {
    author = name;
    document.querySelectorAll('#author button').forEach((b) => b.classList.toggle('active', b.dataset.author === name));
  }

  function onMessageInput() {
    const info = VC.parser.stripViberHeaders($('#msg').value);
    if (info.author) setAuthor(info.author);
    if (info.date) $('#msgDate').value = info.date;
  }

  async function onParse() {
    const raw = $('#msg').value.trim();
    const out = $('#newResult');
    if (!raw) return toast('Поставете съобщението от треньора.');
    if (!author) return toast('Изберете от кой треньор е съобщението.');
    const info = VC.parser.stripViberHeaders(raw);
    const source = { author, msgDate: $('#msgDate').value || D.today(), text: info.text };
    const s = settings();
    const parsed = VC.parser.parseMessage(source.text, { author, msgDate: source.msgDate, myName: s.myName });

    if (!parsed.confident) {
      if (s.anthropicKey) {
        out.innerHTML = '';
        showView('chat');
        Chat.startWithMessage(source, parsed);
      } else {
        out.innerHTML = card(
          'warn',
          'Не разбрах цялото съобщение',
          '<p>Тези редове не са в познатия формат:</p><ul>' + parsed.unrecognized.map((l) => '<li>' + esc(l) + '</li>').join('') + '</ul>' +
            '<p class="muted">Добавете Claude API ключ в Настройки и чат ботът ще ги разчита и ще ви пита, ако нещо не е ясно.</p>'
        );
      }
      return;
    }

    if (!parsed.statements.length) {
      const summary = parsed.notes.join(' ') || 'Съобщението не променя вашите тренировки.';
      out.innerHTML = card('', 'Няма промени за вас', '<p>' + esc(summary) + '</p>');
      addHistory(source, { status: 'no_changes', summary });
      return;
    }
    await showPlan(out, parsed.statements, source, { notes: parsed.notes });
  }

  // ---------- chat ----------
  const Chat = {
    state: store.get('chat', null) || { messages: [], ui: [], source: null, pendingTool: null },
    busy: false,

    save() {
      store.set('chat', this.state);
    },

    reset() {
      this.state = { messages: [], ui: [], source: null, pendingTool: null };
      this.save();
      this.render();
    },

    scroll() {
      requestAnimationFrame(() => {
        const main = document.querySelector('main');
        main.scrollTop = main.scrollHeight;
      });
    },

    bubble(role, text, label) {
      const div = document.createElement('div');
      div.className = 'bubble ' + role;
      div.innerHTML = (label ? '<span class="label">' + esc(label) + '</span>' : '') + esc(text);
      $('#chatLog').appendChild(div);
      return div;
    },

    render() {
      const log = $('#chatLog');
      log.innerHTML = '';
      if (!this.state.ui.length) {
        this.bubble('info', settings().anthropicKey ? 'Здравейте! Попитайте ме нещо за тренировките, например „Кога тренирам тази седмица?“' : 'За да работи чатът, добавете Claude API ключ в Настройки.');
      }
      for (const item of this.state.ui) {
        if (item.type === 'plan') {
          const holder = document.createElement('div');
          holder.dataset.toolId = item.toolId;
          log.appendChild(holder);
          if (this.state.pendingTool && this.state.pendingTool.id === item.toolId) {
            holder.innerHTML = card('', 'Предложени промени', '<button class="primary" type="button">Покажи промените</button>');
            holder.querySelector('button').onclick = () => this.showPending(holder);
          } else {
            holder.innerHTML = card('', 'Предложени промени', '<p class="muted">' + esc(item.text || 'Приключено.') + '</p>');
          }
        } else {
          this.bubble(item.type, item.text, item.label);
        }
      }
      this.scroll();
    },

    push(item) {
      this.state.ui.push(item);
      this.save();
    },

    async contextBlock() {
      const today = D.today();
      const lines = ['[Контекст]', 'Днес: ' + today + ' (' + D.weekday(today) + ')'];
      if (VC.google.isConnected()) {
        try {
          const from = D.addDays(today, -7);
          const to = D.addDays(today, 60);
          const events = await VC.google.listAppEvents(from, to);
          events.sort((a, b) => (a.date + (a.start || '') < b.date + (b.start || '') ? -1 : 1));
          lines.push('Тренировки в календара от ' + from + ' до ' + to + ':');
          if (!events.length) lines.push('(няма)');
          events.forEach((e) => lines.push('- ' + e.date + ' (' + D.weekday(e.date) + '): ' + (e.allDay ? 'цял ден, часът предстои' : e.start + '-' + e.end + (e.coach ? ', ' + e.coach : ''))));
        } catch (err) {
          lines.push('Календарът не можа да бъде прочетен: ' + err.message);
        }
      } else {
        lines.push('Google Calendar не е свързан, затова не знам какво има в календара.');
      }
      return lines.join('\n');
    },

    async startWithMessage(source, parsed) {
      this.reset();
      this.state.source = source;
      const ctx = await this.contextBlock();
      const text =
        'Ново съобщение от треньор.\nАвтор: ' + (source.author === 'Кристиян' ? 'Кристиян Киряков' : source.author) +
        '\nИзпратено на: ' + source.msgDate + ' (' + D.weekday(source.msgDate) + ')\nТекст:\n"""\n' + source.text + '\n"""\n\n' + ctx;
      this.state.messages.push({ role: 'user', content: text });
      this.push({ type: 'user', text: source.text, label: 'Съобщение от ' + source.author + ' · ' + D.full(source.msgDate) });
      this.render();
      await this.call();
    },

    async sendText(text) {
      if (this.busy) return;
      if (!settings().anthropicKey) {
        toast('Добавете Claude API ключ в Настройки.');
        return;
      }
      let content = text;
      if (!this.state.messages.length) content = text + '\n\n' + (await this.contextBlock());
      if (this.state.pendingTool) {
        const id = this.state.pendingTool.id;
        this.state.pendingTool = null;
        this.state.ui.forEach((u) => {
          if (u.type === 'plan' && u.toolId === id) u.text = 'Не е потвърдено.';
        });
        content = [
          { type: 'tool_result', tool_use_id: id, content: 'Играчът не потвърди промените и написа ново съобщение.' },
          { type: 'text', text: content },
        ];
      }
      this.state.messages.push({ role: 'user', content });
      this.push({ type: 'user', text });
      this.render();
      await this.call();
    },

    // Called by the plan card once the player confirms or cancels.
    resolveTool(id, text) {
      if (!this.state.pendingTool || this.state.pendingTool.id !== id) return;
      this.state.pendingTool = null;
      this.state.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] });
      this.state.ui.forEach((u) => {
        if (u.type === 'plan' && u.toolId === id) u.text = text;
      });
      this.save();
    },

    showPending(holder) {
      const p = this.state.pendingTool;
      if (!p) return;
      const source = this.state.source || { author: 'Чат', msgDate: D.today(), text: '(промяна, поискана в чата)' };
      showPlan(holder, p.statements, source, {
        summary: p.summary,
        toolUseId: p.id,
        onDone: (text) => this.resolveTool(p.id, text),
      });
    },

    async call(retries) {
      retries = retries || 0;
      this.busy = true;
      const typing = this.bubble('assistant typing', '');
      this.scroll();
      let resp;
      try {
        resp = await VC.claude.send(this.state.messages, settings());
      } catch (err) {
        typing.remove();
        this.busy = false;
        this.push({ type: 'info', text: '⚠️ ' + err.message });
        this.render();
        return;
      }
      typing.remove();
      this.busy = false;
      this.state.messages.push({ role: 'assistant', content: resp.content });

      if (resp.stop_reason === 'refusal') {
        this.push({ type: 'info', text: 'Claude не може да отговори на това. Опитайте с други думи.' });
        this.render();
        return;
      }
      for (const block of resp.content) {
        if (block.type === 'text' && block.text.trim()) this.push({ type: 'assistant', text: block.text.trim() });
      }
      if (resp.stop_reason === 'max_tokens') this.push({ type: 'info', text: 'Отговорът беше прекъснат.' });

      const tool = resp.content.find((b) => b.type === 'tool_use' && b.name === VC.claude.TOOL_NAME);
      if (!tool) {
        this.save();
        this.render();
        return;
      }
      const problem = VC.claude.validate(tool.input);
      if (problem) {
        this.state.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: tool.id, is_error: true, content: 'Невалидни данни: ' + problem }] });
        this.save();
        if (retries < 2) return this.call(retries + 1);
        this.push({ type: 'info', text: 'Не успях да подготвя промените. Опитайте да обясните отново.' });
        this.render();
        return;
      }
      const statements = VC.claude.toStatements(tool.input);
      if (!statements.length) {
        this.state.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: tool.id, content: 'Няма дни за промяна.' }] });
        this.save();
        this.render();
        return;
      }
      this.state.pendingTool = { id: tool.id, statements, summary: tool.input.summary };
      this.push({ type: 'plan', toolId: tool.id });
      this.render();
      this.showPending($('#chatLog').querySelector('[data-tool-id="' + tool.id + '"]'));
    },
  };

  // ---------- settings ----------
  function renderSettings() {
    const s = settings();
    $('#setClientId').value = s.googleClientId;
    $('#setApiKey').value = s.anthropicKey;
    $('#setModel').innerHTML = Object.entries(VC.claude.MODELS)
      .map(([id, label]) => '<option value="' + esc(id) + '"' + (id === s.model ? ' selected' : '') + '>' + esc(label) + '</option>')
      .join('');
    $('#setName').value = s.myName;
    $('#setAddress').value = s.address;
    $('#redirectUri').textContent = VC.google.redirectUri();
    $('#googleStatus').textContent = VC.google.isConnected() ? 'Свързан е. Връзката се подновява при нужда.' : 'Не е свързан.';
  }

  function saveSettings() {
    store.set('settings', {
      googleClientId: $('#setClientId').value.trim(),
      anthropicKey: $('#setApiKey').value.trim(),
      model: $('#setModel').value || DEFAULT_SETTINGS.model,
      myName: $('#setName').value.trim() || DEFAULT_SETTINGS.myName,
      address: $('#setAddress').value.trim() || DEFAULT_SETTINGS.address,
    });
    toast('Запазено');
  }

  function exportHistory() {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), history: store.get('history', []) }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'trenirovki-istoriya-' + D.today() + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  async function importHistory(file) {
    try {
      const data = JSON.parse(await file.text());
      const incoming = Array.isArray(data) ? data : data.history;
      if (!Array.isArray(incoming)) throw new Error('bad file');
      const current = store.get('history', []);
      const ids = new Set(current.map((h) => h.id));
      const merged = current.concat(incoming.filter((h) => h && h.id && !ids.has(h.id)));
      merged.sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
      store.set('history', merged.slice(0, MAX_HISTORY));
      toast('Историята е възстановена');
      renderHistory();
    } catch (e) {
      toast('Файлът не е история от това приложение.');
    }
  }

  // ---------- start ----------
  function init() {
    document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showView(b.dataset.view)));
    $('#googleBadge').onclick = () => (VC.google.isConnected() ? showView('settings') : connectGoogle(null));

    $('#msgDate').value = D.today();
    document.querySelectorAll('#author button').forEach((b) => (b.onclick = () => setAuthor(b.dataset.author)));
    $('#msg').addEventListener('input', onMessageInput);
    $('#btnParse').onclick = onParse;
    $('#btnClear').onclick = () => {
      $('#msg').value = '';
      $('#newResult').innerHTML = '';
      $('#msgDate').value = D.today();
      setAuthor(null);
    };
    $('#btnPaste').onclick = async () => {
      try {
        $('#msg').value = await navigator.clipboard.readText();
        onMessageInput();
      } catch (e) {
        toast('Задръжте в полето и изберете „Paste“.');
      }
    };

    $('#chatForm').onsubmit = (e) => {
      e.preventDefault();
      const input = $('#chatInput');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      input.style.height = '';
      Chat.sendText(text);
    };
    $('#chatInput').addEventListener('input', (e) => {
      e.target.style.height = 'auto';
      e.target.style.height = Math.min(e.target.scrollHeight, 140) + 'px';
    });
    $('#btnNewChat').onclick = () => Chat.reset();

    $('#btnSave').onclick = saveSettings;
    $('#btnGoogle').onclick = () => {
      saveSettings();
      connectGoogle(null);
    };
    $('#btnGoogleOff').onclick = () => {
      VC.google.disconnect();
      renderGoogleBadge();
      renderSettings();
      toast('Google е изключен');
    };
    $('#btnExport').onclick = exportHistory;
    $('#fileImport').onchange = (e) => e.target.files[0] && importHistory(e.target.files[0]);

    // Back from Google sign-in?
    const auth = VC.google.handleRedirect();
    renderGoogleBadge();
    Chat.render();
    if (auth && auth.error) toast('Google вход не успя: ' + auth.error);
    if (auth && auth.ok) toast('Google Calendar е свързан');

    const pending = store.get('pending', null);
    if (pending && VC.google.isConnected()) {
      store.del('pending');
      showView('new');
      showPlan($('#newResult'), pending.statements, pending.source, {
        onDone: pending.toolUseId ? (text) => Chat.resolveTool(pending.toolUseId, text) : null,
      });
    }

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  init();
})();
