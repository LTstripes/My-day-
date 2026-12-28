import {initDashboard} from './dashboard.js?v=0.44.1';
import {markRelease, parseRadar, RADAR, releaseTask, WISH} from './radar.js?v=0.43.0';
import {parseShopping, saveShopping, SHOPPING, stages} from './shopping.js?v=0.43.0';
import {INBOX, NOW, readableNote, recordConflictMessage, recordDelivery, TASKS, TEST_FILE, writableNote} from './core.js?v=0.41.0';
import {DEVICE_KEY, LEGACY_DRAFT, newDevice, preferredFile, readDevice, readDraft, validId, validLoginHint, validPickerKey, validProject, withoutSource} from './device.js?v=0.44.0';
import {driveError, markdownSnapshot, planSnapshot, saveDraft, snapshot} from './drive.js?v=0.42.1';
import {initReturnLink} from './return-link.js?v=0.20.0';
import {initNoteReader} from './note-reader.js?v=0.41.0';
import {saveAttention, saveView} from './save-view.js?v=0.41.0';
import {attentionDate, initAttention} from './attention.js?v=0.42.0';
import {addTask, completeTask, reopenTask, updateTask} from './complete-task.js?v=0.42.1';
import {firstPlanAction, insertTask, noteList, activeIdeas} from './today.js?v=0.41.0';
import {initSchedule, clearDay, dayFileFailed, readingTasks, onTaskCompletion, onTaskSourceChange, setTaskActionsEnabled, showDayFile, syncDaySources, taskSource, updateDayDate} from './day-view.js?v=0.44.0';
import {initTaskEntry, initThoughtTransfer} from './task-entry.js?v=0.34.0';
import {initNoteSearch} from './search-view.js?v=0.41.0';
import {buildHandoffHistory} from './handoff.js?v=0.30.0';
import {initReceipts, markRecord} from './receipts.js?v=0.41.0';
import {leaveForReload, prepareReload, resumeReload} from './reload.js?v=0.35.1';

const CLIENT = '327713401108-rdi4uv2duskfvn8d368i2ui56uhqsulo.apps.googleusercontent.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const $ = id => document.getElementById(id);
const dayReaderButtons = document.querySelectorAll('[data-day-reader]');
const taskDraftShortcuts = [$('today-task-draft'), $('search-task-draft')];
$('page-menu').addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link) return;
  if (link.hash === '#connection') {
    const view = document.body.dataset.view;
    if (!session && !firstVisit() && view !== 'connection' && view !== 'full') loginReturn = '#' + view;
    showFirstSettings(true);
  }
  else if (firstVisit()) showWorkspace();
});

let device = newDevice(), personal = false, stored = null, legacy = null, storageFault = false;
let client = null, session = null, expiryTimer, pickerReady = false, pickerWindow = null, awaitingLogin = false, busy = false;
let promptNext = null, hasConnected = false, readAt = '', refreshAfterBusy = false;
let browseAll = false, startRoute = null, loginReturn = null;
let failedSources = new Set();
let handoff = null, networkChanged = false;
let taskPhraseSource = null;
let returnCheck = null;
let hiddenSince = null, overviewDue = false;
const planReads = new Map();
const planCards = new Map();
let resuming = false;
const cardWrites = new Map();
const dashboard = initDashboard({
  onView(view) {
    if (view !== 'connection') loginReturn = null;
    if (!['connection','full','today'].includes(view) && firstVisit()) showWorkspace();
    if (!session && !awaitingLogin && !resuming && client) connectionHint();
    else if (session && $('status').dataset.routine) routineStatus();
  },
  pick: section => chooseFile(section === 'ideas' ? 'To Do then.md' : section === 'shopping' ? SHOPPING : undefined, section),
  open: openContextReader,
  changeCard,
  planPurchase: async (id, row) => {
    const feedback = message => {
      $('shopping-status').textContent = message;
      $('shopping-status').scrollIntoView({block:'nearest'});
    };
    const blocker = taskDraftBlocker(taskSource());
    if (blocker) return feedback(blocker);
    const source = {fileId:id, name:SHOPPING, kind:'purchase', row};
    const selected = () => ['shopping','full'].includes(document.body.dataset.view) &&
      device.notes?.some(note => note.id === id && note.name === SHOPPING && note.section === 'shopping');
    const action = row.stage === '#заказано' ? 'Забрать' : row.stage === '#ищу_в_москве' ? 'Проверить в Москве' : 'Купить';
    if (await copyToTaskDraft(source, (action + ' ' + row.title).slice(0,300), selected, feedback)) {
      taskEntry.message('Выбери дату и нажми «Добавить дело». Статус покупки останется прежним.');
      openTaskDraft();
    }
  },
  planRelease: async ({id, row}) => {
    const feedback = message => { $('radar-status').textContent = message; };
    const blocker = taskDraftBlocker(taskSource());
    if (blocker) { feedback(blocker); $('radar-status').scrollIntoView({block:'nearest'}); return; }
    const source = {fileId:id, name:RADAR, kind:'release', row};
    const selected = () => ['radar', 'full'].includes(document.body.dataset.view) &&
      device.notes?.some(note => note.id === id && note.name === RADAR && note.section === 'projects');
    if (await copyToTaskDraft(source, releaseTask(row), selected, feedback)) {
      taskEntry.message('Выбери дату и нажми «Добавить дело». Карточка останется в радаре.');
      openTaskDraft();
    } else if (selected()) $('radar-status').scrollIntoView({block:'nearest'});
  },
  planIdea: async (note, idea, feedback) => {
    const reason = taskDraftBlocker(taskSource());
    if (reason) { feedback(reason); return; }
    const source = {fileId:note.id, name:note.name, kind:'idea', text:idea};
    const selected = () => device.notes?.some(row => row.id === note.id && row.section === 'ideas');
    const text = idea.length > 300 ? idea.slice(0, 299).trim() + '…' : idea;
    if (await copyToTaskDraft(source, text, selected, feedback)) {
      taskEntry.message('Идея в черновике. Проверь текст и выбери дату. Исходная идея останется в To Do then.');
      openTaskDraft();
    }
  },
  detach: note => bindCard(note, false),
  restore: note => bindCard(note, true),
  retry: refreshCard
});
function refreshCard(id) {
  const others = device.notes.filter(n => n.id !== id).map(n => n.id);
  return run(() => refreshAttention(others), 'overview');
}
function bindCard({id, name, section}, restore) {
  const notes = device.notes;
  if (!notes?.some(n => n.id === id && n.name === name && n.section === (restore ? undefined : section))) return false;
  if (restore && section !== 'projects' && notes.some(n => n.section === section)) return false;
  const previous = device;
  device = {...device, notes:notes.map(n => n.id !== id ? n : restore ? {...n, section} : {id, name})};
  if (!persist()) { device = previous; return false; }
  syncSearchFiles();
  controls();
  return true;
}
const attention = initAttention($('today-attention'), openAttentionNote, dashboard);
const reader = initNoteReader(readerSelectionChanged);
let readerBackHash = '#today';
$('reader-back').addEventListener('click', () => dashboard.navigate(readerBackHash, true));
const readerReturn = initReturnLink($('reader-back'));
let readerAttempt = null;
// A single action may read the same ID through several roles. A Drive access
// refusal invalidates every response for that ID until a new action starts.
const deniedFileReads = new Set();
let readOnlyCaptureId = null;
const taskEntry = initTaskEntry({edit: editTaskDraft, discard: discardTaskDraft, submit: submitTask, changed: controls});
const schedule = initSchedule(CLIENT, date => {
  if (device.taskDraft) {
    taskEntry.message('Сначала закончи текущий черновик. Его дата сохранена.');
    openTaskDraft();
    return;
  }
  if (document.body.dataset.view !== 'full') dashboard.navigate('#today');
  taskEntry.schedule(date);
});
const receipts = initReceipts(readReceipt);
const thoughtTransfer = initThoughtTransfer({
  sourceFor: button => {
    if (button.id !== 'handoff-thought-task') return receipts.thought();
    const record = handoff?.record;
    return record && {kind:'thought', fileId:handoff.fileId, name:device.noteNames[handoff.fileId], op:record.op, text:record.thoughtText};
  },
  blocked: () => taskDraftBlocker(taskSource()), move: copyToTaskDraft, focusDraft: openTaskDraft
});
onTaskSourceChange(controls);
const search = initNoteSearch({
  openInReader: openSearchReader,
  run: action => run(action, 'search'),
  async read(file, signal) {
    const current = session;
    const requestFile = sessionRequest(current, signal);
    const result = await (file.note ? snapshot(file.id, requestFile, file.name, {viewOnly: true}) :
      file.plan ? planSnapshot(file.id, requestFile, file.name) : markdownSnapshot(file.id, requestFile, file.name));
    if (signal.aborted || current !== session || deniedFileReads.has(file.id)) return;
    if (Date.now() >= current.until) { expire(); return; }
    if (networkChanged || !navigator.onLine) throw new Error('Связь прервалась. Повтори поиск.');
    if (file.plan) showPlanResult(result);
    showReaderAndAttention(result);
    if (handoff?.fileId === file.id &&
        (handoff.version !== result.meta.version || !result.meta.capabilities?.canEdit)) setHandoff(null);
    return result;
  },
  onError(file, error) {
    if (device.readerId === file.id) reader.clear(errorMessage(error), true);
    applyReadError(file.id, error, false, file.plan);
    return errorMessage(error);
  }
});

