import {NOW, TASKS} from './core.js?v=0.14.0';
import {preferredFile} from './device.js?v=0.15.0';
import {plainSummary, nowContext, datedTasks, todayTasks} from './today.js?v=0.39.0';
import {quickDates} from './task-entry.js?v=0.34.0';
import {initCalendar, eventRows} from './calendar.js?v=0.42.0';

const panels = new Map([
  [NOW, {element: document.getElementById('today-context')}],
  [TASKS, {element: document.getElementById('today-tasks')}]
]);
const finder = document.getElementById('today-task-find');
const query = document.getElementById('today-task-query');
const matches = document.getElementById('today-task-matches');
const overdue = document.getElementById('overdue');
let localDate = '', timeZone = '', midnightTimer;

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
export function readingTasks(id, reading) {
  const panel = panels.get(TASKS);
  if (!id || panel.id !== id) return;
  panel.reading = reading;
  taskStatus(panel);
}
function taskStatus(panel) {
  const state = document.getElementById('agenda-task-status');
  const message = panel.element.querySelector('[data-state]').textContent;
  state.textContent = 'Дела · ' + (panel.reading ? 'Читаю список…' : !panel.id && !panel.ambiguous ? 'Список не выбран.' : message);
  state.classList.toggle('error', !panel.reading && Boolean(panel.error));
  document.getElementById('agenda-pick').hidden = Boolean(panel.id && !panel.error);
  document.getElementById('agenda-retry').hidden = !panel.id;
}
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
  for (const control of document.querySelectorAll('[data-complete],[data-reopen],[data-edit-task]')) control.disabled = !enabled;
  document.getElementById('edit-save').disabled = !enabled || Boolean(editing?.saving || editing?.stale);
  document.getElementById('agenda-add').disabled = !enabled || !taskSource()?.canEdit;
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

const dialog = document.getElementById('edit-task');
const editText = document.getElementById('edit-text');
const editDate = document.getElementById('edit-date');
const feedback = document.getElementById('edit-message');
let editing;
quickDates(dialog, editDate);
function closeEditor() {
  editing = null;
  editText.value = editDate.value = feedback.textContent = '';
  dialog.close();
}
dialog.oncancel = event => {
  if (editing?.saving) event.preventDefault();
  else closeEditor();
};
document.getElementById('edit-cancel').onclick = document.getElementById('edit-close').onclick = closeEditor;
document.getElementById('edit-form').onsubmit = async event => {
  event.preventDefault();
  const target = editing;
  if (!target || !actionsEnabled || target.saving || target.stale) return;
  const text = editText.value.trim(), due = editDate.value;
  if (!text) { feedback.textContent = 'Введи текст дела.'; return; }
  feedback.textContent = 'Сверяю список с Drive…';
  target.saving = true;
  const fields = [...dialog.querySelectorAll('button, input')];
  for (const field of fields) field.disabled = true;
  let saved;
  try {
    saved = await complete(target, false, {text, due});
  } finally {
    target.saving = false;
    for (const field of fields) field.disabled = false;
  }
  if (editing !== target) return;
  if (saved) { closeEditor(); return; }
  target.stale = taskSource()?.version !== target.version || localDate !== (target.shownDay ?? target.date);
  document.getElementById('edit-save').disabled = !actionsEnabled || target.stale;
  feedback.textContent = target.stale ? 'Список или день изменился. Скопируй правку, закрой окно и выбери дело заново.' :
    document.getElementById('status').textContent;
};

function addEditButton(item, entry, source) {
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.dataset.editTask = '';
  edit.setAttribute('aria-label', 'Изменить или перенести «' + entry.text + '»');
  edit.title = 'Изменить или перенести';
  edit.disabled = !actionsEnabled;
  edit.onclick = () => {
    editing = {...source, line:entry.lineIndex};
    editText.value = entry.text;
    editDate.value = '';
    document.getElementById('edit-save').disabled = !actionsEnabled;
    feedback.textContent = entry.kind === 'bullet' ? 'Если выбрать дату, пункт станет задачей с галочкой.' :
      'Без новой даты дело останется на месте.';
    dialog.showModal();
  };
  item.append(edit);
}

