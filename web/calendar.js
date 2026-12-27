// Calendar reads require a separate opt-in. Only the displayed week is held in memory.
const scope = 'https://www.googleapis.com/auth/calendar.events.owned.readonly';
const endpoint = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const time = new Intl.DateTimeFormat('ru-RU', {hour:'2-digit', minute:'2-digit'});

function midnight(iso, offset = 0) {
  const date = new Date(iso + 'T00:00:00');
  date.setDate(date.getDate() + offset);
  return date;
}

export function eventRows(events, iso) {
  const start = midnight(iso), end = midnight(iso, 1);
  const rows = [];
  for (const event of events) {
    if (event.status === 'cancelled') continue;
    const allDay = Boolean(event.start?.date);
    const from = allDay ? midnight(event.start.date) : new Date(event.start?.dateTime);
    const until = allDay ? midnight(event.end?.date) : new Date(event.end?.dateTime);
    if (!(from < end && until > start && until > from)) continue;
    const label = allDay ? 'Весь день' : (from < start ? '00:00' : time.format(from)) +
      ' – ' + (until >= end ? '24:00' : time.format(until));
    rows.push({label, title:event.summary || 'Занято', link:event.htmlLink, allDay, from});
  }
  return rows.sort((a,b) => b.allDay - a.allDay || a.from - b.from);
}

export function initCalendar(clientId, render) {
  const connect = document.getElementById('calendar-connect');
  const off = document.getElementById('calendar-off');
  const state = document.getElementById('calendar-status');
  let lastRead;
  function stamp() {
    if (!lastRead) return '';
    const date = lastRead.toDateString() === new Date().toDateString() ? '' :
      lastRead.toLocaleDateString('ru-RU', {day:'numeric',month:'short'}) + ', ';
    return 'Основной календарь · ' + date + time.format(lastRead);
  }
  let token, until, expiry, attempt, pending, retry, week = '', enabled = false;

  function controls(available) {
    enabled = available;
    connect.disabled = !enabled || Boolean(attempt || pending);
    connect.textContent = attempt ? 'Ожидаем Google…' : pending ? 'Читаю события…' :
      token ? 'Обновить календарь' : 'Подключить Google Календарь';
    off.hidden = !token && !attempt;
  }

  function pause(message) {
    clearTimeout(retry);
    pending?.abort();
    pending = null;
    state.textContent = message;
    render([]);
    controls(enabled);
  }

  function reset(message = 'Календарь не подключён · только чтение') {
    clearTimeout(expiry);
    lastRead = token = until = attempt = null;
    pause(message);
  }

  function offline() {
    if (token) pause('Нет сети. Обновлю календарь, когда появится связь.');
  }

  async function refresh(canRetry = true) {
    if (!token || !week) return;
    if (Date.now() >= until) return reset('Подключи календарь снова.');
    if (!navigator.onLine) return offline();
    clearTimeout(retry);
    pending?.abort();
    const controller = pending = new AbortController();
    controls(enabled);
    state.textContent = lastRead ? stamp() + ' · Обновляю…' : 'Загружаю события недели…';
    const query = new URLSearchParams({
      timeMin:midnight(week).toISOString(), timeMax:midnight(week, 7).toISOString(),
      singleEvents:'true', orderBy:'startTime', maxResults:'250',
      fields:'nextPageToken,items(summary,start,end,status,htmlLink)'
    });
    try {
      const events = [];
      do {
        const response = await fetch(endpoint + '?' + query, {
          headers:{Authorization:'Bearer ' + token}, cache:'no-store', redirect:'error',
          signal:AbortSignal.any([controller.signal, AbortSignal.timeout(18000)])
        });
        if (controller !== pending) return;
        if (response.status === 403 || response.status === 429) {
          const error = (await response.json().catch(() => null))?.error;
          if (controller !== pending) return;
          if (response.status === 429 || error?.errors?.some(item =>
              ['rateLimitExceeded','userRateLimitExceeded','quotaExceeded'].includes(item?.reason))) {
            pause('Google временно ограничил запросы к календарю. ' +
              (canRetry ? 'Повторю через несколько секунд.' : 'Обнови календарь позже.'));
            if (canRetry) retry = setTimeout(() => refresh(false), 5000);
            return;
          }
        }
        if (response.status === 401 || response.status === 403) {
          reset(response.status === 403 ? 'Google не разрешил чтение календаря. Проверь доступ и Calendar API.' :
            'Сеанс календаря завершён. Подключи его снова.');
          return;
        }
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (controller !== pending) return;
        events.push(...(data.items ?? []));
        if (!data.nextPageToken) break;
        query.set('pageToken', data.nextPageToken);
      } while (true);
      if (!token || Date.now() >= until) { reset('Подключи календарь снова.'); return; }
      lastRead = new Date();
      render(events, true);
      state.textContent = stamp();
    } catch {
      if (controller !== pending) return;
      render([]);
      state.textContent = (lastRead ? stamp() + '. ' : '') + 'Не удалось прочитать события. Повтори обновление.';
    } finally {
      if (controller === pending) {
        pending = null;
        controls(enabled);
      }
    }
  }

  function resume(grant) {
    if (!grant?.token || !Number.isFinite(grant.until) || grant.until <= Date.now()) return;
    token = grant.token;
    until = grant.until;
    expiry = setTimeout(() => reset('Подключи календарь снова.'), until - Date.now());
    refresh();
  }

  connect.onclick = () => {
    if (!enabled || attempt || pending) return;
    if (token) return refresh();
    const request = attempt = {};
    controls(enabled);
    const failed = () => {
      if (request === attempt) reset('Календарь не подключён. Дела доступны как обычно.');
    };
    try {
      const oauth = google.accounts.oauth2;
      const auth = oauth.initTokenClient({
        client_id: clientId, scope, include_granted_scopes:false, error_callback:failed,
        callback: response => {
          if (request !== attempt) return;
          const seconds = Number(response.expires_in);
          if (response.error || !response.access_token || !oauth.hasGrantedAllScopes(response, scope) ||
              !Number.isFinite(seconds) || seconds <= 30) return failed();
          attempt = null;
          resume({token:response.access_token, until:Date.now() + (seconds - 30) * 1000});
        }
      });
      auth.requestAccessToken({prompt:'select_account'});
    } catch { failed(); }
  };
  off.onclick = () => reset();
  return {
    scope, controls, reset, offline, refresh, resume,
    forReload: () => token && until > Date.now() ? {token, until} : null,
    setWeek(iso) {
      if (week === iso) return;
      lastRead = null;
      week = iso;
      if (token) refresh();
    }
  };
}
