// Google sign-in (OAuth redirect, works in an iPhone home-screen app) and the
// few Calendar API calls the app needs. Only events marked volleyApp=1 are ever read or changed.
(function (root) {
  'use strict';
  const VC = (root.VC = root.VC || {});

  const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
  const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  const TOKEN_KEY = 'vc.googleToken';
  const STATE_KEY = 'vc.oauthState';

  class NeedsAuthError extends Error {
    constructor() {
      super('Връзката с Google изтече. Свържете се отново.');
      this.name = 'NeedsAuthError';
    }
  }

  function redirectUri() {
    return location.origin + location.pathname.replace(/index\.html$/, '');
  }

  function token() {
    try {
      const t = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
      return t && t.expiresAt > Date.now() + 60000 ? t.accessToken : null;
    } catch (e) {
      return null;
    }
  }

  function isConnected() {
    return !!token();
  }

  function disconnect() {
    localStorage.removeItem(TOKEN_KEY);
  }

  function startLogin(clientId) {
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem(STATE_KEY, state);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri(),
      response_type: 'token',
      scope: SCOPE,
      include_granted_scopes: 'true',
      state,
    });
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString();
  }

  // Call once on start. Returns null, { ok: true } or { error }.
  function handleRedirect() {
    if (!location.hash || location.hash.length < 2) return null;
    const p = new URLSearchParams(location.hash.slice(1));
    if (!p.has('access_token') && !p.has('error')) return null;
    history.replaceState(null, '', redirectUri());
    const expected = localStorage.getItem(STATE_KEY);
    localStorage.removeItem(STATE_KEY);
    if (p.has('error')) return { error: p.get('error') };
    if (!expected || p.get('state') !== expected) return { error: 'state_mismatch' };
    localStorage.setItem(
      TOKEN_KEY,
      JSON.stringify({ accessToken: p.get('access_token'), expiresAt: Date.now() + Number(p.get('expires_in') || 3600) * 1000 })
    );
    return { ok: true };
  }

  async function call(method, url, body) {
    const t = token();
    if (!t) throw new NeedsAuthError();
    const res = await fetch(url, {
      method,
      headers: Object.assign({ Authorization: 'Bearer ' + t }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      disconnect();
      throw new NeedsAuthError();
    }
    if (method === 'DELETE' && (res.status === 204 || res.status === 404 || res.status === 410)) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('Google Calendar: ' + ((data.error && data.error.message) || res.status));
    return data;
  }

  // App events whose date is between from and to (inclusive), normalized by the planner.
  async function listAppEvents(from, to) {
    const D = VC.dates;
    const params = new URLSearchParams({
      privateExtendedProperty: 'volleyApp=1',
      singleEvents: 'true',
      maxResults: '250',
      timeZone: VC.planner.TIME_ZONE,
      timeMin: D.addDays(from, -1) + 'T00:00:00Z',
      timeMax: D.addDays(to, 2) + 'T00:00:00Z',
    });
    const out = [];
    let pageToken = null;
    do {
      if (pageToken) params.set('pageToken', pageToken);
      const data = await call('GET', API + '?' + params.toString());
      (data.items || []).forEach((ev) => {
        if (ev.status === 'cancelled') return;
        const e = VC.planner.fromGoogle(ev);
        if (e.date >= from && e.date <= to) out.push(e);
      });
      pageToken = data.nextPageToken;
    } while (pageToken);
    return out;
  }

  function insertEvent(ev) {
    return call('POST', API, ev);
  }

  function deleteEvent(id) {
    return call('DELETE', API + '/' + encodeURIComponent(id));
  }

  VC.google = { NeedsAuthError, redirectUri, isConnected, disconnect, startLogin, handleRedirect, listAppEvents, insertEvent, deleteEvent };
})(typeof window !== 'undefined' ? window : globalThis);