function taskRow(entry, source) {
  const item = document.createElement('li');
  item.dataset.kind = entry.kind;
  if (entry.kind === 'bullet') {
    item.textContent = entry.text;
    if (source) addEditButton(item, entry, source);
    return item;
  }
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
      if (hadFocus && !source.scheduled) focusAfterCheckbox(target, reopen, entry.text, confirmed);
    };
  }
  text.textContent = entry.text;
  label.append(checkbox, text);
  item.append(label);
  if (source && !reopen) addEditButton(item, entry, source);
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

let byDate = new Map();
function datedSource(date) {
  const source = taskSource();
  return source?.canEdit ? {...source, date, scheduled:true, shownDay:localDate} : null;
}

function renderOverdue(sameList) {
  const entries = [...byDate].filter(([date]) => date < localDate).sort(([a],[b]) => b.localeCompare(a))
    .flatMap(([date, items]) => items.filter(row => row.kind === 'open').map(row => ({...row, date})));
  if (!sameList || !entries.length) overdue.open = false;
  overdue.hidden = !entries.length;
  overdue.querySelector('summary').textContent = entries.length ? 'Просрочено · ' + entries.length : '';
  rowsOnExpand(overdue, entries, entry => {
    const row = taskRow(entry, datedSource(entry.date));
    const stamp = document.createElement('time');
    stamp.dateTime = entry.date;
    stamp.textContent = entry.date.split('-').reverse().join('.');
    row.prepend(stamp);
    return row;
  });
}

const week = document.querySelector('#week .week');
const agenda = document.getElementById('agenda');
let weekOffset = 0, selectedDay = 0, weekDate, selectedDate, calendar, events = [], weekLoaded = false;
export function initSchedule(clientId, add) {
  document.getElementById('agenda-add').onclick = () => add(selectedDate);
  calendar = initCalendar(clientId, (data, loaded = false) => {
    weekLoaded = loaded;
    events = data;
    if (localDate) showWeek();
  });
  return calendar;
}

const backToday = document.getElementById('back-today');
backToday.onclick = () => {
  weekOffset = selectedDay = 0;
  showWeek();
  week.querySelector('[aria-pressed=true]').focus({preventScroll:true});
};