function connectionHint() {
  if ($('status').classList.contains('error')) return;
  const view = document.body.dataset.view;
  const hint = {
    today: 'Подключи Drive, чтобы увидеть дела и записать мысль.',
    week: 'Подключи Drive, чтобы увидеть дела на неделю и планы из заметок.',
    ideas: 'Подключи Drive, чтобы открыть отложенные идеи.',
    projects: 'Подключи Drive, чтобы открыть карточки проектов.',
    radar: 'Подключи Drive, чтобы открыть подборку релизов и хотелки.',
    shopping: 'Подключи Drive, чтобы открыть список покупок.',
    library: 'Подключи Drive, чтобы читать выбранные заметки.',
    notes: 'Подключи Drive, чтобы открыть мысли и ответы.'
  };
  status(hint[view] ?? 'Подключи Google Drive, чтобы открыть выбранные заметки.');
}
function routineStatus(message = '') {
  const bar = $('status');
  if (bar.classList.contains('error')) return;
  const view = document.body.dataset.view;
  const specific = ['ideas','projects','week','radar','shopping'].includes(view);
  status(specific ? '' : message);
  bar.dataset.routine = 'true';
}
function readSucceeded(id) {
  if (failedSources.delete(id) && !failedSources.size) status('');
}
function status(message, error = false, sources = []) {
  failedSources = new Set(sources);
  delete $('status').dataset.routine;
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function firstVisit() {
  return !browseAll && !device.fileIds.length && !device.plan && !device.plans?.length &&
    !device.notes?.length && !device.draft && !device.taskDraft && !legacy && !storageFault;
}
function showFirstSettings(show) {
  document.body.classList.toggle('show-setup', show);
  $('welcome-settings').setAttribute('aria-expanded', String(show));
}
function showWorkspace() {
  browseAll = true;
  startRoute = null;
  controls();
}
// Only list metadata for the standard notes already shared with this app.
const dayFiles = new Map([
  [TASKS, ''], [INBOX, ''], ['Последний разбор.md', 'review'],
  ['To Do then.md', 'ideas'], [RADAR, 'projects'], [NOW, '']
]);
const initialFindInfo = $('find-info').textContent;
function clearFound() {
  $('found-files').replaceChildren();
  $('open-files').hidden = true;
  $('find-info').textContent = initialFindInfo;
}
$('find-files').onclick = () => run(async () => {
  const current = session;
  if (!current || !firstVisit()) return;
  clearFound();
  $('find-info').textContent = 'Ищу по названиям в доступных файлах…';
  const read = sessionRequest(current);
  const names = [...dayFiles.keys()].map(name => "name = '" + name + "'").join(' or ');
  const query = new URLSearchParams({q:'trashed = false and (' + names + ')',
    fields:'nextPageToken,incompleteSearch,files(id,name)', pageSize:'100'});
  const found = new Map();
  try {
    let page;
    do {
      page = await (await read('https://www.googleapis.com/drive/v3/files?' + query)).json();
      if (current !== session || !firstVisit() || networkChanged) return;
      if (page.incompleteSearch) throw new Error('Поиск не завершён.');
      for (const file of page.files) {
        if (!dayFiles.has(file.name) || !validId(file.id)) continue;
        found.set(file.name, found.has(file.name) ? null : file.id);
      }
      if (page.nextPageToken) query.set('pageToken', page.nextPageToken);
    } while (page.nextPageToken);
  } catch (error) {
    if (current !== session) return;
    clearFound();
    if (error.access === 'expired' || error.access === 'consent') throw error;
    $('find-info').textContent = 'Не удалось получить список. Повтори поиск или выбери файл через Picker.';
    return;
  }
  for (const name of dayFiles.keys()) {
    const id = found.get(name);
    if (!id) continue;
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true;
    box.onchange = () => controls();
    box.value = id;
    box.name = name;
    label.append(box, name === RADAR ? 'Радар релизов · ' + name : name);
    $('found-files').append(label);
  }
  const count = $('found-files').childElementCount;
  $('open-files').hidden = !count;
  $('find-info').textContent = (count ? 'Проверь выбор. Открою только отмеченные файлы.' :
    'Подходящих файлов пока нет. Выбери файл через Google Picker.') +
    ([...found.values()].includes(null) ? ' Одноимённые файлы пропущены. Выбери нужный через Picker.' : '');
}, 'find-files');

$('open-files').onclick = () => run(async () => {
  const current = session, previous = device;
  const files = [...$('found-files').querySelectorAll('input:checked')].map(box => ({id:box.value, name:box.name}));
  if (!current || !firstVisit() || !files.length) return;
  const read = sessionRequest(current);
  $('find-info').textContent = 'Открываю выбранные заметки…';
  const results = await Promise.allSettled(files.map(({id,name}) =>
    (dayFiles.get(name) ? markdownSnapshot : snapshot)(id, read, name)));
  if (current !== session || previous !== device || !firstVisit() || networkChanged || !navigator.onLine) return;
  const error = results.find(item => item.status === 'rejected');
  if (error) {
    if (['consent', 'expired'].includes(error.reason.access)) throw error.reason;
    $('find-info').textContent = 'Не удалось открыть ' + files[results.indexOf(error)].name +
      '. Сними отметку или повтори поиск. ' + errorMessage(error.reason);
    return;
  }
  const notes = files.filter(file => dayFiles.get(file.name)).map(file => ({...file, section:dayFiles.get(file.name)}));
  device = {...previous, fileIds:[], preferredIds:{}, noteNames:Object.create(null), notes, readerId:notes[0]?.id};
  for (const {id,name} of files) {
    if (dayFiles.get(name)) continue;
    rememberFile(id, name);
    device.preferredIds[name] = id;
    if (!device.activeId || name === INBOX) device.activeId = id;
  }
  if (!persist()) { device = previous; return; }
  listFiles();
  showFirstSettings(false);
  startRoute = null;
  for (const {value} of results) {
    updateSources(value);
    if (value.meta.id === device.activeId) show(value);
  }
  status('Выбранные файлы открыты.' + (personal ? '' : ' Настройки действуют только в этой вкладке.'));
  dashboard.navigate('#today');
}, 'open-files');

function updateWelcome(connected, locked) {
  const first = firstVisit();
  document.body.classList.toggle('first-visit', first);
  $('welcome').hidden = !first;
  $('welcome-choices').hidden = !connected;
  if (!first || !connected) clearFound();
  $('find-files').disabled = locked || !connected || !navigator.onLine;
  for (const box of $('found-files').children) box.firstElementChild.disabled = locked;
  $('open-files').disabled = $('find-files').disabled || !$('found-files').querySelector(':checked');
  $('welcome-tasks').disabled = $('welcome-thought').disabled = locked || !pickerReady;
  $('welcome-continue').hidden = !startRoute || !connected;
  $('welcome-continue').disabled = locked || !pickerReady;
}
$('welcome-settings').onclick = () => {
  const show = !document.body.classList.contains('show-setup');
  showFirstSettings(show);
  if (document.body.dataset.view !== 'full') dashboard.navigate(show ? '#connection' : '#today');
  if (show) $('remember').focus();
};
$('welcome-other').onclick = () => {
  showWorkspace();
  if (document.body.dataset.view !== 'full') dashboard.navigate('#library');
  $('reader-pick').focus();
};
function startWith(route) {
  startRoute = route;
  if (route === 'thought') chooseFile(INBOX);
  else chooseFile(TASKS, 'start-list');
}
$('welcome-thought').onclick = () => startWith('thought');
$('welcome-tasks').onclick = () => startWith('tasks');
$('welcome-continue').onclick = () => { if (startRoute) startWith(startRoute); };
$('today-tools').addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    $('today-tools').open = false;
    $('today-tools').querySelector('summary').focus();
  }
});
$('today-tools').addEventListener('click', event => {
  if (!$('today-tools').open || !event.target.closest('button')) return;
  $('today-tools').open = false;
  if (event.target.id === 'today-refresh') $('today-tools').querySelector('summary').focus();
});
document.addEventListener('click', event => {
  if ($('today-tools').open && !$('today-tools').contains(event.target)) $('today-tools').open = false;
});
function storageWarning(message = '') {
  storageFault = Boolean(message);
  $('storage-warning').textContent = message;
  $('storage-warning').hidden = !message;
}
function persist() {
  if (!personal) return true;
  try {
    if (localStorage.getItem(DEVICE_KEY) !== stored) {
      storageWarning('Настройки изменились в другой вкладке. Скопируй свой черновик и обнови эту вкладку.');
      return false;
    }
    const next = JSON.stringify(device);
    localStorage.setItem(DEVICE_KEY, next);
    stored = next;
    storageWarning();
    return true;
  } catch {
    storageWarning('Браузер не сохранил изменения. Оставь вкладку открытой или скопируй черновик.');
    return false;
  }
}
function restore() {
  try {
    stored = localStorage.getItem(DEVICE_KEY);
    if (stored !== null) {
      device = readDevice(stored);
      personal = true;
    }
    const raw = localStorage.getItem(LEGACY_DRAFT);
    if (raw !== null) legacy = readDraft(JSON.parse(raw), true);
  } catch {
    storageWarning('Не удалось прочитать локальные данные. Можно работать в этой вкладке или забыть настройки.');
  }
}
function setHandoff(target, confirmedOp = null) {
  const previous = handoff && handoff.fileId === target?.fileId ? handoff : null;
  const checking = !confirmedOp && returnCheck?.fileId === target?.fileId ? returnCheck : null;
  handoff = target;
  $('handoff-queue').hidden = $('today-handoff').hidden = !target;
  const name = target && device.noteNames[target.fileId];
  const sameName = target && device.fileIds.some(id => id !== target.fileId && device.noteNames[id] === name);
  $('handoff-source').textContent = target ? name + (sameName ? ' · ID ' + target.fileId : '') : '';
  $('handoff-counts').textContent = '';
  const filter = $('handoff-filter');
  filter.value = previous?.filter ?? 'all';
  if (target) {
    target.selectedOp = confirmedOp ?? checking?.op ?? previous?.selectedOp ?? null;
    const selected = target.records.find(record => record.op === target.selectedOp);
    // Keep an explicitly chosen thought visible when its answer changes group.
    if (selected && filter.value !== 'all' && selected.resultState !== filter.value) filter.value = 'all';
    const counts = {missing: 0, saved: 0, ambiguous: 0};
    for (const record of target.records) counts[record.resultState]++;
    $('handoff-counts').textContent = 'Без ответа: ' + counts.missing + ' · С ответом: ' + counts.saved +
      ' · Неоднозначные: ' + counts.ambiguous;
  }
  if (checking?.phase === 'due') checking.phase = 'ready';
  renderHandoffQueue(checking);
}
function renderHandoffQueue(checking = null) {
  const select = $('handoff-record');
  select.replaceChildren();
  const filter = $('handoff-filter').value;
  const records = handoff?.records ?? [];
  const selected = records.find(record => record.op === handoff?.selectedOp);
  const lostRecord = handoff?.selectedOp && !selected;
  if (handoff) {
    handoff.filter = filter;
    for (const [index, record] of records.entries()) {
      if (filter !== 'all' && record.resultState !== filter) continue;
      const position = record.op === handoff.defaultOp ? 'Последняя' : String(index + 1);
      select.add(new Option(position + ' · ' + record.snippet, record.op));
    }
  }
  const hasOptions = select.options.length > 0;
  $('handoff').hidden = !hasOptions;
  if (hasOptions) {
    if (lostRecord || (filter === 'all' && !handoff.defaultOp && !selected)) {
      const placeholder = new Option('Выбери сохранённую запись', '');
      placeholder.disabled = true;
      select.add(placeholder, 0);
      select.value = '';
    } else if (selected) {
      select.value = selected.op;
    }
  }
  const empty = $('handoff-empty');
  empty.hidden = !handoff || hasOptions;
  empty.textContent = empty.hidden ? '' : records.length ? 'В этой группе пока нет мыслей.' :
    'Здесь пока нет мыслей, которые можно выбрать для разбора.';
  selectHandoffRecord(checking && selected?.op === checking.op && selected.resultState === 'missing');
  if (lostRecord) {
    const message = 'Выбранную запись больше не удаётся определить.';
    if (hasOptions) $('handoff-result-state').textContent = message + ' Выбери запись из списка.';
    else empty.textContent = message + ' ' + empty.textContent;
  }
}
function closeHandoffDetails() {
  returnCheck = null;
  if (handoff) handoff.copyAttempt = null;
  $('handoff-details').hidden = true;
  $('handoff-open').setAttribute('aria-expanded', 'false');
  $('handoff-command').value = '';
  $('handoff-status').textContent = '';
}
function selectHandoffRecord(keepDetails = false) {
  closeHandoffReader();
  const record = handoff?.records.find(record => record.op === $('handoff-record').value);
  if (handoff) {
    handoff.record = record;
    const records = handoff.records;
    const index = records.indexOf(record);
    handoff.next = records.find((other, i) => i > index && other.resultState === 'missing') ??
      records.find((other, i) => i < index && other.resultState === 'missing');
  }
  if (!keepDetails) closeHandoffDetails();
  const state = record?.resultState;
  $('handoff-show-source').hidden = !record?.sourceRange;
  $('handoff-thought-task').hidden = !record?.sourceRange;
  $('handoff-show-answer').hidden = state !== 'saved' || !record.answerRange;
  $('handoff-result').textContent = record?.result ?? '';
  $('handoff-result').hidden = !record?.result;
  syncTaskPhrase(record);
  $('handoff-result-state').textContent = state === 'saved' ? 'Ответ сохранён в Drive.' :
    state === 'missing' ? 'Ответа в Drive пока нет.' :
    state === 'ambiguous' ? 'Ответ в Drive не удалось однозначно подтвердить.' :
    handoff?.records.length ? 'Последнюю запись нельзя однозначно определить. Выбери запись из списка.' : '';
}
function handoffAvailable() {
  if (session && Date.now() >= session.until) expire();
  return handoff && session && navigator.onLine && !busy && !pickerWindow;
}
function closeHandoffReader() {
  if ($('handoff-back').hidden) return;
  $('preview').textContent = handoff?.readable.text ?? 'Обнови заметку, чтобы снова прочитать её.';
  $('handoff-back').hidden = true;
}
function openHandoffReader(range) {
  if (!handoffAvailable() || !range) return;
  const mark = markRecord($('preview'), handoff.readable, range);
  if (!mark) return;
  $('handoff-back').hidden = false;
  mark.focus({preventScroll: true});
  mark.scrollIntoView({block: 'center'});
}
$('handoff-show-source').onclick = () => openHandoffReader(handoff?.record?.sourceRange);
$('handoff-show-answer').onclick = () => {
  if (handoff?.record?.resultState === 'saved') openHandoffReader(handoff.record.answerRange);
};
function savedAnswerText(readable, record) {
  if (record?.resultState !== 'saved' || !record.answerRange) return '';
  return readable.text.slice(readable.offset(record.answerRange.start), readable.offset(record.answerRange.end)).trim();
}
function syncTaskPhrase(record) {
  const text = handoff ? savedAnswerText(handoff.readable, record) : '';
  const fileId = text ? handoff.fileId : null;
  const op = text ? record.op : null;
  if (text && taskPhraseSource?.fileId === fileId && taskPhraseSource.op === op && taskPhraseSource.text === text) return;
  taskPhraseSource = text ? {fileId, op, text} : null;
  $('handoff-task-phrase').hidden = !text;
  $('handoff-task-phrase').open = false;
  $('handoff-task-answer').value = text;
  $('handoff-task-answer').setSelectionRange(0, 0);
  $('handoff-task-state').textContent = '';
}
function taskDraftBlocker(taskFile) {
  return device.taskDraft ? 'Сначала закончи текущий черновик дела.' :
    !preferredFile(device, TASKS) ? 'Выбери свой список в карточке «Дела на сегодня».' :
    !taskFile ? 'Обнови список дел, чтобы проверить доступ.' :
    !taskFile.canEdit ? 'Для добавления дела нужен доступ на редактирование.' : '';
}
function updateTaskPhraseControls(taskFile, canSend) {
  const reason = taskDraftBlocker(taskFile);
  $('handoff-task-draft').disabled = Boolean(!taskPhraseSource || !canSend || reason);
  $('handoff-task-hint').textContent = reason || 'Выдели фразу в ответе. Её можно поправить перед добавлением.';
}
$('handoff-task-draft').onclick = async () => {
  if ($('handoff-task-draft').disabled || !handoffAvailable()) return;
  const answer = $('handoff-task-answer'), state = $('handoff-task-state');
  const text = answer.value.slice(answer.selectionStart, answer.selectionEnd).replace(/\s+/g, ' ').trim();
  if (!text || text.length > 300 || /[\x00-\x1f\x7f]/.test(text)) {
    state.textContent = 'Выдели фразу до 300 символов.';
    answer.focus();
    return;
  }
  const answerSource = taskPhraseSource;
  const source = {...answerSource, name:device.noteNames[answerSource.fileId], kind:'answer'};
  if (await copyToTaskDraft(source, text, () => taskPhraseSource === answerSource, message => { state.textContent = message; })) {
    openTaskDraft();
  }
};
async function copyToTaskDraft(source, text, selected, feedback) {
  const current = session;
  const fileId = taskSource()?.fileId;
  if (!current || !fileId || taskDraftBlocker(taskSource())) return;
  const answer = source.kind === 'answer', idea = source.kind === 'idea', release = source.kind === 'release';
  const purchase = source.kind === 'purchase';
  const stillSelected = () => current === session && Date.now() < current.until && !storageFault &&
    navigator.onLine && !networkChanged && selected() && !device.taskDraft &&
    (release || purchase || (idea ? device.notes?.some(note => note.id === source.fileId && note.name === source.name && note.section === 'ideas')
      : device.noteNames[source.fileId] === source.name)) && preferredFile(device, TASKS) === fileId;
  const saved = await run(async () => {
    feedback(purchase ? 'Сверяю покупку со списком дел…' : release ? 'Сверяем релиз со списком…' : idea ? 'Сверяем идею со списком…' : answer ? 'Сверяем ответ и список дел с Drive…' : 'Сверяем мысль и список дел с Drive…');
    const read = sessionRequest(current);
    const checked = (id, promise) => promise.catch(error => {
      if (current === session && error.access) applyReadError(id, error, true);
      throw error;
    });
    try {
      const [inbox, tasks] = await Promise.all([
        checked(source.fileId, markdownSnapshot(source.fileId, read, source.name)),
        checked(fileId, snapshot(fileId, read, TASKS))
      ]);
      if (!stillSelected()) { feedback('Источник изменился. Выбери текст снова.'); return; }
      let matches;
      if (release || idea || purchase) {
        if (purchase) {
          matches = parseShopping(inbox.content).rows.some(item => item.raw === source.row.raw);
          if (!matches) { feedback('Покупка изменилась. Обнови список.'); return; }
        } else if (release) {
          matches = parseRadar(inbox.content).visible.some(item => item.title === source.row.title &&
            item.link === source.row.link && item.type === source.row.type);
        } else matches = activeIdeas(inbox.content).includes(source.text);
        if (!matches) { feedback(release ? 'Релиз изменился. Обнови обзор.' : 'Идея изменилась. Обнови обзор.'); return; }
        if (noteList(tasks.content).some(group => group.items.some(row => row.text === text))) {
          feedback('Такое дело уже есть в To Do now. Сверь список перед добавлением.');
          return;
        }
      } else if (source.kind === 'receipt') matches = recordDelivery(inbox.content, source) === 'delivered';
      else {
        const record = buildHandoffHistory(inbox.meta.id, inbox.meta.name, inbox.content).records.find(item => item.op === source.op);
        matches = (answer ? savedAnswerText(readableNote(inbox.content), record) : record?.thoughtText) === source.text;
      }
      if (!matches) {
        if (device.activeId === source.fileId) { updateSources(inbox); show(inbox); }
        const message = answer ? 'Ответ изменился. Выдели фразу из новой версии.' :
          'Мысль изменилась или её запись неоднозначна. Открой свежую запись в заметке.';
        if (answer) $('handoff-task-phrase').open = true;
        status(message);
        feedback(message, true);
        return;
      }
      displayTaskList(tasks);
      if (!tasks.meta.capabilities?.canEdit) {
        feedback('Для добавления дела нужен доступ на редактирование.');
        return;
      }
      device.taskDraft = {fileId, text, op: null};
      if (!persist()) {
        delete device.taskDraft;
        feedback('Черновик не сохранился. Исходный текст остался в заметке.');
        return;
      }
      feedback('');
      taskEntry.message((answer ? 'Фраза перенесена' : 'Мысль перенесена') +
        ' в черновик дела. Проверь текст и нажми «Добавить дело».');
      return true;
    } catch (error) {
      if (current === session && selected()) feedback(errorMessage(error));
    }
  }, 'text-to-task');
  return saved && device.taskDraft?.fileId === fileId;
}
$('handoff-back').onclick = () => {
  if (!handoffAvailable()) return;
  closeHandoffReader();
  $('handoff-record').focus();
};
$('today-handoff').onclick = () => {
  if (!handoffAvailable()) return;
  closeHandoffReader();
  dashboard.navigate('#notes');
  $('handoff-filter').focus();
};
$('handoff-filter').onchange = () => {
  if (!handoffAvailable()) return;
  const filter = $('handoff-filter').value;
  const current = handoff.record;
  handoff.selectedOp = current && (filter === 'all' || current.resultState === filter) ? current.op : null;
  renderHandoffQueue();
  handoff.selectedOp = handoff.record?.op ?? null;
  controls();
};
$('handoff-next').onclick = () => {
  if (!handoffAvailable() || !handoff.next) return;
  if (handoff.filter !== 'all') $('handoff-filter').value = 'missing';
  handoff.selectedOp = handoff.next.op;
  renderHandoffQueue();
  controls();
  $('handoff-record').focus();
};
$('handoff-record').onchange = () => {
  if (!handoffAvailable()) return;
  selectHandoffRecord();
  handoff.selectedOp = handoff.record?.op ?? null;
  controls();
};
$('handoff-open').onclick = () => {
  if (!handoffAvailable() || !handoff.record?.command) return;
  if (!$('handoff-details').hidden) { closeHandoffDetails(); return; }
  $('handoff-details').hidden = false;
  $('handoff-open').setAttribute('aria-expanded', 'true');
  $('handoff-command').value = handoff.record.command;
  $('handoff-status').textContent = '';
  handoff.selectedOp = handoff.record.op;
  returnCheck = {fileId: handoff.fileId, op: handoff.record.op, phase: 'ready'};
};
function leaveHandoff() {
  if (returnCheck && !pickerWindow) returnCheck.phase = 'away';
}
function returnToHandoff() {
  if (!document.hidden && returnCheck?.phase === 'away') returnCheck.phase = 'due';
  checkOnReturn();
}
function checkOnReturn() {
  if (document.hidden || $('edit-task').open || busy || awaitingLogin || pickerWindow || resuming || storageFault ||
      !session || !navigator.onLine || Date.now() >= session.until) return;
  const check = returnCheck?.phase === 'due' && handoffAvailable() ? returnCheck : null;
  if (overviewDue) {
    overviewDue = false;
    if (hasOverviewSources()) {
      run(() => refreshOverview(check), 'overview');
      return;
    }
  }
  if (check) {
    check.phase = 'ready';
    run(() => refreshFiles([check.fileId], check), 'return');
  }
}
$('handoff-copy').onclick = async () => {
  if (!handoffAvailable() || !handoff.record?.command || $('handoff-details').hidden) return;
  const attempt = {};
  handoff.copyAttempt = attempt;
  let copied = false;
  try {
    await navigator.clipboard.writeText(handoff.record.command);
    copied = true;
  } catch { /* The visible text remains available when clipboard permission is missing. */ }
  if (!handoffAvailable() || handoff.copyAttempt !== attempt) return;
  if (copied) {
    $('handoff-status').textContent = 'Команда скопирована. Вставь её в чат с помощником.';
  } else {
    $('handoff-command').focus();
    $('handoff-command').select();
    $('handoff-status').textContent = 'Текст команды выделен. Скопируй его вручную через меню браузера или клавишами Ctrl+C (⌘C на Mac).';
  }
};
function clearPreview() {
  placeCapture(false);
  setHandoff(null);
  readAt = '';
  $('preview').textContent = 'Здесь появится текст из Drive.';
  $('fresh').textContent = 'Файл ещё не прочитан в этом подключении.';
  $('drive-link').hidden = true;
  $('drive-link').removeAttribute('href');
}
const planAccessMessage = 'Нет доступа к плану. Проверь аккаунт Google и снова выбери этот файл в разделе «Планы».';
function planLabel(plan) {
  if (!plan) return '';
  const duplicate = device.plans.some(other => other.id !== plan.id && other.name === plan.name);
  return duplicate ? plan.name + ' · ID ' + plan.id : plan.name;
}
function renderPlanCard(prefix, plan) {
  const card = planCards.get(plan?.id);
  $(prefix + '-source').textContent = planLabel(plan);
  const action = $(prefix + '-action');
  action.textContent = card?.action ?? '';
  action.hidden = !card?.action;
  const state = $(prefix + '-state');
  state.textContent = card?.message ?? (plan ? 'Подключи Google Drive, чтобы прочитать план.' : 'Выбери Markdown-файл проекта или поездки.');
  state.classList.toggle('error', Boolean(card?.error));
  const link = $(prefix + '-link');
  link.hidden = !card?.fresh;
  if (card?.fresh) link.href = 'https://drive.google.com/open?id=' + encodeURIComponent(plan.id);
  else link.removeAttribute('href');
}
function renderPlans() {
  renderPlanCard('plan', device.plan);
  $('plan-next').hidden = $('plan-action').hidden;
  const pinned = device.plans?.find(plan => plan.id === device.pinnedPlanId);
  renderPlanCard('today-plan', pinned);
  $('today-plan').hidden = !pinned;
  const isPinned = Boolean(pinned && pinned.id === device.plan?.id);
  $('plan-pin').hidden = !device.plan;
  $('plan-pin').setAttribute('aria-pressed', String(isPinned));
  $('plan-pin').textContent = isPinned ? 'Открепить от «Сегодня»' : 'Закрепить на экране «Сегодня»';
}
function listPlans() {
  const select = $('plan-select');
  select.replaceChildren();
  for (const plan of device.plans ?? []) select.add(new Option(planLabel(plan), plan.id));
  select.value = device.plan?.id ?? '';
  $('plan-list').hidden = select.options.length < 2;
  $('plan-pick').textContent = device.plan ? 'Добавить план' : 'Выбрать план';
  for (const id of planCards.keys()) {
    if (id !== device.plan?.id && id !== device.pinnedPlanId) planCards.delete(id);
  }
  renderPlans();
}
function clearPlans(message, error = false) {
  planReads.clear();
  planCards.clear();
  if (message) {
    for (const id of [device.plan?.id, device.pinnedPlanId].filter(Boolean)) planCards.set(id, {message, error});
  }
  renderPlans();
}
function setPlanCard(id, card) {
  if (!id || (id !== device.plan?.id && id !== device.pinnedPlanId)) return;
  planCards.set(id, card);
  renderPlans();
}
function showPlanResult(result) {
  if (networkChanged || !navigator.onLine || !session || Date.now() >= session.until) return;
  if (!device.plans?.some(plan => plan.id === result.meta.id && plan.name === result.meta.name)) return;
  const action = firstPlanAction(result.content);
  const message = (action ? '' : 'В плане нет незавершённых действий. ') + 'Прочитано из Drive · ' + new Date().toLocaleString('ru-RU');
  setPlanCard(result.meta.id, {action, message, fresh: true});
}
function planFailed(id, error) {
  attention.unavailable(id, error);
  if (error.access === 'file') {
    receipts.remove(id);
    deniedFileReads.add(id);
    if (id === device.readerId) reader.clear(errorMessage(error), true);
  }
  planReads.delete(id);
  setPlanCard(id, {message: error.access === 'file' ? planAccessMessage : errorMessage(error), error: true});
}
async function readPlan(id = device.plan?.id, picking = false, read = planSnapshot) {
  if (!id) return;
  const current = session;
  const attempt = {};
  planReads.set(id, attempt);
  const known = device.plans?.find(plan => plan.id === id);
  setPlanCard(id, {message: 'Читаем план из Drive…'});
  try {
    const result = await read(id, sessionRequest(current), picking ? undefined : known?.name);
    if (session !== current || planReads.get(id) !== attempt || deniedFileReads.has(id)) return;
    if (Date.now() >= current.until) { expire(); return; }
    if (networkChanged || !navigator.onLine) { clearPlans('Связь прервалась. Повтори чтение плана.', true); return; }
    if (picking) {
      const plan = {id, name: result.meta.name};
      const plans = known ? device.plans.map(item => item.id === id ? plan : item) : [...(device.plans ?? []), plan];
      if (!savePlanSelection(plan, plans)) return;
      $('setup').open = false;
    }
    showPlanResult(result);
    showReaderAndAttention(result);
    search.changed(result.meta);
    return true;
  } catch (error) {
    if (session !== current || planReads.get(id) !== attempt) return;
    if (error.access === 'expired' || error.access === 'consent') { fail(error); return; }
    if (error.access === 'file' && device.fileIds.includes(id)) applyReadError(id, error);
    else {
      planFailed(id, error);
      search.unavailable(id, error.access === 'file' ? planAccessMessage : errorMessage(error));
    }
    if (picking && device.plan?.id !== id) {
      const message = error.access === 'file' ? planAccessMessage : errorMessage(error);
      $('plan-state').textContent = message + (device.plan ? ' Сохранён прежний выбор плана.' : '');
      $('plan-state').classList.add('error');
    }
  } finally {
    if (planReads.get(id) === attempt) planReads.delete(id);
  }
}
function savePlanSelection(plan, plans) {
  const previous = device;
  device = {...device, plan, plans};
  if (!persist()) {
    device = previous;
    listPlans();
    return false;
  }
  listPlans();
  syncSearchFiles();
  return true;
}
function readPlans(ids) {
  return Promise.all([...new Set(ids.filter(Boolean))].map(id => readPlan(id)));
}
async function readReader(id = device.readerId, selecting = false, expectedName, section) {
  if (!id) return;
  const current = session, attempt = {};
  const known = sourcesFor(device).get(id);
  readerAttempt = attempt;
  reader.loading(id);
  const valid = () => current === session && readerAttempt === attempt &&
    (!known || sourcesFor(device).get(id)?.name === known.name);
  try {
    const result = await markdownSnapshot(id, sessionRequest(current), expectedName ?? (selecting ? undefined : known?.name));
    if (!valid() || deniedFileReads.has(id)) return;
    if (Date.now() >= current.until) { expire(); return; }
    if (!navigator.onLine || networkChanged) { reader.clear('Связь прервалась. Повтори чтение заметки.', true); return; }
    if (selecting) {
      if (section === 'shopping') parseShopping(result.content);
      const note = {id, name: result.meta.name};
      const notes = [...(device.notes ?? [])];
      const index = notes.findIndex(other => other.id === id);
      const role = section ?? notes[index]?.section;
      if (role) note.section = role;
      if (section && section !== 'projects') {
        for (const [i, other] of notes.entries()) {
          if (other.section === section) notes[i] = {id: other.id, name: other.name};
        }
      }
      if (index < 0) notes.push(note);
      else notes[index] = note;
      const previous = device;
      device = {...device, notes, readerId: id};
      if (!persist()) { device = previous; syncSearchFiles(); return; }
      syncSearchFiles();
      $('setup').open = false;
    }
    showReaderAndAttention(result);
    search.changed(result.meta);
    return true;
  } catch (error) {
    if (!valid()) return;
    if (error.access === 'expired' || error.access === 'consent') { fail(error); return; }
    applyReadError(id, error);
    const previous = sourcesFor(device).get(device.readerId);
    const failedSelection = selecting && id !== device.readerId;
    let message = errorMessage(error);
    if (failedSelection) {
      const label = expectedName || known?.name;
      message = (label ? 'Не удалось открыть «' + label + '». ' : 'Не удалось открыть выбранный файл. ') + message;
      if (previous) message += ' В списке осталась «' + previous.name + '». Нажми «Обновить заметку», чтобы прочитать её.';
    }
    reader.clear(message, true);
    $('reader-select').value = device.readerId ?? '';
  } finally {
    if (valid()) readerAttempt = null;
  }
}
function syncFields() {
  $('remember').checked = personal;
  $('key').value = device.pickerKey;
  $('project').value = device.project;
  $('setup').open = !device.pickerKey;
  $('thought').value = device.draft?.text ?? '';
}
function returningUser() {
  return Boolean(hasConnected || device.activeId || device.plan || device.readerId || device.notes?.length || device.loginHint);
}
function sourcesFor(device) {
  const files = new Map(device.fileIds.map(id => [id, {id, name: device.noteNames[id], note: true, plan: false}]));
  for (const {id, name} of device.plans ?? (device.plan ? [device.plan] : [])) {
    // Keep note validation for a file selected in both sections under the same name.
    files.set(id, {id, name, note: files.get(id)?.name === name, plan: true});
  }
  for (const {id, name} of device.notes ?? []) {
    if (files.get(id)?.name !== name) files.set(id, {id, name, note: false, plan: false});
  }
  return files;
}
function syncSearchFiles() {
  renderPinnedNotes();
  attention.setSources(device.notes ?? []);
  const files = [...sourcesFor(device).values()];
  search.setFiles(files);
  const chosen = files.find(file => file.id === device.readerId);
  const roleView = chosen?.note && chosen.id === preferredFile(device, TASKS) ? 'list' :
    chosen?.plan && chosen.id !== preferredFile(device, NOW) ? 'plan' : 'text';
  reader.setFiles(files, device.readerId, roleView);
  const select = $('source-select'), previous = select.value;
  select.replaceChildren(new Option('Выбери заметку или план', ''));
  for (const file of files) {
    const duplicate = files.some(other => other.id !== file.id && other.name === file.name);
    select.add(new Option(duplicate ? file.name + ' · ID ' + file.id : file.name, file.id));
  }
  select.value = files.some(file => file.id === previous) ? previous : '';
  $('source-manager').hidden = !files.length;
  sourceControls();
}
function sourceControls() {
  const id = $('source-select').value;
  const hasDraft = id && (id === device.draft?.fileId || id === device.taskDraft?.fileId || id === legacy?.fileId);
  const locked = Boolean(busy || awaitingLogin || pickerWindow || resuming || storageFault);
  $('source-select').disabled = locked;
  $('source-remove').disabled = locked || !id || Boolean(hasDraft);
  $('source-hint').textContent = hasDraft
    ? (id === device.taskDraft?.fileId ? 'К файлу привязан черновик дела. Сохрани его или очисти.' :
      'К файлу привязан черновик. Сначала сохрани мысль в Drive.')
    : 'Файл останется в Google Drive.';
}
function listFiles() {
  syncDaySources(device);
  syncSearchFiles();
  const select = $('known');
  select.replaceChildren();
  for (const id of device.fileIds) select.add(new Option(device.noteNames[id] + ' · ' + id, id));
  select.value = device.activeId ?? '';
  const name = device.noteNames[device.activeId];
  const readOnly = Boolean(name && !writableNote(name));
  $('first-pick').hidden = Boolean(device.activeId);
  $('known-files').hidden = device.fileIds.length < 2;
  $('file').textContent = device.activeId ? name + ' · ID ' + device.activeId : 'Файл ещё не выбран.';
  $('capture').hidden = readOnly;
  if (readOnly || !device.activeId) placeCapture(false);
  $('notes').classList.toggle('reading', readOnly);
  $('preview-title').textContent = name ? name + (readOnly ? ' · только чтение' : '') : 'Содержимое файла';
  $('target').textContent = name ? 'Запись в ' + name : 'Текст мысли';
}
function rememberFile(id, name) {
  if (!device.fileIds.includes(id)) device.fileIds.push(id);
  device.noteNames[id] = name;
}
function selectId(id, name) {
  if (device.activeId !== id) clearPreview();
  rememberFile(id, name);
  device.activeId = id;
  listFiles();
  return persist();
}
function captureId() {
  return device.noteNames[device.activeId] === INBOX ? device.activeId : preferredFile(device, INBOX);
}
let attentionSnapshot = null;
let savedAttention = null;
function renderAttentionEditor() {
  const opened = reader.opened();
  if (opened === attentionSnapshot) return;
  const details = $('reader-attention');
  if (opened?.meta.id !== attentionSnapshot?.meta.id) details.open = false;
  attentionSnapshot = opened;
  savedAttention = opened ? attentionDate(opened.content) : null;
  $('reader-attention-date').value = savedAttention?.day ?? '';
  $('reader-attention-current').textContent = savedAttention?.invalid ? 'Текущую дату не удалось распознать.' :
    savedAttention?.instant != null ? 'Точный срок: ' + new Date(savedAttention.instant).toLocaleString('ru-RU', {
      dateStyle: 'medium', timeStyle: 'long'
    }) : savedAttention?.day ? 'Сохранена календарная дата.' : 'Дата пока не задана.';
  $('reader-attention-clear').hidden = !savedAttention;
  $('reader-attention-status').textContent = '';
}
function updateAttentionButtons() {
  const opened = reader.opened();
  const input = $('reader-attention-date');
  const reason = cardWrites.has(opened?.meta.id) ? 'Сохраняю отметки…' :
    opened && !readerNote(opened.meta.id, opened.meta.name) ? 'Дата внимания доступна для файла, выбранного в «Моих заметках».' :
    opened?.meta.name === TEST_FILE ? 'Для даты внимания выбери обычную заметку Markdown.' :
    opened && !opened.meta.capabilities?.canEdit ? 'Для изменения даты нужен доступ на редактирование.' : '';
  const locked = busy || !session || Date.now() >= session.until || !navigator.onLine || storageFault || !opened || reason;
  input.disabled = Boolean(locked);
  $('reader-attention-save').disabled = Boolean(locked || !input.value || !input.validity.valid || input.value === savedAttention?.day);
  $('reader-attention-clear').disabled = Boolean(locked);
  $('reader-attention-hint').textContent = reason || (savedAttention?.instant != null ?
    'Сохранение календарной даты заменит точный срок.' : '');
}
function readerSelectionChanged() {
  $('reader-save-status').textContent = '';
  updateNotePin();
  renderAttentionEditor();
  updateAttentionButtons();
  updateViewSaveButton();
}
function updateViewSaveButton() {
  const selected = reader.selection();
  const locked = busy || !session || Date.now() >= session.until || !navigator.onLine || storageFault;
  const reason = cardWrites.has(selected?.fileId) ? 'Сохраняю отметки…' :
    selected && !readerNote(selected.fileId, selected.name) ? 'Вид этого источника можно переключать при чтении.' :
    selected?.name === TEST_FILE ? 'Для тестового шаблона доступно только временное переключение вида.' :
    selected && !selected.canEdit ? 'Для сохранения вида нужен доступ на редактирование.' : '';
  $('reader-save').disabled = Boolean(locked || !selected || reason);
  $('reader-save-hint').textContent = reason;
  $('reader-display').inert = busy === 'save-view' || busy === 'save-attention';
}
function controls() {
  updateAttentionButtons();
  updateViewSaveButton();
  const locked = Boolean(busy || awaitingLogin || pickerWindow || resuming);
  const editingLocked = locked && !['search', 'return', 'plan', 'reader', 'overview'].includes(busy);
  const connected = Boolean(session && Date.now() < session.until);
  document.body.toggleAttribute('data-drive', connected);
  $('calendar-help').hidden = connected;
  $('section-help').textContent = !navigator.onLine ? 'Нет сети. Восстанови соединение и повтори действие.' :
    !connected ? '' : storageFault ? 'Проверь настройки хранения на этом устройстве.' :
    locked ? 'Дождись завершения текущего действия.' :
    !pickerReady ? 'Для выбора файла нужен Google Picker. Если он не загрузился, обнови страницу.' : '';
  updateWelcome(connected, locked);
  const draft = device.draft;
  const canWrite = writableNote(device.noteNames[device.activeId]);
  $('today-handoff').disabled = $('handoff-filter').disabled = locked || !connected || !handoff;
  $('handoff-record').disabled = locked || !connected || !handoff?.records.length;
  $('handoff-next').disabled = locked || !connected || !handoff?.next;
  $('handoff-back').disabled = $('handoff-show-source').disabled = $('handoff-show-answer').disabled = locked || !connected;
  $('handoff-open').disabled = $('handoff-copy').disabled = locked || !connected || !handoff?.record?.command;
  $('remember').disabled = locked;
  $('account-option').hidden = !personal;
  $('remember-account').checked = personal && Boolean(device.loginHint);
  $('remember-account').disabled = !personal || locked || storageFault || (!device.loginHint && (!connected || !navigator.onLine));
  $('account-hint').textContent = !personal ? '' : device.loginHint ?
    device.loginHint + ' · Сними флажок, чтобы забыть адрес и в следующий раз выбрать аккаунт.' :
    busy === 'account' ? 'Получаю адрес аккаунта…' : connected ?
    'Браузер сохранит адрес почты и подскажет его Google при следующем входе.' :
    'Сначала подключи Drive, затем здесь можно запомнить адрес аккаунта.';
  $('key').disabled = $('project').disabled = locked;
  $('connect').disabled = locked || !client || connected;
  $('drive-until').textContent = connected ? 'Доступ до ' +
    new Date(session.until).toLocaleTimeString('ru-RU', {hour:'2-digit', minute:'2-digit'}) : '';
  $('connect').toggleAttribute('data-connected', connected);
  $('connect').textContent = awaitingLogin ? 'Ожидаем вход в Google…' : connected ? 'Google Drive подключён' :
    (returningUser() ? 'Подключиться снова' : 'Подключить Google Drive');
  $('disconnect').disabled = editingLocked || !session;
  $('forget').disabled = editingLocked;
  sourceControls();
  search.setControls(connected, locked);
  receipts.enable(connected && !locked && navigator.onLine);
  const canSendTask = connected && !locked && !storageFault && navigator.onLine;
  setTaskActionsEnabled(canSendTask);
  $('calendar-option').hidden = !personal;
  $('calendar-auto').checked = personal && device.calendarOnLogin === true;
  $('calendar-auto').disabled = !personal || locked || storageFault;
  schedule.controls(connected && !locked && navigator.onLine && Boolean(client));
  const taskFile = taskSource();
  taskEntry.update(taskFile, device.taskDraft, editingLocked, canSendTask);
  $('today-new-task').hidden = Boolean(device.taskDraft);
  $('today-new-task').disabled = !canSendTask || (taskFile ? !taskFile.canEdit : !pickerReady);
  updateTaskPhraseControls(taskFile, canSendTask);
  thoughtTransfer.update(connected, canSendTask);
  $('search-draft').hidden = !draft;
  $('search-draft').disabled = editingLocked;
  for (const shortcut of taskDraftShortcuts) {
    shortcut.hidden = !device.taskDraft;
    shortcut.disabled = editingLocked;
  }
  $('pick').disabled = locked || !connected || !pickerReady;
  $('plan-pick').disabled = $('pick').disabled || !navigator.onLine;
  $('agenda-pick').disabled = $('plan-pick').disabled;
  $('agenda-retry').disabled = locked || !connected || !navigator.onLine;
  $('reader-pick').disabled = $('plan-pick').disabled || storageFault;
  $('reader-select').disabled = $('reader-name-filter').disabled = locked || !connected || !navigator.onLine || storageFault;
  $('radar-pick').disabled = $('reader-pick').disabled;
  $('radar-refresh').disabled = $('reader-select').disabled || device.notes?.some(n => n.name === RADAR && cardWrites.has(n.id));
  dashboard.controls($('reader-pick').disabled, $('reader-select').disabled, busy === 'text-to-task' && connected && navigator.onLine && !storageFault);
  updateNotePin();
  $('today-pinned-notes').hidden = !connected || !$('today-note-links').childElementCount;
  for (const button of $('today-note-links').children) button.disabled = $('reader-select').disabled;
  $('today-plan-open').disabled = $('reader-select').disabled || !device.pinnedPlanId;
  for (const button of dayReaderButtons) {
    button.hidden = !preferredFile(device, button.dataset.dayReader);
    button.disabled = $('reader-select').disabled;
  }
  $('reader-refresh').hidden = !device.readerId;
  $('reader-refresh').disabled = locked || !connected || !navigator.onLine;
  $('plan-refresh').disabled = locked || !connected || !device.plan || !navigator.onLine;
  $('plan-select').disabled = $('plan-refresh').disabled;
  $('plan-pin').disabled = locked || !connected || (device.pinnedPlanId !== device.plan?.id && !planCards.get(device.plan?.id)?.fresh);
  for (const button of document.querySelectorAll('[data-day-pick]')) {
    button.disabled = $('pick').disabled;
    const menu = button.closest('.source-menu');
    const hasSource = Boolean(preferredFile(device, button.dataset.dayPick));
    if (menu.open && hasSource && !menu.hasAttribute('data-selected')) menu.open = false;
    if (!hasSource) menu.open = true;
    menu.toggleAttribute('data-selected', hasSource);
  }
  $('today-refresh').disabled = locked || !connected || !navigator.onLine || !hasOverviewSources();
  $('today-capture').disabled = locked || (!draft && (!connected || (!captureId() && !pickerReady)));
  $('today-capture').textContent = draft ? 'К черновику' : 'Записать мысль';
  $('known').disabled = locked || Boolean(draft) || !connected;
  $('refresh').disabled = locked || !connected || !device.activeId;
  $('thought').disabled = editingLocked || !canWrite || Boolean(draft?.op);
  $('save').disabled = locked || !connected || !canWrite || !draft?.text.trim() || draft.fileId !== device.activeId || !readAt;
  $('save').textContent = draft?.op ? 'Проверить и повторить' : 'Добавить в Drive';
  $('discard').disabled = locked || !draft;
  $('legacy').hidden = !legacy;
  $('recover').disabled = locked || Boolean(draft);
  $('device-hint').textContent = personal ?
    'В этом браузере сохраняются ограниченный ключ Picker, номер проекта, выбранные файлы и черновики мыслей и дел. При F5 My Day попробует восстановить доступ. Токен Google остаётся в памяти.' :
    'На общем компьютере оставь флажок снятым. Ключ, выбор файлов и черновики будут жить только в этой вкладке.';
  const where = personal && !storageFault ? 'Черновик сохранён на устройстве.' : 'Черновик в этой вкладке. Оставь её открытой.';
  $('draft').textContent = !draft ? 'Черновика нет.' : where + (draft.uncertain ?
    ' Доставка не подтверждена. Сверь мысль с вечерним разбором перед повтором.' : draft.op ?
    ' Отправка начата. Повтор сначала проверит метку записи в том же файле.' : ' Запись ещё не отправлена.');
}

