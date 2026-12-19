import {NOW, TASKS} from './core.js?v=0.14.0';
import {preferredFile} from './device.js?v=0.15.0';
import {nowContext, openTasksOnDate, tasksForDate, todayTasks} from './today.js?v=0.32.0';

const panels = new Map([
  [NOW, {element: document.getElementById('today-context')}],
  [TASKS, {element: document.getElementById('today-tasks')}]
]);
const finder = document.getElementById('today-task-find');
const query = document.getElementById('today-task-query');
const matches = document.getElementById('today-task-matches');
const yesterday = document.getElementById('today-yesterday');
let localDate = '', yesterdayDate = '', timeZone = '', midnightTimer;

function folded(text) {
  return text.normalize('NFC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ');
}

query.oninput = () => render(TASKS, panels.get(TASKS));
query.onkeydown = event => {
  if (event.isComposing) return;
  if (event.key === 'Enter') event.preventDefault();
  if (event.key === 'Escape') {
    event.preventDefault();
    finder.open = false;
    finder.querySelector('summary').focus();
  }
};
finder.ontoggle = () => {
  if (finder.open && !finder.hidden) query.focus({preventScroll: true});
  if (!finder.open && query.value) {
    query.value = '';
    render(TASKS, panels.get(TASKS));
  }
};

let complete, onSourceChange, actionsEnabled = false;
export function onTaskSourceChange(handler) {
  onSourceChange = handler;
}
export function taskSource() {
  const panel = panels.get(TASKS);
  if (!panel.id || !panel.readAt || panel.error) return null;
  return {fileId: panel.id, version: panel.version, content: panel.content, canEdit: panel.canEdit, date: localDate};
}
export function onTaskCompletion(handler) {
  complete = handler;
}
export function setTaskActionsEnabled(enabled) {
  actionsEnabled = enabled;
  for (const checkbox of panels.get(TASKS).element.querySelectorAll('[data-complete], [data-reopen]')) checkbox.disabled = !enabled;
}

function focusAfterCheckbox(source, reopen, text, confirmed) {
  const panel = panels.get(TASKS);
  if (panel.id !== source.fileId || panel.content == null || localDate !== source.date ||
      document.activeElement !== document.body) return;
  const body = panel.element.querySelector('[data-body]');
  const group = reopen ? '[data-reopen]:enabled' : '[data-complete]:enabled';
  const peers = [...body.querySelectorAll(group)];
  const heading = panel.element.querySelector('h3');
  heading.tabIndex = -1;
  if (!confirmed) {
    // A moved or deleted row must not turn a keyboard retry into a write to a neighbour.
    const same = peers.filter(input => input.labels[0].textContent === text);
    const retry = same.length === 1 ? same[0] : null;
    (retry ?? heading).focus();
    return;
  }
  const next = peers.find(input => Number(input.dataset.line) >= source.line) ?? peers.at(-1);
  const moved = body.querySelector('input[data-line="' + source.line + '"]:enabled');
  const target = next ?? moved ?? body.querySelector('details:not([hidden]) > summary') ?? heading;
  target.focus();
}

function taskRow(entry, source) {
  const item = document.createElement('li');
  item.dataset.kind = entry.kind;
  if (entry.kind === 'bullet') { item.textContent = entry.text; return item; }
  const label = document.createElement('label'), text = document.createElement('span');
  const checkbox = document.createElement('input');
  label.className = 'task-check';
  checkbox.type = 'checkbox';
  const reopen = entry.kind === 'done';
  checkbox.checked = reopen;
  checkbox.disabled = !source || !actionsEnabled;
  if (source) {
    const target = {...source, line: entry.lineIndex};
    checkbox.dataset[reopen ? 'reopen' : 'complete'] = '';
    checkbox.dataset.line = String(entry.lineIndex);
    checkbox.onclick = async event => {
      // Only a confirmed Drive read changes the displayed checkbox.
      event.preventDefault();
      const hadFocus = document.activeElement === checkbox;
      const confirmed = await complete(target, reopen);
      if (hadFocus) focusAfterCheckbox(target, reopen, entry.text, confirmed);
    };
  }
  text.textContent = entry.text;
  label.append(checkbox, text);
  item.append(label);
  return item;
}

function rowsOnExpand(details, entries, makeRow) {
  const list = details.querySelector('ul');
  list.replaceChildren();
  function showItems() {
    if (details.open === list.hasChildNodes()) return;
    list.replaceChildren();
    if (!details.open) return;
    for (const entry of entries) list.append(makeRow(entry));
  }
  details.ontoggle = showItems;
  showItems();
}

function completedTasks(entries, fileId, open, source) {
  const details = document.createElement('details'), summary = document.createElement('summary');
  details.dataset.fileId = fileId;
  details.dataset.date = localDate;
  summary.textContent = 'Выполнено задач: ' + entries.length;
  details.append(summary, document.createElement('ul'));
  details.open = open;
  rowsOnExpand(details, entries, entry => taskRow(entry, source));
  return details;
}

