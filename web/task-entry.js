import {taskPlaces} from './today.js?v=0.34.0';

export function quickDates(container, input) {
  for (const button of container.querySelectorAll('[data-when]')) {
    button.onclick = () => {
      const date = new Date();
      const offset = button.dataset.when === 'tomorrow' ? 1 :
        button.dataset.when === 'weekend' && date.getDay() !== 0 ? 6 - date.getDay() : 0;
      date.setDate(date.getDate() + offset);
      input.value = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
      input.dispatchEvent(new Event('input'));
    };
  }
}

export function initTaskEntry({edit, discard, submit, changed}) {
  const byId = id => document.getElementById(id);
  const entry = byId('task-entry'), summary = entry.querySelector('summary');
  const form = byId('task-add-form'), text = byId('task-text'), select = byId('task-place');
  const button = byId('task-add'), clear = byId('task-discard'), hint = byId('task-status');
  const due = byId('task-due');
  quickDates(form, due);
  let key = '', shownId = '', placesError = '', notice = '', isError = false;
  let hadDraft = false, previousAccess, previousDate;

  function message(value = '', error = false) {
    notice = value;
    isError = error;
    hint.textContent = value;
    hint.classList.toggle('error', error);
    if (value) entry.open = true;
  }
  text.oninput = due.oninput = () => { message(); edit(text.value, due.value); };
  select.onchange = changed;
  clear.onclick = discard;
  form.onsubmit = event => {
    event.preventDefault();
    if (!button.disabled) submit(select.value);
  };
  function update(source, draft, locked, canSend) {
    entry.hidden = form.hidden = !source?.canEdit && !draft;
    const title = draft ? 'Черновик дела' : 'Новое дело';
    if (summary.textContent !== title) summary.textContent = title;
    const fileId = draft?.fileId ?? source?.fileId ?? '';
    const access = source?.canEdit;
    if (fileId !== shownId || (hadDraft && !draft)) due.value = '';
    if (draft && (draft.due || '') !== due.value) due.value = draft.due || '';
    if (fileId !== shownId) {
      message();
      entry.open = Boolean(draft);
      shownId = fileId;
    } else if (draft && (!hadDraft || access !== previousAccess)) {
      if (access !== previousAccess) message();
      entry.open = true;
    }
    hadDraft = Boolean(draft);
    previousAccess = access;
    const next = source ? [source.fileId, source.version, source.date].join('/') : '';
    if (key !== next) {
      const previousError = placesError;
      const chosen = draft?.fileId === source?.fileId && previousDate === source?.date && select.value
        ? select.selectedOptions[0].text : '';
      previousDate = source?.date;
      key = next;
      placesError = '';
      select.replaceChildren();
      byId('task-place-field').hidden = true;
      if (source) {
        try {
          const {choices, defaultId} = taskPlaces(source.content, source.date);
          if (!defaultId) select.add(new Option('Выбери раздел', ''));
          for (const {id, label} of choices) select.add(new Option(label, id));
          const previousChoice = chosen ? choices.find(choice => choice.label === chosen) : null;
          select.value = previousChoice?.id ?? defaultId ?? '';
          byId('task-place-field').hidden = Boolean(defaultId);
        } catch (error) { placesError = error.message; }
      }
      if (placesError && placesError !== previousError) entry.open = true;
    }
    if (text.value !== (draft?.text ?? '')) text.value = draft?.text ?? '';
    const pending = Boolean(draft?.version);
    text.readOnly = Boolean(draft?.op);
    text.disabled = locked || (!source && !draft);
    due.disabled = locked || Boolean(draft?.op) || (!source && !draft);
    for (const button of form.querySelectorAll('[data-when]')) button.disabled = due.disabled;
    select.disabled = locked || pending;
    byId('task-place-field').hidden = Boolean(due.value) || !select.querySelector('option[value=""]');
    button.disabled = !canSend || source?.fileId !== draft?.fileId || !source || !draft?.text.trim() ||
      (!pending && (!source.canEdit || (!due.value && !select.value) || Boolean(placesError)));
    button.textContent = pending ? (source?.canEdit ? 'Проверить и повторить' : 'Проверить отправку') : 'Добавить дело';
    clear.hidden = !draft;
    clear.disabled = locked;
    const fallback = !source && draft ? 'Черновик сохранён. Подключись и обнови список дел.' :
      source && !source.canEdit ? (pending ? 'Файл доступен для чтения. Можно проверить предыдущую отправку.' : 'Для добавления дела нужен доступ на редактирование.') :
      pending ? 'Отправка начата. При повторе My Day сначала сверит дело с Drive.' :
      draft?.op ? 'Список изменился. Сверь дело с файлом в Drive и подтверди выбор раздела.' : '';
    hint.textContent = notice || placesError || fallback;
    hint.classList.toggle('error', isError || Boolean(placesError));
  }
  function focusDraft() {
    if (entry.hidden) return;
    entry.open = true;
    const target = !text.disabled && !text.readOnly ? text :
      !select.disabled && !byId('task-place-field').hidden && !select.value ? select :
      button.disabled ? summary : button;
    target.focus({preventScroll:true});
    entry.scrollIntoView({block:'center'});
  }
  function schedule(date) {
    due.value = date;
    due.dispatchEvent(new Event('input'));
    focusDraft();
  }
  return {update, message, focusDraft, schedule};
}