function endSession() {
  cardWrites.clear();
  clearFound();
  schedule.reset();
  startRoute = null;
  receipts.remove();
  if (pickerWindow) { pickerWindow.setVisible(false); pickerWindow = null; }
  session?.abort.abort();
  session = null;
  refreshAfterBusy = false;
  hiddenSince = null;
  overviewDue = false;
  clearTimeout(expiryTimer);
  clearPreview();
  clearDay();
  clearPlans();
  readerAttempt = null;
  reader.reset();
  attention.clear();
  search.reset();
}
function expire() {
  endSession();
  status('Срок доступа Google истёк. Нажми «Подключиться снова».', true);
  controls();
}
async function request(url, options = {}) {
  const current = session;
  if (!current || Date.now() >= current.until) {
    expire();
    throw new Error('Требуется повторное подключение.');
  }
  // Ending a session aborts both the session and any search in progress.
  const lifetime = options.signal ?? current.abort.signal;
  const signal = AbortSignal.any && AbortSignal.timeout ?
    AbortSignal.any([lifetime, AbortSignal.timeout(30000)]) : lifetime;
  const response = await fetch(url, {...options, cache: 'no-store', signal,
    headers: {...options.headers, Authorization: 'Bearer ' + current.token}});
  if (!response.ok) {
    const operation = ['PATCH', 'PUT'].includes(options.method) ? 'запись' : url.includes('alt=media') ? 'чтение текста' : 'чтение сведений о файле';
    throw driveError(response.status, await response.json().catch(() => null), operation);
  }
  return response;
}
function sessionRequest(current, signal) {
  return (url, options) => {
    if (session !== current || signal?.aborted) throw new DOMException('Чтение отменено.', 'AbortError');
    return request(url, signal ? {...options, signal} : options);
  };
}
function show(result, confirmedOp = null) {
  if (readOnlyCaptureId === result.meta.id) return;
  const history = !networkChanged && navigator.onLine && session && Date.now() < session.until &&
    result.meta.id === device.activeId && writableNote(result.meta.name) && result.meta.capabilities?.canEdit ?
    buildHandoffHistory(result.meta.id, result.meta.name, result.content, confirmedOp) : null;
  const verified = history && (!confirmedOp || history.defaultOp === confirmedOp);
  const readable = readableNote(result.content);
  setHandoff(verified ? {...history, fileId: result.meta.id, version: result.meta.version, readable} : null, confirmedOp);
  $('preview').textContent = readable.text;
  readAt = new Date().toLocaleString('ru-RU');
  $('fresh').textContent = 'Прочитано из Drive · ' + readAt;
  $('drive-link').href = 'https://drive.google.com/open?id=' + encodeURIComponent(result.meta.id);
  $('drive-link').hidden = false;
}
async function readReceipt(receipt) {
  const {fileId, name} = receipt;
  const current = session;
  const retained = () => current && current === session && device.fileIds.includes(fileId) && device.noteNames[fileId] === name;
  if (!retained()) return;
  try {
    const result = await snapshot(fileId, sessionRequest(current), name, {viewOnly:true});
    if (!retained()) return;
    if (Date.now() >= current.until) { expire(); return; }
    if (!navigator.onLine) throw new Error('Нет сети. Подключись и снова открой запись.');
    return result;
  } catch (error) {
    if (!retained()) return;
    if (error.access) {
      applyReadError(fileId, error, true);
      controls();
    }
    throw new Error(errorMessage(error));
  }
}
function finishDraft(message, verified) {
  const draft = device.draft;
  device.draft = null;
  if (!persist()) {
    device.draft = draft;
    receipts.confirm('thought', verified, draft, false);
    status('Drive подтвердил запись. Не удалось очистить местный черновик.', true);
    return;
  }
  $('thought').value = '';
  receipts.confirm('thought', verified, draft, true);
  status(message);
}
function showRead(result, message, routine = false) {
  const draft = device.draft;
  const pending = draft?.op && draft.fileId === result.meta.id;
  const delivery = pending && recordDelivery(result.content, draft);
  const delivered = delivery === 'delivered';
  show(result, delivered ? draft.op : null);
  if (delivered) {
    finishDraft('Запись уже есть в ' + result.meta.name + '. Доставка подтверждена без дубля.', result);
    return;
  }
  if (pending) {
    if (delivery === 'conflict') {
      status(recordConflictMessage, true);
      return;
    }
    message += ' Черновик сохранён. Для отправки нажми «Проверить и повторить».';
  }
  if (!pending && routine) routineStatus(document.body.dataset.view === 'today' ? 'Получено актуальное содержимое заметки.' : message);
  else status(message);
}
function errorMessage(error) {
  return error instanceof TypeError || error.name === 'TimeoutError' ?
    'Не удалось связаться с Drive. Проверь интернет и повтори попытку.' : error.message || 'Не удалось выполнить операцию.';
}
function fail(error, sourceId) {
  setHandoff(null);
  if (error.access === 'expired' || error.access === 'consent') {
    endSession();
    if (error.access === 'consent') promptNext = 'consent';
  } else if (error.readOnly) {
    denyCapture(device.activeId);
  } else if (error.access === 'file') {
    planFailed(device.activeId, error);
    search.unavailable(device.activeId, errorMessage(error));
    clearPreview();
    promptNext = 'select_account';
  } else if (readAt) {
    $('fresh').textContent = 'Последнее чтение · ' + readAt + '. Данные могут быть устаревшими.';
  }
  status(errorMessage(error), true, sourceId ? [sourceId] : []);
}
async function run(action, operation = 'drive') {
  if (busy || awaitingLogin || pickerWindow) return;
  const current = session;
  networkChanged = false;
  deniedFileReads.clear();
  readOnlyCaptureId = null;
  busy = operation;
  controls();
  try { return await action(); }
  catch (error) { if (current === session) fail(error); }
  finally {
    busy = false;
    controls();
    if (refreshAfterBusy) {
      refreshAfterBusy = false;
      if (session && current === session) run(readOnConnect);
    } else checkOnReturn();
  }
}
function applyReadError(id, error, report = false, planChecked = false) {
  attention.unavailable(id, error);
  if (error.access === 'expired' || error.access === 'consent') { fail(error); return; }
  if (error.access === 'file' || planChecked) planFailed(id, error);
  if (error.access === 'file' && id === device.readerId) reader.clear(errorMessage(error), true);
  dayFileFailed(id, error, errorMessage(error));
  const planOnly = device.plans?.some(plan => plan.id === id) && !device.fileIds.includes(id);
  search.unavailable(id, planOnly && error.access === 'file' ? planAccessMessage : errorMessage(error));
  if (device.activeId === id) fail(error, id);
  else if (report) status(errorMessage(error), true, [id]);
}
function denyCapture(id) {
  if (id === device.activeId && writableNote(device.noteNames[id])) {
    // Another read of this ID in the same operation can still be in flight.
    readOnlyCaptureId = id;
    clearPreview();
  }
}
function showReaderAndAttention(result) {
  if (networkChanged || !navigator.onLine || !session || Date.now() >= session.until || deniedFileReads.has(result.meta.id)) return;
  readSucceeded(result.meta.id);
  if (result.meta.capabilities?.canEdit === false) denyCapture(result.meta.id);
  reader.show(result);
  attention.show(result);
}
function updateSources(result) {
  showReaderAndAttention(result);
  showDayFile(result);
  search.changed(result.meta);
}
async function refreshFiles(ids, check = null, read = snapshot) {
  const current = session;
  const fetchInSession = sessionRequest(current);
  return Promise.all([...new Set(ids.filter(Boolean))].map(async id => {
    try {
      readingTasks(id, true);
      const result = await read(id, fetchInSession, device.noteNames[id]);
      if (session !== current || !device.fileIds.includes(id) || deniedFileReads.has(id)) return;
      const checkThis = check?.fileId === id;
      if (checkThis && (returnCheck !== check || device.activeId !== id)) return;
      if (networkChanged || !navigator.onLine) {
        dayFileFailed(id, new TypeError(), 'Нет сети. После подключения обнови обзор.');
        return;
      }
      if (Date.now() >= current.until) { expire(); return; }
      updateSources(result);
      if (readOnlyCaptureId === id) return false;
      if (device.activeId === id) {
        const message = 'Получено актуальное содержимое ' + result.meta.name + '.';
        if (checkThis) {
          show(result);
          status(handoff?.record ? message : 'Выбранную запись больше не удаётся определить в ' + result.meta.name + '.');
        } else showRead(result, message, true);
      }
      return true;
    } catch (error) {
      if (session === current && device.fileIds.includes(id) && (check?.fileId !== id || returnCheck === check)) {
        applyReadError(id, error);
      }
    } finally {
      if (session === current) readingTasks(id, false);
    }
  }));
}
function dayIds() {
  return [preferredFile(device, NOW), preferredFile(device, TASKS)];
}
function hasOverviewSources() {
  return dayIds().some(Boolean) || Boolean(device.pinnedPlanId || device.notes?.length);
}
function readActive() {
  status('Читаем ' + device.noteNames[device.activeId] + ' из Drive…');
  return refreshFiles([device.activeId]);
}
function refreshAttention(excludedIds, failures) {
  const current = session;
  const read = async (id, name) => {
    try {
      const result = await markdownSnapshot(id, sessionRequest(current), name);
      if (!current || current !== session || Date.now() >= current.until || networkChanged || !navigator.onLine || deniedFileReads.has(id)) {
        throw new Error('Данные заметки устарели.');
      }
      readSucceeded(id);
      return result;
    } catch (error) {
      failures?.add(id);
      if (current === session && error.access === 'file') applyReadError(id, error);
      throw error;
    }
  };
  // A pending writer already refreshes this file, including its attention date.
  return attention.refresh([...excludedIds, ...cardWrites.keys()], read);
}
function readOnConnect() {
  const current = session;
  routineStatus('Читаем выбранные заметки из Drive…');
  const refreshed = [device.activeId, ...dayIds()];
  const plans = [device.plan?.id, device.pinnedPlanId];
  return Promise.all([refreshFiles(refreshed), readPlans(plans), readReader(),
    refreshAttention([...refreshed, ...plans, device.readerId])]).then(() => {
      if (session === current && !device.activeId && $('status').dataset.routine) routineStatus();
    });
}
function connected(response) {
  if (!awaitingLogin) return;
  const calendarRequested = awaitingLogin === 'both' && personal && device.calendarOnLogin;
  awaitingLogin = false;
  if (response.error || !response.access_token || !google.accounts.oauth2.hasGrantedAllScopes(response, SCOPE)) {
    endSession();
    promptNext = 'consent';
    status('Google не выдал доступ к файлам. Нажми кнопку подключения и подтверди разрешение My Day.', true);
    controls();
    return;
  }
  endSession();
  const lifetime = Number(response.expires_in) * 1000;
  if (!Number.isFinite(lifetime) || lifetime <= 0) { expire(); return; }
  const usable = lifetime - Math.min(15000, lifetime / 10);
  if (personal && !device.connectionEpoch) {
    device.connectionEpoch = crypto.randomUUID();
    persist();
  }
  startSession(response.access_token, Date.now() + usable);
  if (calendarRequested) {
    if (google.accounts.oauth2.hasGrantedAllScopes(response, schedule.scope)) {
      schedule.resume({token:session.token, until:session.until});
    } else {
      schedule.reset('События не загружены. Подключи календарь отдельно.');
    }
  }
}
function startSession(token, until) {
  session = {token, until, abort: new AbortController()};
  hasConnected = true;
  expiryTimer = setTimeout(expire, until - Date.now());
  controls();
  status('');
  if (loginReturn && document.body.dataset.view === 'connection') dashboard.navigate(loginReturn, true);
  if (device.activeId || device.plan || device.readerId || hasOverviewSources()) run(readOnConnect, device.activeId ? 'drive' : 'plan');
  else if (['ideas','projects','week','radar','shopping','today','library','notes','search'].includes(document.body.dataset.view)) {
    routineStatus();
  }
  else if (firstVisit()) {
    status('Google Drive подключён.');
    $('welcome-title').focus();
  }
  else if (validPickerKey($('key').value.trim())) {
    status('Google Drive подключён. Нажми «Выбрать файл», чтобы открыть заметку.');
    if (pickerReady && $('pick').getClientRects().length) $('pick').focus();
  } else {
    showFirstSettings(true);
    if (document.body.dataset.view !== 'full') dashboard.navigate('#connection');
    $('setup').open = true;
    status('Google Drive подключён. Введи ограниченный ключ Picker и нажми «Выбрать файл».');
    $('key').focus();
  }
}
function loadScript(src, ready, failed) {
  const script = document.createElement('script');
  script.src = src;
  script.onload = () => { try { ready(); } catch { failed(); } };
  script.onerror = failed;
  document.head.append(script);
}
function initAuth() {
  client = google.accounts.oauth2.initTokenClient({client_id: CLIENT, scope: SCOPE, include_granted_scopes: false,
    callback: connected, error_callback: error => {
      if (!awaitingLogin) return;
      awaitingLogin = false;
      status(error?.type === 'popup_closed' ? 'Окно входа закрыто. Нажми кнопку подключения ещё раз.' :
        'Окно входа не открылось. Разреши всплывающее окно для My Day и нажми кнопку подключения.', true);
      controls();
    }});
  if (!session && !resuming) connectionHint();
  controls();
}
function pickerFailed() {
  $('picker-error').textContent = 'Picker не загрузился. Для выбора нового файла проверь интернет и обнови страницу.';
  $('picker-error').hidden = false;
  $('welcome-picker-error').textContent = $('picker-error').textContent;
  $('welcome-picker-error').hidden = false;
}
$('connect').onclick = () => {
  if (session && Date.now() >= session.until) expire();
  if (!client || resuming || busy || awaitingLogin || pickerWindow || session) return;
  const withCalendar = personal && device.calendarOnLogin && !storageFault;
  awaitingLogin = withCalendar ? 'both' : 'drive';
  status('Заверши вход в окне Google.');
  controls();
  const prompt = promptNext ?? (personal && !storageFault && returningUser() ? '' : 'select_account');
  promptNext = null;
  const scope = withCalendar ? SCOPE + ' ' + schedule.scope : SCOPE;
  const options = {prompt, scope, include_granted_scopes:false};
  if (personal && !storageFault && device.loginHint && prompt !== 'select_account') options.login_hint = device.loginHint;
  try { client.requestAccessToken(options); }
  catch (error) { awaitingLogin = false; fail(error); controls(); }
};
function resetTab() {
  browseAll = false;
  showFirstSettings(false);
  readerReturn.clear();
  awaitingLogin = false;
  endSession();
  device = newDevice();
  listPlans();
  personal = false;
  hasConnected = false;
  promptNext = 'select_account';
  syncFields();
  listFiles();
}
$('disconnect').onclick = () => {
  if (!personal && (device.draft || device.taskDraft) && !confirm('Отключиться и удалить черновики этой вкладки?')) return;
  if (personal) {
    endSession();
    promptNext = 'select_account';
    delete device.loginHint;
    device.connectionEpoch = crypto.randomUUID();
    persist();
  }
  else resetTab();
  status(personal ? 'Отключено. Настройки и черновик доступны на этом устройстве.' : 'Отключено. Данные этого сеанса очищены.');
  controls();
};
$('remember-account').onchange = () => {
  if (!personal || storageFault) return;
  if (!$('remember-account').checked) {
    const previous = device.loginHint;
    delete device.loginHint;
    if (!persist()) device.loginHint = previous;
    else promptNext = 'select_account';
    controls();
    return;
  }
  // The address only guides Google's account chooser. It never grants access.
  run(async () => {
    const current = session;
    if (!current) return;
    let address;
    try {
      const response = await request('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)');
      address = (await response.json()).user?.emailAddress;
    } catch (error) {
      if (error.access === 'expired' || error.access === 'consent') throw error;
    }
    if (session !== current || !personal || storageFault || Date.now() >= current.until) return;
    if (!validLoginHint(address)) throw new Error('Не удалось узнать адрес аккаунта. Можно продолжить без быстрого входа.');
    device.loginHint = address;
    if (!persist()) delete device.loginHint;
    else promptNext = null;
  }, 'account');
};
function rememberCalendar(enabled) {
  if (!personal || Boolean(device.calendarOnLogin) === enabled) return;
  const previous = device;
  device = {...device, calendarOnLogin:enabled};
  if (!persist()) device = previous;
  controls();
}
$('calendar-auto').onchange = () => rememberCalendar($('calendar-auto').checked);
$('calendar-off').addEventListener('click', () => rememberCalendar(false));
$('remember').onchange = () => {
  if ($('remember').checked) {
    personal = true;
    device.connectionEpoch = crypto.randomUUID();
    prepareReload();
    if (!persist()) personal = false;
    else if (canRestoreLegacy()) recoverLegacy();
  } else {
    try {
      localStorage.removeItem(DEVICE_KEY);
      stored = null;
      delete device.calendarOnLogin;
      delete device.loginHint;
      personal = false;
      storageWarning();
      status('Локальная копия удалена. До закрытия вкладки можно продолжать работу.');
    } catch { storageWarning('Браузер не дал удалить настройки. Проверь разрешение на хранение данных сайта.'); }
  }
  $('remember').checked = personal;
  controls();
};
$('forget').onclick = () => {
  if ((device.draft || device.taskDraft || legacy) && !confirm('Забыть настройки и удалить местные черновики? Записанное в Drive сохранится.')) return;
  try {
    localStorage.removeItem(LEGACY_DRAFT);
    localStorage.removeItem(DEVICE_KEY);
    stored = legacy = null;
    storageWarning();
    resetTab();
    status('Настройки, выбранные файлы и черновик забыты. Google Drive отключён.');
  } catch {
    resetTab();
    storageWarning('Браузер не подтвердил удаление. Очисти данные сайта в настройках браузера.');
  }
  controls();
};
function canRestoreLegacy() {
  return legacy && !device.draft && (!device.activeId || device.activeId === legacy.fileId)
    && (!device.noteNames[legacy.fileId] || device.noteNames[legacy.fileId] === TEST_FILE);
}
function recoverLegacy() {
  if (!legacy || device.draft) return;
  if (device.noteNames[legacy.fileId] && device.noteNames[legacy.fileId] !== TEST_FILE) {
    status('Для старого черновика нужен исходный My-Day-test.md.', true);
    return;
  }
  device.draft = legacy;
  $('thought').value = legacy.text;
  if (selectId(legacy.fileId, TEST_FILE)) {
    try { localStorage.removeItem(LEGACY_DRAFT); legacy = null; }
    catch { storageWarning('Браузер не дал удалить старую копию черновика.'); }
  }
  status(session ? 'Проверяем прежний черновик в Drive…' : 'Черновик восстановлен. Нажми «Подключиться снова».');
  controls();
  if (session) run(readActive);
}
$('recover').onclick = recoverLegacy;
for (const field of ['key', 'project']) $(field).oninput = () => {
  const value = $(field).value.trim();
  if (field === 'key') device.pickerKey = validPickerKey(value) ? value : '';
  if (field === 'project' && validProject(value)) device.project = value;
  persist();
  controls();
};
function chooseFile(expectedName, purpose = 'note') {
  if (!session || !pickerReady || busy || awaitingLogin || pickerWindow) return;
  if (Date.now() >= session.until) { expire(); return; }
  if (!validPickerKey($('key').value.trim()) || !validProject($('project').value.trim())) {
    showFirstSettings(true);
    dashboard.navigate('#connection');
    $('setup').open = true;
    status(startRoute ? 'Введи ключ Google Picker и номер проекта, затем нажми «Продолжить выбор файла».' :
      'Для выбора файла введи ограниченный ключ Google Picker (AIza…) и числовой номер проекта.', true);
    controls();
    $(validPickerKey($('key').value.trim()) ? 'project' : 'key').focus();
    return;
  }
  startRoute = null;
  try {
    const current = session;
    const view = new google.picker.DocsView(google.picker.ViewId.DOCS).setIncludeFolders(true)
      .setSelectFolderEnabled(false).setMode(google.picker.DocsViewMode.LIST);
    if (expectedName) view.setQuery(expectedName);
    pickerWindow = new google.picker.PickerBuilder().addView(view).setOAuthToken(current.token)
      .setDeveloperKey($('key').value.trim()).setAppId($('project').value.trim()).setOrigin(location.origin).setCallback(data => {
        const action = data[google.picker.Response.ACTION];
        if (action !== google.picker.Action.CANCEL && action !== google.picker.Action.PICKED) return;
        if (current !== session) return;
        pickerWindow = null;
        controls();
        if (action === google.picker.Action.CANCEL) return;
        const id = data[google.picker.Response.DOCUMENTS]?.[0]?.[google.picker.Document.ID];
        if (!validId(id)) { status('Google не вернул ID файла.', true); return; }
        if (['projects', 'review', 'ideas', 'shopping'].includes(purpose)) {
          readerReturn.clear();
          run(async () => {
            const ok = await readReader(id, true, expectedName, purpose);
            if (current === session) dashboard.feedback(purpose, ok ? '' : $('reader-state').textContent);
          }, 'reader');
          return;
        }
        if (purpose === 'reader') { readerReturn.clear(); run(() => readReader(id, true), 'reader'); return; }
        if (purpose === 'plan') { run(() => readPlan(id, true), 'plan'); return; }
        const forDay = expectedName === NOW || expectedName === TASKS;
        if (!forDay && device.draft && device.draft.fileId !== id) {
          status('Черновик привязан к другому файлу. Выбери исходный файл или сначала очисти черновик.', true);
          return;
        }
        run(async () => {
          const wasKnown = sourcesFor(device).has(id);
          const selectionCurrent = () => session === current && (!wasKnown || sourcesFor(device).has(id));
          const pinned = device.noteNames[id];
          if (expectedName && pinned && expectedName !== pinned) {
            status('Выбери ' + expectedName + '. Этот файл уже выбран как ' + pinned + '.', true);
            return;
          }
          let result;
          try { result = await snapshot(id, sessionRequest(current), expectedName || pinned); }
          catch (error) {
            if (selectionCurrent()) applyReadError(id, error, true);
            return;
          }
          if (!selectionCurrent()) return;
          const name = result.meta.name;
          if (name === TASKS && device.taskDraft && device.taskDraft.fileId !== id) {
            status('Черновик дела привязан к прежнему списку. Сохрани его или очисти перед сменой источника.', true);
            return;
          }
          if (name !== TEST_FILE) device.preferredIds[name] = id;
          if (forDay && device.activeId && device.activeId !== id) {
            rememberFile(id, name);
            listFiles();
            persist();
            routineStatus(name + ' — источник обзора «Сегодня».');
          } else {
            selectId(id, name);
            showRead(result, name + ' — файл прочитан из Drive.');
          }
          updateSources(result);
          $('setup').open = false;
          return true;
        }).then(selected => {
          if (selected && !expectedName && session === current && document.body.dataset.view !== 'full') dashboard.navigate('#notes');
          if (selected && expectedName === INBOX && session === current && device.activeId === id && readAt) openTodayCapture();
          if (selected && expectedName === TASKS && session === current && preferredFile(device, TASKS) === id) {
            if (purpose === 'new-task' && taskSource()?.canEdit) openTaskDraft();
            else if (purpose === 'start-list' || purpose === 'new-task') {
              dashboard.navigate('#today');
              $('today-tasks').querySelector('h3').focus();
            }
          }
        });
      }).build();
    controls();
    pickerWindow.setVisible(true);
  } catch (error) { pickerWindow = null; fail(error); controls(); }
}
$('source-select').onchange = sourceControls;
$('source-remove').onclick = () => {
  const id = $('source-select').value;
  if ($('source-remove').disabled || !sourcesFor(device).has(id)) return;
  const previous = device;
  const label = $('source-select').selectedOptions[0].text;
  device = withoutSource(device, id);
  if (!persist()) {
    device = previous;
    controls();
    return;
  }
  syncSelection(previous);
  status(label + ' убран из списка источников My Day.');
  controls();
};
$('pick').onclick = () => chooseFile();
// One file, one writer. Each following mark starts from the previous verified bytes.
async function changeCard({id, snapshot, row}, mark) {
  const current = session;
  const shopping = snapshot.meta.name === SHOPPING;
  const name = shopping ? SHOPPING : RADAR;
  const key = mark === 'add' ? row.category + ':' + row.title : row.lineIndex;
  const selected = () => current && session === current && !storageFault && navigator.onLine &&
    device.notes?.some(note => note.id === id && note.name === name && note.section === (shopping ? 'shopping' : 'projects'));
  if (!selected() || dashboard.snapshot(id) !== snapshot) return;
  const message = $(shopping && mark !== 'add' ? 'shopping-status' : 'radar-status');
  const active = cardWrites.get(id);
  if (active) {
    if (active.snapshot.meta.version !== snapshot.meta.version) {
      message.textContent = 'Список обновляется. Дождись сохранения и выбери снова.';
      return;
    }
    active.jobs.set(key, {row, mark, message});
    dashboard.pending(active.jobs.keys(), shopping);
    return;
  }
  const queue = {snapshot, jobs:new Map([[key, {row, mark, message}]])};
  cardWrites.set(id, queue);
  const send = sessionRequest(current);
  const request = (url, options) => {
    if (queue !== cardWrites.get(id) || !selected() || !dashboard.snapshot(id) || deniedFileReads.has(id)) {
      throw new Error('Источник или соединение изменились. Обнови обзор.');
    }
    return send(url, options);
  };
  try {
    controls();
    for (const [line, job] of queue.jobs) {
      dashboard.pending(queue.jobs.keys(), shopping);
      job.message.textContent = shopping ? 'Сохраняю в списке покупок…' : 'Сохраняю отметки…';
      const result = shopping ? await saveShopping(queue.snapshot, job, request) :
        await markRelease(queue.snapshot, job.row, job.mark, request);
      if (queue !== cardWrites.get(id) || !selected()) return;
      queue.jobs.delete(line);
      queue.snapshot = result;
      updateSources(result);
      job.message.textContent = shopping ? (job.mark === 'add' ? 'Добавлено в «Покупки». Заказ не оформлен.' :
        'Сохранено · ' + stages.get(job.mark)) : job.mark === WISH ? 'Добавлено в «Хотелки».' :
        !job.mark && job.row.mark === WISH ? 'Убрано из хотелок.' :
        job.mark ? 'Скрыто. Вернуть можно в списке «Скрытые».' : 'Релиз снова в подборке.';
    }
  } catch (error) {
    if (queue !== cardWrites.get(id) || !selected()) return;
    if (error.current) updateSources(error.current);
    if (error.access) applyReadError(id, error, true);
    if (current === session) {
      const reason = error.uncertain ? 'Не удалось подтвердить отметку. Обнови обзор, чтобы сверить её с Drive.' : errorMessage(error);
      for (const job of queue.jobs.values()) job.message.textContent = reason + (queue.jobs.size > 1 ? ' Остальные отметки не отправлены.' : '');
    }
  } finally {
    if (queue === cardWrites.get(id)) {
      cardWrites.delete(id);
      dashboard.pending([], shopping);
      controls();
    }
  }
}
$('radar-refresh').onclick = () => {
  const notes = device.notes?.filter(note => note.section === 'projects' && note.name === RADAR);
  if (notes?.length !== 1 || cardWrites.has(notes[0].id)) return;
  run(async () => {
    const current = session, id = notes[0].id;
    $('radar-status').textContent = 'Читаю подборку из Drive…';
    try {
      const result = await markdownSnapshot(id, sessionRequest(current), RADAR);
      if (current === session && !networkChanged && navigator.onLine && Date.now() < current.until) {
        updateSources(result);
        $('radar-status').textContent = 'Подборка обновлена.';
      }
    } catch (error) {
      if (current === session) applyReadError(id, error, true);
    }
  }, 'reader');
};
$('radar-pick').onclick = () => chooseFile(RADAR, 'projects');
$('reader-pick').onclick = () => chooseFile(undefined, 'reader');
$('reader-select').onchange = () => {
  const id = $('reader-select').value;
  if (id) {
    readerReturn.clear();
    run(() => readReader(id, true, sourcesFor(device).get(id)?.name), 'reader');
  }
  else $('reader-select').value = device.readerId ?? '';
};
$('reader-refresh').onclick = () => run(() => readReader(), 'reader');
function readerNote(id, name) {
  return device.notes?.some(note => note.id === id && note.name === name);
}
function updateNotePin() {
  const button = $('reader-pin-note');
  const meta = reader.opened()?.meta;
  button.hidden = !meta || meta.id !== device.readerId || !readerNote(meta.id, meta.name);
  button.disabled = button.hidden || $('reader-select').disabled;
  button.textContent = device.pinnedNoteIds.includes(meta?.id) ? 'Убрать с «Сегодня»' : 'Закрепить на «Сегодня»';
}
function renderPinnedNotes() {
  const links = $('today-note-links');
  const notes = new Map((device.notes ?? []).map(note => [note.id, note]));
  const existing = new Map(Array.from(links.children, button => [button.dataset.noteId, button]));
  let position = 0;
  for (const id of device.pinnedNoteIds) {
    const note = notes.get(id);
    if (!note) continue;
    let button = existing.get(id);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.dataset.noteId = id;
      button.onclick = () => openContextReader(device.notes.find(item => item.id === id),
        () => $('today-note-links').querySelector('[data-note-id="' + CSS.escape(id) + '"]'));
    }
    const duplicate = device.notes.some(other => other.id !== id && other.name === note.name);
    button.textContent = duplicate ? note.name + ' · ID ' + id : note.name;
    if (links.children[position] !== button) links.insertBefore(button, links.children[position] ?? null);
    existing.delete(id);
    position++;
  }
  for (const button of existing.values()) button.remove();
}
$('reader-pin-note').onclick = () => {
  const button = $('reader-pin-note');
  if (button.hidden || button.disabled) return;
  const id = reader.opened().meta.id;
  const previous = device;
  const pins = device.pinnedNoteIds;
  device = {...device, pinnedNoteIds: pins.includes(id) ? pins.filter(pin => pin !== id) : [...pins, id]};
  if (!persist()) device = previous;
  renderPinnedNotes();
  controls();
};
function openContextReader(source, origin, fromSearch = false) {
  if (!source || $('reader-select').disabled) return;
  const page = document.body.dataset.view;
  const returns = {ideas:'К идеям', projects:'К проектам', radar:'К радару', shopping:'К покупкам', week:'К планам'};
  readerBackHash = fromSearch ? '#search' : Object.hasOwn(returns, page) ? '#' + page : '#today';
  $('reader-back').textContent = fromSearch ? 'К результату поиска' : returns[page] ?? 'К дню';
  readerReturn.remember(origin, $(fromSearch ? 'search-query' : 'today-title'));
  dashboard.navigate('#note-reader');
  const title = $('reader-title');
  title.focus({preventScroll: true});
  title.scrollIntoView({block: 'start'});
  // Only the reader selection changes. Existing source roles and drafts stay bound to their files.
  if (device.readerId !== source.id) {
    const previous = device;
    device = {...device, readerId: source.id};
    if (!persist()) {
      device = previous;
      reader.clear('Не удалось сохранить выбор файла. Проверь настройки подключения.', true);
      return;
    }
    syncSearchFiles();
  }
  return run(() => readReader(source.id, false, source.name), 'reader');
}
$('coddy-waiting').onclick = async ({currentTarget: button}) => {
  const id = button.dataset.noteId;
  const note = device.notes?.find(item => item.id === id);
  const opened = await openContextReader(note, () => button.dataset.noteId === id ? button : null);
  if (!opened || reader.opened()?.meta.id !== id || document.activeElement !== $('reader-title') ||
      $('reader-back').hidden || location.hash !== '#note-reader') return;
  const content = $('reader-content');
  content.scrollTop = 0;
  content.focus({preventScroll:true});
  content.scrollIntoView({block:'center'});
};
$('today-plan-open').onclick = () => {
  const id = device.pinnedPlanId;
  openContextReader(device.plans?.find(plan => plan.id === id),
    () => device.pinnedPlanId === id ? $('today-plan-open') : null);
};
for (const button of dayReaderButtons) {
  button.onclick = () => {
    const name = button.dataset.dayReader;
    const id = preferredFile(device, name);
    if (id) openContextReader({id, name}, () => preferredFile(device, name) === id ? button : null);
  };
}
async function openAttentionNote(id, reschedule = false) {
  const attribute = reschedule ? 'data-reschedule-id' : 'data-file-id';
  const opened = await openContextReader(device.notes?.find(note => note.id === id),
    () => $('today-attention').querySelector('button[' + attribute + '="' + CSS.escape(id) + '"]'));
  if (!reschedule || !opened || reader.opened()?.meta.id !== id || document.activeElement !== $('reader-title') ||
      $('reader-back').hidden || location.hash !== '#note-reader') return;
  const editor = $('reader-attention');
  const input = $('reader-attention-date');
  editor.open = true;
  (input.disabled ? editor.querySelector('summary') : input).focus();
}
async function openSearchReader(match) {
  const source = sourcesFor(device).get(match.id);
  if (source?.name !== match.name) return;
  const opened = await openContextReader(source, match.origin, true);
  const file = reader.opened();
  if (!opened || file?.meta.id !== match.id || $('reader-back').hidden || readerBackHash !== '#search' ||
      location.hash !== '#note-reader' || document.activeElement !== $('reader-title')) return;
  reader.findText(match.query, file.meta.version === match.version ? match.offset : null);
}
function saveNoteProperty(selected, operation, resultLine, write, messageForResult) {
  const current = session;
  const matches = () => session === current && !storageFault && navigator.onLine && !networkChanged &&
    device.readerId === selected.fileId && readerNote(selected.fileId, selected.name);
  run(async () => {
    const setMessage = (message, error = false) => {
      resultLine.textContent = message;
      resultLine.classList.toggle('error', error);
    };
    const fetchInSession = sessionRequest(current);
    const guarded = (url, options) => {
      if (!matches() || Date.now() >= current.until || (personal && localStorage.getItem(DEVICE_KEY) !== stored)) {
        throw new Error('Выбор заметки или подключение изменились. Открой заметку ещё раз.');
      }
      return fetchInSession(url, options);
    };
    setMessage('Сверяем с Drive…');
    try {
      const {verified, already} = await write(selected, guarded);
      if (!matches()) return;
      updateSources(verified);
      showPlanResult(verified);
      if (device.activeId === verified.meta.id) show(verified);
      setMessage(messageForResult(already));
    } catch (error) {
      if (!matches()) return;
      if (error.access === 'expired' || error.access === 'consent') { fail(error); return; }
      if (error.reselect && operation === 'save-view') reader.reset();
      if (error.current) updateSources(error.current);
      if (error.access) applyReadError(selected.fileId, error, true);
      const message = errorMessage(error) + (error.uncertain ? ' Проверь файл в Drive или повтори сверку.' : '');
      setMessage(message, true);
      if ($('reader-display').hidden) status(message, true);
    }
  }, operation);
}
$('reader-save').onclick = () => {
  if ($('reader-save').disabled) return;
  saveNoteProperty(reader.selection(), 'save-view', $('reader-save-status'), saveView, already =>
    already ? 'Этот вид уже сохранён в заметке.' : 'Вид сохранён в заметке и подтверждён чтением из Drive.');
};
function changeAttentionDate(date) {
  const {meta} = reader.opened();
  saveNoteProperty({fileId:meta.id, name:meta.name, version:meta.version, date}, 'save-attention',
    $('reader-attention-status'), saveAttention, already => {
      if (date === null) return already ? 'В заметке уже нет даты внимания.' : 'Дата снята.';
      return already ? 'Эта дата уже сохранена в заметке.' : 'Дата сохранена в заметке.';
    });
}
$('reader-attention-date').oninput = updateAttentionButtons;
$('reader-attention-save').onclick = () => {
  if (!$('reader-attention-save').disabled) changeAttentionDate($('reader-attention-date').value);
};
$('reader-attention-clear').onclick = () => {
  if (!$('reader-attention-clear').disabled) changeAttentionDate(null);
};
$('plan-pick').onclick = () => chooseFile(undefined, 'plan');
$('plan-refresh').onclick = () => run(() => readPlan(), 'plan');
$('plan-select').onchange = () => run(async () => {
  const plan = device.plans?.find(item => item.id === $('plan-select').value);
  if (plan && savePlanSelection(plan, device.plans)) await readPlan(plan.id);
}, 'plan');
$('plan-pin').onclick = () => {
  if ($('plan-pin').disabled || !device.plan) return;
  const previous = device;
  device = {...device};
  if (device.pinnedPlanId === device.plan.id) delete device.pinnedPlanId;
  else device.pinnedPlanId = device.plan.id;
  if (!persist()) device = previous;
  listPlans();
  controls();
};
for (const button of document.querySelectorAll('[data-day-pick]')) {
  button.onclick = () => chooseFile(button.dataset.dayPick);
}
$('agenda-pick').onclick = () => chooseFile(TASKS);
$('agenda-retry').onclick = () => run(() => refreshFiles([preferredFile(device, TASKS)]), 'overview');
async function refreshOverview(check = null) {
  schedule.refresh();
  const current = session;
  overviewDue = false;
  if (check) check.phase = 'ready';
  status('Обновляем обзор из Drive…');
  const days = dayIds();
  const files = [...days, check?.fileId].filter(Boolean);
  const pinned = device.pinnedPlanId;
  // A file selected in two roles is still one Drive snapshot.
  const shared = new Map();
  const readFile = (id, request, name) => {
    const result = snapshot(id, request, name);
    if (id === pinned) shared.set(id, result);
    return result;
  };
  const failures = new Set();
  const [refreshed, planOK, datesOK] = await Promise.all([
    refreshFiles(files, check, readFile),
    pinned ? readPlan(pinned, false, (...args) => shared.get(pinned) ?? planSnapshot(...args)) : true,
    refreshAttention([...files, pinned], failures)
  ]);
  if (!current || current !== session || refreshAfterBusy || storageFault) return;
  if (Date.now() >= current.until) { expire(); return; }
  if ($('status').classList.contains('error')) return;
  if (networkChanged || !navigator.onLine || !planOK || !datesOK || refreshed.some(ok => !ok)) {
    if (!planOK) failures.add(pinned);
    [...new Set(files)].forEach((id, i) => { if (!refreshed[i]) failures.add(id); });
    status('Не удалось обновить весь обзор. Проверь состояние источников ниже.', true, failures);
  } else {
    routineStatus('Обзор обновлён из Drive.');
  }
}
$('today-refresh').onclick = () => run(() => refreshOverview(
  returnCheck?.phase === 'due' && returnCheck.fileId === device.activeId ? returnCheck : null
), 'overview');
function editTaskDraft(text, due) {
  const source = taskSource();
  const previous = device.taskDraft;
  const fileId = previous?.fileId ?? source?.fileId;
  if (!fileId || previous?.op) return;
  if (text) device.taskDraft = {fileId, text, op: null, ...(due && {due})};
  else delete device.taskDraft;
  persist();
  controls();
}
function discardTaskDraft() {
  const previous = device.taskDraft;
  if (!previous || !confirm('Удалить черновик дела? Уже добавленное дело останется в Drive.')) return;
  delete device.taskDraft;
  if (!persist()) device.taskDraft = previous;
  else taskEntry.message();
  controls();
}
function displayTaskList(result) {
  updateSources(result);
  if (device.activeId === result.meta.id) show(result);
  showPlanResult(result);
}
function submitTask(place) {
  // Capture the selected section before a date change can rebuild its menu.
  const shown = taskSource();
  updateDayDate();
  const source = taskSource();
  const previous = device.taskDraft;
  if (!shown || !source || !previous || previous.fileId !== source.fileId || !session || storageFault) return;
  if (!previous.version && shown.date !== source.date) {
    taskEntry.message('Наступил новый день. Проверь раздел для дела и подтверди добавление.', true);
    return;
  }
  run(async () => {
    const current = session;
    const draft = previous.version ? previous : {...previous, op: previous.op ?? crypto.randomUUID(),
      text: previous.text.trim(), version: source.version, date: source.date, place: previous.due ? 'dated' : place};
    if (!previous.version) {
      try { insertTask(source.content, draft); }
      catch (error) { taskEntry.message(errorMessage(error), true); return; }
    }
    device.taskDraft = draft;
    if (!persist()) { device.taskDraft = previous; return; }
    const selected = () => session === current && !storageFault && device.taskDraft?.op === draft.op &&
      preferredFile(device, TASKS) === draft.fileId;
    const readOrWrite = sessionRequest(current);
    const guardedRequest = (url, options) => {
      if (!selected()) throw new Error('Источник дела изменился. Сверь черновик с актуальным списком.');
      if (options?.method === 'PUT') {
        updateDayDate();
        if (!draft.due && draft.date !== $('today-date').dateTime) {
          const error = new Error('Наступил новый день. Сверь список и заново подтверди добавление.');
          error.reselect = true;
          throw error;
        }
      }
      return readOrWrite(url, options);
    };
    taskEntry.message('Сверяем список с Drive…');
    try {
      const {verified, already} = await addTask(draft, guardedRequest);
      if (!selected()) return;
      displayTaskList(verified);
      delete device.taskDraft;
      if (!persist()) {
        device.taskDraft = draft;
        receipts.confirm('task', verified, draft, false);
        taskEntry.message('Drive подтвердил дело. Не удалось очистить местный черновик.', true);
        return;
      }
      receipts.confirm('task', verified, draft, true);
      const message = already ? 'Дело уже есть в Drive. Повтор подтверждён без дубля.' :
        'Дело добавлено и подтверждено чтением из Drive.';
      taskEntry.message(draft.due ? message + ' Дата — ' + draft.due.split('-').reverse().join('.') + '.' : message);
      if (!verified.meta.capabilities?.canEdit) status(message);
    } catch (error) {
      if (!selected()) return;
      if (error.current) displayTaskList(error.current);
      let message = errorMessage(error);
      if (error.reselect) {
        device.taskDraft = {fileId: draft.fileId, text: draft.text, op: draft.op, ...(draft.due && {due:draft.due})};
        if (!persist()) device.taskDraft = draft;
        if (previous.version) message += ' Предыдущая отправка могла пройти. Открой список в Drive и сверь текст перед новым добавлением.';
      } else if (error.uncertain) {
        message += ' Исход отправки неясен. При повторе My Day сначала проверит это дело в Drive.';
      }
      if (error.access && !error.current) applyReadError(draft.fileId, error, true);
      taskEntry.message(message, true);
    }
  }, 'add-task');
}
onTaskCompletion((target, reopen, edit) => run(async () => {
  const current = session;
  const {fileId, date} = target;
  updateDayDate();
  const stillSelected = () => current === session && preferredFile(device, TASKS) === fileId &&
    $('today-date').dateTime === (target.shownDay ?? date) && !storageFault;
  if (!current || !stillSelected() || !navigator.onLine) return;
  const readOrWrite = sessionRequest(current);
  const guardedRequest = (url, options) => {
    if (options?.method === 'PUT') updateDayDate();
    if (!stillSelected()) throw new Error('Источник или день изменился. Выбери дело заново.');
    return readOrWrite(url, options);
  };

  status('Сверяем дело с актуальной версией в Drive…');
  try {
    const change = edit ? updateTask : reopen ? reopenTask : completeTask;
    const {verified, already} = await change(target, guardedRequest, edit);
    if (!stillSelected()) return;
    displayTaskList(verified);
    if (edit) status(edit.due ? 'Дело запланировано на ' + edit.due.split('-').reverse().join('.') + '.' : 'Изменения подтверждены в Drive.');
    else if (reopen) status(already ? 'Drive подтвердил, что дело уже открыто.' : 'Дело снова открыто. Возврат подтверждён чтением из Drive.');
    else status(already ? 'Drive подтвердил, что дело уже выполнено.' : 'Дело выполнено. Отметка подтверждена чтением из Drive.');
    return true;
  } catch (error) {
    if (!stillSelected()) return;
    if (error.current) {
      displayTaskList(error.current);
      status(errorMessage(error), true);
    } else {
      if (edit && !error.httpStatus && !error.access && !error.uncertain) status(errorMessage(error), true);
      else applyReadError(fileId, error, true);
    }
  }
}, 'complete-task'));
function placeCapture(inToday) {
  const editor = $('capture');
  const slot = $('today-capture-slot');
  const back = $('library-capture-back');
  if (inToday) {
    if (editor.parentElement !== slot) slot.prepend(editor);
  } else if (editor.parentElement === slot) {
    back.after(editor);
  }
  slot.hidden = back.hidden = !inToday;
  $('today-capture').setAttribute('aria-expanded', String(inToday));
}
function openTaskDraft() {
  if (document.body.dataset.view !== 'full') dashboard.navigate('#today');
  taskEntry.focusDraft();
}
function focusDraft() {
  const parent = $('capture').closest('#today') ? '#today' : '#notes';
  if (document.body.dataset.view !== 'full') dashboard.navigate(parent);
  $('capture').scrollIntoView({block: 'center'});
  if (!$('thought').disabled) $('thought').focus();
  else if (!$('save').disabled) $('save').focus();
}
function openTodayCapture() {
  if (session && Date.now() < session.until && readAt && !$('capture').hidden) placeCapture(true);
  focusDraft();
}
$('today-capture-close').onclick = () => {
  placeCapture(false);
  $('today-capture').focus();
};
$('today-new-task').onclick = async () => {
  if (taskSource()?.canEdit) { openTaskDraft(); return; }
  const id = preferredFile(device, TASKS);
  if (!id) { chooseFile(TASKS, 'new-task'); return; }
  const current = session;
  await run(() => refreshFiles([id]), 'overview');
  if (session === current && taskSource()?.fileId === id && taskSource().canEdit) openTaskDraft();
};
$('library-capture-back').onclick = () => {
  placeCapture(false);
  focusDraft();
};
$('search-draft').onclick = focusDraft;
for (const shortcut of taskDraftShortcuts) {
  shortcut.onclick = () => {
    if (device.taskDraft && !shortcut.disabled) openTaskDraft();
  };
}
$('today-capture').onclick = async () => {
  if (device.draft) { openTodayCapture(); return; }
  const current = session;
  const id = captureId();
  if (!id) { chooseFile(INBOX); return; }
  if (device.activeId !== id || !readAt) {
    selectId(id, INBOX);
    const reads = await run(readActive);
    if (!reads?.[0]) return;
  }
  if (current && session === current && readAt && device.activeId === id) openTodayCapture();
};
$('known').onchange = () => {
  if (device.draft || !device.fileIds.includes($('known').value)) return;
  const id = $('known').value;
  selectId(id, device.noteNames[id]);
  run(readActive);
};
$('refresh').onclick = () => run(readActive);
$('thought').oninput = () => {
  if (!writableNote(device.noteNames[device.activeId]) || device.draft?.op) return;
  const text = $('thought').value;
  device.draft = text ? {fileId: device.activeId, text, op: null} : null;
  persist();
  controls();
};
$('discard').onclick = () => {
  if (!confirm('Удалить локальный черновик? Уже доставленная запись останется в Drive.')) return;
  const previous = device.draft;
  device.draft = null;
  if (persist()) $('thought').value = '';
  else device.draft = previous;
  controls();
};
$('save').onclick = () => run(async () => {
  let draft = device.draft;
  const name = device.noteNames[device.activeId];
  if (!writableNote(name) || !draft?.text.trim() || draft.fileId !== device.activeId || !readAt) return;
  if (!draft.op) {
    device.draft = {...draft, op: crypto.randomUUID(), created: new Date().toISOString(), text: draft.text.trim()};
    if (!persist()) { device.draft = draft; return; }
    draft = device.draft;
    $('thought').value = draft.text;
  } else if (!persist()) {
    return;
  }
  const current = session;
  const send = sessionRequest(current);
  const guarded = async (url, options) => {
    if (options?.method !== 'PUT') return send(url, options);
    // Persist before sending so a reload during the upload cannot silently resend a moved thought.
    if (session !== current || device.draft !== draft) throw new Error('Настройки изменились. Проверь черновик и повтори попытку.');
    const wasUncertain = draft.uncertain;
    draft.uncertain = true;
    if (!persist()) throw new Error('Не удалось сохранить состояние черновика. Запись остановлена.');
    try { return await send(url, options); }
    catch (error) {
      if (!wasUncertain && error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 408) {
        delete draft.uncertain;
        persist();
      }
      throw error;
    }
  };
  const {verified, already} = await saveDraft(draft, guarded, name, () =>
    confirm('Метки в файле нет. Мысль могла попасть в датированный разбор. Ты проверил его и хочешь отправить мысль ещё раз?'));
  if (session !== current) return;
  updateSources(verified);
  showPlanResult(verified);
  show(verified, draft.op);
  finishDraft(already ? 'Запись уже была в Drive. Повтор подтверждён без дубля.' : 'Записано в ' + name + ' и подтверждено повторным чтением.', verified);
});
window.addEventListener('beforeunload', event => {
  if (cardWrites.size || ((device.draft || device.taskDraft) && (!personal || storageFault))) { event.preventDefault(); event.returnValue = true; }
});
function syncSelection(previous) {
  const previousSources = [preferredFile(previous, NOW), preferredFile(previous, TASKS)];
  const targetChanged = previous.activeId !== device.activeId ||
    previous.noteNames[previous.activeId] !== device.noteNames[device.activeId];
  const planChanged = previous.plan?.id !== device.plan?.id || previous.pinnedPlanId !== device.pinnedPlanId ||
    JSON.stringify(previous.plans) !== JSON.stringify(device.plans);
  const readerChanged = previous.readerId !== device.readerId ||
    previous.notes?.find(note => note.id === device.readerId)?.name !== device.notes?.find(note => note.id === device.readerId)?.name;
  if (readerChanged) readerAttempt = null;
  listFiles();
  if (targetChanged) clearPreview();
  const before = sourcesFor(previous), retained = sourcesFor(device);
  for (const id of previous.fileIds) {
    if (!device.fileIds.includes(id) || previous.noteNames[id] !== device.noteNames[id]) receipts.remove(id);
  }
  for (const id of planReads.keys()) {
    if (before.has(id) && !retained.has(id)) planReads.delete(id);
  }
  if (planChanged) {
    for (const old of previous.plans ?? []) {
      const replacement = device.plans?.find(plan => plan.id === old.id);
      if (replacement?.name !== old.name) {
        planReads.delete(old.id);
        planCards.delete(old.id);
      }
    }
    listPlans();
  }
  const changed = dayIds().filter(id => id && !previousSources.includes(id));
  if (targetChanged && device.activeId) changed.push(device.activeId);
  const notesChanged = JSON.stringify(previous.notes) !== JSON.stringify(device.notes);
  if (session && navigator.onLine && (changed.length || planChanged || readerChanged || notesChanged)) {
    if (busy) refreshAfterBusy = true;
    else {
      const missingPlans = [device.plan?.id, device.pinnedPlanId].filter(id => id && !planCards.get(id)?.fresh);
      run(() => Promise.all([refreshFiles(changed), planChanged && readPlans(missingPlans), readerChanged && readReader(),
        notesChanged && refreshAttention([...changed, ...(planChanged ? missingPlans : []), ...(readerChanged ? [device.readerId] : [])])]));
    }
  }
}
window.addEventListener('storage', event => {
  if (event.key === LEGACY_DRAFT) {
    try { legacy = readDraft(JSON.parse(localStorage.getItem(LEGACY_DRAFT)), true); }
    catch { storageWarning('Не удалось прочитать черновик прежней версии. Проверь локальные настройки.'); }
    controls();
    return;
  }
  if (!personal || (event.key !== DEVICE_KEY && event.key !== null) || event.newValue === stored) return;
  try {
    const latest = localStorage.getItem(DEVICE_KEY);
    if (latest === stored) return;
    if (latest === null) {
      stored = null;
      resetTab();
      storageWarning();
      status('Локальные настройки удалены в другой вкладке.');
    } else {
      const next = readDevice(latest);
      const previous = device;
      const nextSources = sourcesFor(next);
      const removed = [...sourcesFor(previous).keys()].filter(id => !nextSources.has(id));
      if (device.connectionEpoch && next.connectionEpoch !== device.connectionEpoch) {
        endSession();
        awaitingLogin = false;
        promptNext = 'select_account';
        status('Подключение завершено в другой вкладке.');
      }
      const writing = busy && busy !== 'search' && busy !== 'return' && busy !== 'plan' && busy !== 'reader';
      const compatibleRemoval = removed.length && JSON.stringify(device.draft) === JSON.stringify(next.draft) &&
        JSON.stringify(device.taskDraft) === JSON.stringify(next.taskDraft);
      if ((writing && !compatibleRemoval) || storageFault) {
        // Keep possibly unsaved input in this tab while dropping other detached sources immediately.
        for (const id of removed) {
          if (device.draft?.fileId !== id && device.taskDraft?.fileId !== id) device = withoutSource(device, id);
        }
        device = {...device, plan: next.plan, plans: next.plans, pinnedPlanId: next.pinnedPlanId};
        syncSelection(previous);
        storageWarning('Личные данные изменились в другой вкладке. Проверь свой черновик и обнови страницу.');
        controls();
        return;
      }
      device = next;
      stored = latest;
      syncFields();
      if (removed.length && previous.connectionEpoch === next.connectionEpoch) {
        status('Список источников изменён в другой вкладке.');
      }
      syncSelection(previous);
    }
  } catch {
    storageWarning('Не удалось прочитать настройки, изменённые в другой вкладке.');
  }
  controls();
});
document.addEventListener('visibilitychange', () => {
  if (session && Date.now() >= session.until) expire();
  if (document.hidden) {
    if (session && !hiddenSince) hiddenSince = {time: Date.now(), date: $('today-date').dateTime};
    leaveHandoff();
    return;
  }
  updateDayDate();
  if (hiddenSince && session) {
    overviewDue ||= busy !== 'overview' &&
      (Date.now() - hiddenSince.time >= 60000 || hiddenSince.date !== $('today-date').dateTime);
  }
  hiddenSince = null;
  returnToHandoff();
});
// An open Today tab can stay in the foreground throughout the evening review.
setInterval(() => {
  if (document.hidden || document.body.dataset.view !== 'today' || $('today-refresh').disabled ||
      document.activeElement?.matches('input, textarea, select, [contenteditable]') ||
      $('today-tools').open || $('edit-task').open || returnCheck || !device.notes?.some(note => note.section === 'review')) return;
  run(() => refreshOverview(), 'overview');
}, 10 * 60 * 1000);
window.addEventListener('blur', leaveHandoff);
window.addEventListener('focus', returnToHandoff);
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    endSession();
    location.reload();
  }
});
window.addEventListener('pagehide', event => {
  if (event.persisted || !session || !personal || storageFault) return;
  try {
    if (localStorage.getItem(DEVICE_KEY) === stored) leaveForReload(session, device.connectionEpoch, schedule.forReload());
  } catch { /* Browser storage may have been disabled since connection. */ }
});
window.addEventListener('offline', () => {
  schedule.offline();
  networkChanged = true;
  cardWrites.clear();
  for (const id of dayIds().filter(Boolean)) dayFileFailed(id, new TypeError(), 'Нет сети. После подключения обнови обзор.');
  clearPlans('Нет сети. После подключения обнови план или обзор.', true);
  readerAttempt = null;
  attention.clear({preserveFilter: true});
  if (device.readerId) reader.clear('Нет сети. После подключения обнови заметку.', true);
  controls();
  if (returnCheck) fail(new Error('Нет сети. Подключись к интернету и нажми «Обновить», чтобы проверить ответ.'));
  else setHandoff(null);
});
window.addEventListener('online', () => {
  if (session && Date.now() >= session.until) return expire();
  controls();
  if (!session || storageFault) return;
  schedule.refresh();
  if (busy) refreshAfterBusy = true;
  else run(readOnConnect);
});