function renderYesterday(content, sameList) {
  const entries = content ? openTasksOnDate(content, yesterdayDate) : [];
  if (!sameList || !entries.length) yesterday.open = false;
  yesterday.hidden = !entries.length;
  yesterday.querySelector('summary').textContent = entries.length ? 'Осталось со вчера · ' + entries.length : '';
  rowsOnExpand(yesterday, entries, entry => {
    const row = document.createElement('li');
    row.textContent = entry.text;
    return row;
  });
}

const week = document.querySelector('#week .week');
const agenda = document.getElementById('agenda');
let weekOffset = 0, selectedDay = 0, weekDate, weekContent;

function showWeek(content, reset = false) {
  if (reset && weekDate === localDate && weekContent === content) return;
  if (weekDate !== localDate) {
    weekOffset = 0;
    selectedDay = 1;
  }
  weekDate = localDate;
  weekContent = content;
  const focused = week.contains(document.activeElement);
  week.replaceChildren();
  agenda.replaceChildren();
  for (let i = 0; i < 7; i++) {
    const offset = weekOffset + i;
    const date = new Date(localDate + 'T12:00:00');
    date.setDate(date.getDate() + offset);
    const iso = calendarDate(date);
    const tasks = content && tasksForDate(content, iso, offset !== 0);
    const rows = tasks?.selected ? tasks.items.filter(item => !item.undated && item.kind !== 'done') : [];
    const button = document.createElement('button');
    button.className = 'day';
    button.textContent = date.toLocaleDateString('ru-RU', {weekday: 'short'});
    const number = document.createElement('strong');
    number.textContent = date.getDate();
    const marker = document.createElement('small');
    if (rows.length) marker.className = 'dot';
    button.append(number, marker);
    const label = date.toLocaleDateString('ru-RU', {day: 'numeric', month: 'long'});
    button.setAttribute('aria-label', label + (rows.length ? ' · ' + rows.length : ''));
    button.setAttribute('aria-pressed', String(i === selectedDay));
    button.onclick = () => { selectedDay = i; showWeek(content); };
    week.append(button);
    if (i !== selectedDay) continue;
    if (focused) button.focus({preventScroll: true});
    const title = document.createElement('strong');
    title.textContent = (offset === 0 ? 'Сегодня, ' : offset === 1 ? 'Завтра, ' : '') + label;
    agenda.append(title);
    if (rows.length) {
      const list = document.createElement('ul');
      for (const entry of rows) {
        const item = document.createElement('li');
        item.textContent = entry.text;
        list.append(item);
      }
      agenda.append(list);
    } else {
      const message = document.createElement('p');
      message.textContent = content == null ? 'Для расписания открой To Do now.md.' :
        'Нет открытых дел. Для плана на эту дату добавь в To Do now заголовок ## ' + iso + ' и список под ним.';
      agenda.append(message);
    }
  }
}

for (const [id, delta] of [['prev-week', -7], ['next-week', 7]]) {
  document.getElementById(id).onclick = () => {
    weekOffset += delta;
    showWeek(weekContent);
  };
}