export function initThoughtTransfer({sourceFor, blocked, move, focusDraft}) {
  const byId = id => document.getElementById(id);
  const panel = byId('thought-task-choice'), field = byId('thought-task-field');
  const input = byId('thought-task-text'), apply = byId('thought-task-apply'), state = byId('thought-task-state');
  const buttons = [...document.querySelectorAll('[data-thought-task]')];
  let source = null, origin = null;
  function close() {
    source = null;
    origin = null;
    input.value = state.textContent = '';
    field.hidden = panel.hidden = true;
  }
  function stillCurrent() {
    const fresh = origin && sourceFor(origin);
    return source && fresh && fresh.fileId === source.fileId && fresh.op === source.op && fresh.text === source.text;
  }
  async function transfer(text) {
    const original = source;
    if (!stillCurrent() || blocked()) return;
    const selected = () => original === source && stillCurrent();
    const feedback = (message, stale = false) => {
      if (original !== source) return;
      state.textContent = message;
      if (stale) { source = null; input.value = ''; field.hidden = true; }
    };
    if (await move(source, text, selected, feedback)) {
      close();
      focusDraft();
    }
  }
  byId('thought-task-close').onclick = () => {
    const button = origin;
    close();
    button?.focus();
  };
  for (const button of buttons) button.onclick = () => {
    close();
    source = sourceFor(button);
    if (!source) return;
    origin = button;
    (button.closest('[data-receipt]') ?? button.closest('.actions')).after(panel);
    panel.hidden = false;
    const reason = blocked();
    if (reason) { state.textContent = reason; return; }
    const text = source.text.trim();
    if (text.length <= 300 && !/[\x00-\x1f\x7f\u2028\u2029]/.test(text)) { transfer(text); return; }
    field.hidden = false;
    input.value = text;
    state.textContent = 'Выдели фразу до 300 символов. Переносы строк в деле станут пробелами.';
    input.focus();
  };
  apply.onclick = () => {
    const text = input.value.slice(input.selectionStart, input.selectionEnd).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 300 || /[\x00-\x1f\x7f]/.test(text)) {
      state.textContent = 'Выдели фразу до 300 символов.';
      input.focus();
      return;
    }
    transfer(text);
  };
  return {update(connected, enabled) {
    for (const button of buttons) button.disabled = !enabled;
    if (!connected) { if (!panel.hidden) close(); return; }
    apply.disabled = !enabled || Boolean(blocked());
    if (source && !stillCurrent()) {
      source = null;
      input.value = '';
      field.hidden = true;
      state.textContent = 'Выбранная мысль изменилась. Открой её снова.';
    }
  }};
}