restore();
if (location.hash === '#connection') showFirstSettings(true);
else if (['#plans', '#week', '#ideas', '#projects', '#radar', '#shopping', '#search', '#library', '#notes', '#note-reader'].includes(location.hash)) browseAll = true;
listPlans();
if (personal) prepareReload();
const epoch = device.connectionEpoch;
const attempt = resumeReload(personal && epoch);
if (attempt) {
  resuming = true;
  status('Восстанавливаем подключение к Drive…');
  attempt.then(grant => {
    resuming = false;
    try {
      if (grant?.token && grant.until > Date.now() && personal && !storageFault &&
          device.connectionEpoch === epoch && localStorage.getItem(DEVICE_KEY) === stored) {
        startSession(grant.token, grant.until);
        schedule.resume(grant.calendar);
        return;
      }
    } catch { /* Fall back to an explicit connection. */ }
    connectionHint();
    controls();
  });
}
updateDayDate();
if (personal && canRestoreLegacy()) recoverLegacy();
syncFields();
listFiles();
controls();
loadScript('https://accounts.google.com/gsi/client', initAuth, () => {
  if (!session && !resuming) status('Не загрузилась библиотека входа Google. Проверь интернет и обнови страницу.', true);
});
loadScript('https://apis.google.com/js/api.js', () => {
  gapi.load('picker', {callback: () => { pickerReady = true; controls(); }, onerror: pickerFailed, timeout: 15000, ontimeout: pickerFailed});
}, pickerFailed);