function render(name, panel) {
  const {element, id, content, readAt, error} = panel;
  const body = element.querySelector('[data-body]');
  const state = element.querySelector('[data-state]');
  const link = element.querySelector('[data-open]');
  const heading = element.querySelector('h3');
  const previous = body.querySelector('details');
  const sameList = previous && previous.dataset.fileId === id && previous.dataset.date === localDate;
  const keepOpen = Boolean(sameList && previous.open);
  const keepFocus = sameList && previous.contains(document.activeElement);
  body.replaceChildren();
  if (name === TASKS) {
    if (localDate) showWeek(error ? null : content, true);
    heading.textContent = 'Дела на сегодня';
    const sameSourceDay = content != null && panel.filterDate === localDate && panel.filterFile === id;
    if (!sameSourceDay || panel.yesterdayText !== content) {
      renderYesterday(content, sameSourceDay);
      panel.yesterdayText = content;
    }
    if (!sameSourceDay) {
      finder.open = false;
      panel.filterDate = localDate;
      panel.filterFile = content == null ? null : id;
      query.value = '';
    }
    if (content == null) {
      finder.hidden = true;
      matches.textContent = '';
    }
  }
  if (content != null) {
    if (name === NOW) {
      const focus = content.split(/^##[ \t]+Что сейчас важно[^\n]*\n/im)[1]?.split(/^#{1,2} /m)[0];
      body.textContent = nowContext(focus || content) || 'В заметке пока нет текста.';
    } else {
      const {items, selected, unsupported} = todayTasks(content, localDate);
      heading.textContent = selected ? 'Дела на сегодня' : 'Список дел';
      const source = panel.canEdit && !error ? {fileId: id, date: localDate, version: panel.version, content} : null;
      finder.hidden = items.length === 0;
      const term = finder.open && items.length ? folded(query.value.trim()) : '';
      const filtered = term ? items.filter(entry => folded(entry.text).includes(term)) : items;
      const count = 'Найдено: ' + filtered.length + ' из ' + items.length + '.';
      matches.textContent = term ? (filtered.length ? count : 'Совпадений нет.') : '';
      const visible = filtered.filter(entry => entry.kind !== 'done');
      const done = filtered.filter(entry => entry.kind === 'done');
      if (visible.length) {
        for (const general of [false, true]) {
          const group = visible.filter(entry => Boolean(entry.undated) === general);
          if (!group.length) continue;
          if (general) {
            const label = document.createElement('small');
            label.textContent = 'Без даты';
            body.append(label);
          }
          const list = document.createElement('ul');
          for (const entry of group) list.append(taskRow(entry, source));
          body.append(list);
        }
      } else if (!term && unsupported) {
        body.textContent = done.length ? 'В заметке есть текст вне списка. Полный текст доступен в Drive.' :
          'Формат списка не распознан. Открой источник в Drive, чтобы увидеть текст.';
      } else if (!term && items.length) {
        body.textContent = 'Все задачи в списке выполнены.';
      } else if (!term) {
        body.textContent = selected ? 'В разделе дня нет пунктов списка.' : 'Нет пунктов для показа сегодня.';
      }
      // Keep the disclosure state while a query temporarily hides every completed item.
      if (items.some(entry => entry.kind === 'done')) {
        const details = completedTasks(done, id, keepOpen, source);
        details.hidden = !done.length;
        body.append(details);
        if (keepFocus && !details.hidden) details.querySelector('summary').focus({preventScroll: true});
      }
    }
  }
  link.hidden = !readAt;
  if (readAt) link.href = 'https://drive.google.com/open?id=' + encodeURIComponent(id);
  else link.removeAttribute('href');
  let message = id ? 'Источник выбран. Ожидает чтения из Drive.' : 'Выбери источник в Google Drive.';
  if (panel.ambiguous) message = 'Есть несколько файлов с таким именем. Выбери источник обзора.';
  if (readAt) {
    const stamp = {hour: '2-digit', minute: '2-digit'};
    if (readAt.toDateString() !== new Date().toDateString()) Object.assign(stamp, {day: 'numeric', month: 'short'});
    message = 'Прочитано ' + readAt.toLocaleString('ru-RU', stamp);
  }
  if (name === TASKS && readAt && !panel.canEdit) message += ' · Только чтение';
  if (error) message = readAt ? message + '. Данные могут быть устаревшими. ' + error : error;
  state.textContent = message;
  state.hidden = !id && !panel.ambiguous && !error;
  state.classList.toggle('error', Boolean(error));
  if (name === TASKS) onSourceChange?.();
}

export function syncDaySources(device) {
  for (const [name, panel] of panels) {
    const id = preferredFile(device, name);
    const ambiguous = !id && device.fileIds.some(file => device.noteNames[file] === name);
    if (id === panel.id && ambiguous === panel.ambiguous) continue;
    Object.assign(panel, {id, ambiguous, content: null, readAt: null, error: ''});
    render(name, panel);
  }
}

export function clearDay() {
  for (const [name, panel] of panels) {
    Object.assign(panel, {content: null, readAt: null, error: ''});
    render(name, panel);
  }
}

export function showDayFile({meta, content}) {
  const panel = panels.get(meta.name);
  if (panel?.id !== meta.id) return;
  Object.assign(panel, {content, version: meta.version, canEdit: meta.capabilities?.canEdit === true, readAt: new Date(), error: ''});
  render(meta.name, panel);
}

export function dayFileFailed(id, error, message) {
  for (const [name, panel] of panels) {
    if (panel.id !== id) continue;
    const temporary = error instanceof TypeError || error.name === 'TimeoutError' || error.httpStatus >= 500 ||
      error.httpStatus === 429 || (error.httpStatus === 403 && !error.access);
    if (!temporary) Object.assign(panel, {content: null, readAt: null});
    panel.error = message;
    render(name, panel);
  }
}

function calendarDate(date) {
  const two = value => String(value).padStart(2, '0');
  return [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-');
}

export function updateDayDate() {
  const now = new Date();
  const iso = calendarDate(now);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (iso !== localDate || zone !== timeZone) {
    localDate = iso;
    const previousDay = new Date(now);
    previousDay.setDate(now.getDate() - 1);
    yesterdayDate = calendarDate(previousDay);
    timeZone = zone;
    const date = document.getElementById('today-date');
    date.dateTime = iso;
    date.title = zone;
    date.textContent = now.toLocaleDateString('ru-RU', {weekday: 'long', day: 'numeric', month: 'long'});
    document.getElementById('today-zone').textContent = zone;
    for (const [name, panel] of panels) render(name, panel);
  }
  const nextDay = new Date(now);
  nextDay.setHours(24, 0, 0, 0);
  clearTimeout(midnightTimer);
  midnightTimer = setTimeout(updateDayDate, nextDay - now);
}