function showWeek() {
  if (weekDate !== localDate) {
    weekOffset = 0;
    selectedDay = 0;
  }
  const focused = week.contains(document.activeElement);
  const first = new Date(localDate + 'T12:00:00');
  first.setDate(first.getDate() + weekOffset);
  const start = calendarDate(first);
  if (week.dataset.start !== start || weekDate !== localDate) {
    events = [];
    weekLoaded = false;
    week.dataset.start = start;
    calendar.setWeek(start);
  }
  weekDate = localDate;
  week.replaceChildren();
  agenda.replaceChildren();
  for (let i = 0; i < 7; i++) {
    const offset = weekOffset + i;
    const date = new Date(first);
    date.setDate(date.getDate() + i);
    const iso = calendarDate(date);
    const rows = (byDate.get(iso) ?? []).filter(item => item.kind !== 'done');
    const appointments = eventRows(events, iso);
    const button = document.createElement('button');
    button.className = 'day';
    button.textContent = date.toLocaleDateString('ru-RU', {weekday:'short'});
    const number = document.createElement('strong');
    number.textContent = date.getDate();
    const marker = document.createElement('small');
    if (rows.length || appointments.length) marker.className = 'dot';
    button.append(number, marker);
    const label = date.toLocaleDateString('ru-RU', {day:'numeric', month:'long', ...(date.getFullYear() !== new Date().getFullYear() && {year:'numeric'})});
    const count = rows.length + appointments.length;
    button.setAttribute('aria-label', label + (count ? ' · ' + count : ''));
    button.setAttribute('aria-pressed', String(i === selectedDay));
    button.onclick = () => { selectedDay = i; showWeek(); };
    week.append(button);
    if (i !== selectedDay) continue;
    selectedDate = iso;
    backToday.hidden = offset === 0;
    agenda.toggleAttribute('data-today', offset === 0);
    if (focused) button.focus({preventScroll:true});
    const day = iso.replaceAll('-', '');
    const next = new Date(date);
    next.setDate(next.getDate() + 1);
    document.getElementById('event-add').href = 'https://calendar.google.com/calendar/render?action=TEMPLATE&dates=' +
      day + '/' + calendarDate(next).replaceAll('-', '');
    const title = document.createElement('strong');
    title.textContent = (offset === 0 ? 'Сегодня, ' : offset === 1 ? 'Завтра, ' : '') + label;
    agenda.append(title);
    for (const {label, title, link} of appointments) {
      const event = document.createElement('div');
      event.className = 'appointment';
      const time = document.createElement('time');
      time.textContent = label;
      const safe = typeof link === 'string' && /^https:\/\/(?:calendar|www)\.google\.com\//i.test(link);
      const name = document.createElement(safe ? 'a' : 'span');
      if (safe) { name.href = link; name.target = '_blank'; name.rel = 'noopener noreferrer'; }
      name.textContent = title;
      event.append(time, name);
      agenda.append(event);
    }
    if (rows.length) {
      const list = document.createElement('ul');
      const source = datedSource(iso);
      for (const entry of rows) list.append(taskRow(entry, source));
      agenda.append(list);
      if (offset === 0 && !appointments.length) {
        const hint = document.createElement('p');
        hint.className = 'today-list-hint';
        hint.textContent = 'Дела на сегодня — в списке дня.';
        agenda.append(hint);
      }
    } else if (!appointments.length) {
      const message = document.createElement('p');
      if (taskSource()) message.textContent = weekLoaded ? 'На эту дату дел и событий нет.' :
        'Дел на эту дату нет. События календаря не загружены.';
      else if (weekLoaded) message.textContent = 'На эту дату событий нет.';
      if (message.textContent) agenda.append(message);
    }
  }
}

for (const [id, delta] of [['prev-week', -7], ['next-week', 7]]) {
  document.getElementById(id).onclick = () => {
    weekOffset += delta;
    showWeek();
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

    heading.textContent = 'Дела на сегодня';
    const sameSourceDay = content != null && panel.filterDate === localDate && panel.filterFile === id;
    if (!sameSourceDay || panel.scheduleContent !== content || panel.scheduleVersion !== panel.version ||
        panel.scheduleError !== error || panel.scheduleCanEdit !== panel.canEdit) {
      byDate = !error && content ? datedTasks(content) : new Map();
      if (localDate) showWeek();
      renderOverdue(sameSourceDay);
      Object.assign(panel, {scheduleContent:content, scheduleVersion:panel.version, scheduleError:error, scheduleCanEdit:panel.canEdit});
    }
    if (editing && (editing.fileId !== id || !content || error)) closeEditor();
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
      body.textContent = plainSummary(nowContext(focus || content)).replace(/^[-*]\s+/gm, '').replace(/\n+/g, ' · ') || 'В заметке пока нет текста.';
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
  if (name === TASKS) {
    taskStatus(panel);
    onSourceChange?.();
  }
}

export function syncDaySources(device) {
  for (const [name, panel] of panels) {
    const id = preferredFile(device, name);
    const ambiguous = !id && device.fileIds.some(file => device.noteNames[file] === name);
    if (id === panel.id && ambiguous === panel.ambiguous) continue;
    Object.assign(panel, {id, ambiguous, reading:false, content: null, readAt: null, error: ''});
    render(name, panel);
  }
}

export function clearDay() {
  for (const [name, panel] of panels) {
    Object.assign(panel, {reading:false, content: null, readAt: null, error: ''});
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
