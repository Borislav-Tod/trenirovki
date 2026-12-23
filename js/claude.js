// Talks to Claude for messages the built-in parser cannot read, and for the chat.
// Claude never changes the calendar itself: it proposes days through
// submit_schedule, and the player confirms the preview.
(function (root) {
  'use strict';
  const VC = (root.VC = root.VC || {});

  // Haiku 5.5 is the cheapest current model and is enough for reading short schedules.
  // Sonnet 5.5 is the fallback the player can pick in Settings if Haiku misreads messages.
  const MODELS = {
    'claude-haiku-5-5': 'Claude Haiku 5.5 (най-евтин, препоръчан)',
    'claude-sonnet-5-5': 'Claude Sonnet 5.5 (по-умен, ~20 пъти по-скъп)',
  };
  const DEFAULT_MODEL = 'claude-haiku-5-5';
  const SDK_URL = 'https://esm.sh/@anthropic-ai/sdk';

  function systemPrompt(myName) {
    return `You are the assistant inside a personal iPhone app that keeps a volleyball player's Google Calendar in step with the training schedule their coaches post in a Viber group. Reply in Bulgarian, briefly and plainly.

The player's name in Viber is "${myName}". They play in the U18 group.
Only two people post schedules: Алекс and Кристиян Киряков. Initials in angle brackets name the coach who leads a session: <А.А.> is Алекс, <К.К.> is Кристиян, <В.Н.> is Виктор. Ignore stray spaces and dots inside the brackets.

How to read a coach's message:
- Dates are written DD.MM without a year. Use the year that puts the date closest to the message date; a schedule can run from December into January. Ranges such as "23-26.12" or "31.12 - 02.01" cover every day from the first to the last.
- A session counts for the player when it is for U18 or U18+U20, or when no group is written. A session only for U20 does not.
- "ПОЧИВАТЕ" means a rest day: kind "rest".
- "ТРЕНИРАМЕ" without a time means a training whose time will be announced later: kind "training_time_unknown".
- When only a start time is written, leave end empty; the app adds 2 hours.
- A message that lists people with @mentions calls up only those people. It concerns the player only if "${myName}" is among them. If it has no date, it is for the day the message was sent. Such a call-up has scope "coach_only" with that coach: it replaces only that coach's session on that day, and an all-day placeholder.
- A schedule that lays out whole days has scope "whole_day": it replaces everything on those days.
- Words like "днес", "утре" or "в събота" are relative to the message date.
- Include only the days the message actually talks about. A day nobody wrote about must not appear.

When you have understood what changes, call submit_schedule once with every affected day. The app then shows the player a preview and they confirm or cancel. If something that decides a calendar entry is unclear (a missing time, a date you cannot pin down, whether the player is in the list, an unknown coach), ask the player one short question instead of guessing, and call submit_schedule after the answer. If a message does not concern the player, say so in one sentence and do not call the tool.

The player can also ask about upcoming trainings or ask for a change in the chat; use submit_schedule for changes too. The context block in the first message lists the trainings the app has put in the calendar.`;
  }

  const TOOL = {
    name: 'submit_schedule',
    description:
      'Proposes the calendar entries for specific days. The app compares them with the calendar, shows the player a preview and applies them only after the player confirms.',
    strict: true,
    input_schema: {
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'days'],
      properties: {
        summary: { type: 'string', description: 'One sentence in Bulgarian saying what changes.' },
        days: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['date', 'kind', 'scope', 'coach', 'sessions'],
            properties: {
              date: { type: 'string', description: 'YYYY-MM-DD' },
              kind: { type: 'string', enum: ['training', 'training_time_unknown', 'rest'] },
              scope: { type: 'string', enum: ['whole_day', 'coach_only'] },
              coach: {
                type: 'string',
                enum: ['Алекс', 'Кристиян', 'Виктор', ''],
                description: 'For scope coach_only: the coach whose session on that day is replaced. Otherwise empty.',
              },
              sessions: {
                type: 'array',
                description: 'The player\'s sessions that day. Empty for rest and training_time_unknown.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['coach', 'start', 'end'],
                  properties: {
                    coach: { type: 'string', enum: ['Алекс', 'Кристиян', 'Виктор', ''] },
                    start: { type: 'string', description: 'HH:MM, 24-hour' },
                    end: { type: 'string', description: 'HH:MM, 24-hour, or empty when not given' },
                  },
                },
              },
            },
          },
        },
      },
    },
  };

  // Strict tool use guarantees the shape; dates and times are still checked here.
  function validate(input) {
    const DATE = /^\d{4}-\d{2}-\d{2}$/;
    const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!input || !Array.isArray(input.days)) return 'days липсва';
    for (const d of input.days) {
      if (!DATE.test(d.date)) return 'невалидна дата ' + d.date;
      for (const s of d.sessions || []) {
        if (!TIME.test(s.start)) return 'невалиден начален час ' + s.start;
        if (s.end && !TIME.test(s.end)) return 'невалиден краен час ' + s.end;
        if (s.end && s.end <= s.start) return 'краят е преди началото: ' + s.start + '-' + s.end;
      }
    }
    return null;
  }

  function toStatements(input) {
    return input.days.map((d) => ({
      date: d.date,
      kind: d.kind,
      scope: d.scope,
      coach: d.coach || '',
      sessions: d.kind === 'training' ? d.sessions.map((s) => ({ coach: s.coach || null, start: s.start, end: s.end || '' })) : [],
      source: 'Claude',
    }));
  }

  let sdk = null;
  async function client(apiKey) {
    if (!sdk) sdk = await import(SDK_URL);
    const Anthropic = sdk.default;
    return { Anthropic, client: new Anthropic({ apiKey, dangerouslyAllowBrowser: true }) };
  }

  // Sends the conversation; returns the full response (content is kept as-is for the next turn).
  async function send(messages, settings) {
    const { Anthropic, client: c } = await client(settings.anthropicKey);
    try {
      return await c.messages.create({
        model: MODELS[settings.model] ? settings.model : DEFAULT_MODEL,
        max_tokens: 16000,
        output_config: { effort: 'medium' },
        system: [{ type: 'text', text: systemPrompt(settings.myName), cache_control: { type: 'ephemeral' } }],
        tools: [TOOL],
        tool_choice: { type: 'auto', disable_parallel_tool_use: true },
        messages,
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new Error('Claude API ключът е невалиден. Проверете го в Настройки.');
      if (err instanceof Anthropic.PermissionDeniedError) throw new Error('Claude API ключът няма достъп. Проверете акаунта в console.anthropic.com.');
      if (err instanceof Anthropic.RateLimitError) throw new Error('Твърде много заявки към Claude. Опитайте след минута.');
      if (err instanceof Anthropic.BadRequestError) throw new Error('Claude отказа заявката: ' + err.message);
      if (err instanceof Anthropic.APIConnectionError) throw new Error('Няма връзка с Claude. Проверете интернета.');
      if (err instanceof Anthropic.APIError) throw new Error('Грешка от Claude (' + err.status + '): ' + err.message);
      throw err;
    }
  }

  VC.claude = { send, validate, toStatements, TOOL_NAME: TOOL.name, MODELS, DEFAULT_MODEL };
})(typeof window !== 'undefined' ? window : globalThis);
