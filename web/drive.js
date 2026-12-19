import {conditionalWrite, MAX_BYTES, SnapshotVersionChanged} from './conditional-write.js?v=0.41.0';
export {MAX_BYTES, SnapshotVersionChanged};

import {appendRecord, INBOX, recordConflictMessage, lfText, recordDelivery, supportedNote, TASKS, TEST_FILE, writableNote} from './core.js?v=0.41.0';
import {validMarkdownName} from './device.js?v=0.41.0';

const FILES = 'https://www.googleapis.com/drive/v3/files/';

export function driveError(status, body, operation) {
  const err = body?.error;
  const reasons = [err?.status, ...[err?.errors, err?.details].filter(Array.isArray).flat().map(item => item?.reason)]
    .filter(code => typeof code === 'string' && /^[\w-]{1,100}$/.test(code));
  const has = (...codes) => codes.some(code => reasons.includes(code));
  let access, advice;
  if (status === 401 || has('ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'insufficientPermissions')) {
    access = status === 401 ? 'expired' : 'consent';
    advice = 'Нажми «Подключиться снова» и разреши My Day доступ к выбранным файлам.';
  } else if (status === 404 || has('appNotAuthorizedToFile', 'insufficientFilePermissions')) {
    access = 'file';
    advice = 'Проверь аккаунт Google и доступ к заметке. Нажми «Выбрать файл» и укажи тот же файл.';
  } else if (has('SERVICE_DISABLED', 'accessNotConfigured', 'apiDisabled')) {
    advice = 'Проверь, что Google Drive API включён в проекте OAuth-клиента.';
  } else if (has('fileNotDownloadable')) {
    advice = 'Выбери обычный Markdown-файл, загруженный без преобразования в Google Документы.';
  } else if (status === 403 && !has('rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded', 'quotaExceeded')) {
    access = 'file';
    advice = 'Google отказал в доступе. Проверь аккаунт, разрешение на файл и выбери его снова.';
  } else {
    advice = 'Повтори попытку позже.';
  }
  const codes = [...new Set(reasons)].join(', ');
  const error = new Error(`Google Drive · ${operation} · HTTP ${status}${codes ? ' (' + codes + ')' : ''}. ${advice}`);
  error.access = access;
  error.httpStatus = status;
  return error;
}

async function metadata(id, request) {
  const response = await request(FILES + encodeURIComponent(id) + '?fields=id,name,mimeType,version,size,trashed,capabilities(canEdit)');
  return response.json();
}

function checkFile(meta, id, expectedName, mode = 'note') {
  const markdown = mode === 'markdown';
  const invalidFile = meta.id !== id || meta.trashed || meta.mimeType?.startsWith('application/vnd.google-apps.');
  if (!invalidFile && expectedName === TASKS && meta.name !== TASKS) {
    throw new Error('Имя списка изменилось. Верни файлу имя «' + TASKS + '» в Drive и нажми «Обновить дела» или выбери другой список с этим именем.');
  }
  if (invalidFile || !(markdown ? validMarkdownName(meta.name) : supportedNote(meta.name))) {
    throw new Error(markdown ? 'Выбери обычный Markdown-файл с расширением .md.' :
      'Выбери Мысли.md, Now.md, To Do now.md или My-Day-test.md из тестового шаблона.');
  }
  if (expectedName && meta.name !== expectedName) {
    throw new Error('Имя выбранного файла изменилось. Ожидался ' + expectedName + '. Проверь название в Drive.');
  }
  if (Number(meta.size) > MAX_BYTES) throw new Error('Заметка превышает лимит 500 КБ.');
  if (mode === 'note' && writableNote(meta.name) && !meta.capabilities?.canEdit) {
    const error = new Error('Для записи в ' + meta.name + ' требуется право редактирования.');
    error.readOnly = true;
    throw error;
  }
}

export function snapshot(id, request, expectedName, {viewOnly = false} = {}) {
  return readSnapshot(id, request, expectedName, viewOnly ? 'view' : 'note');
}

export function markdownSnapshot(id, request, expectedName) {
  return readSnapshot(id, request, expectedName, 'markdown');
}

export {markdownSnapshot as planSnapshot};

async function readSnapshot(id, request, expectedName, mode) {
  const before = await metadata(id, request);
  checkFile(before, id, expectedName, mode);
  const response = await request(FILES + encodeURIComponent(id) + '?alt=media');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) throw new Error('Заметка превышает лимит 500 КБ.');
  let content;
  try { content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); }
  catch { throw new Error('Заметка должна быть сохранена в UTF-8.'); }
  const after = await metadata(id, request);
  checkFile(after, id, before.name, mode);
  if (!before.version || !after.version) throw new Error('Drive не вернул версию файла. Нажми «Обновить».');
  if (before.version !== after.version) throw new SnapshotVersionChanged();
  if (mode !== 'markdown' && after.name === TEST_FILE && !/^\uFEFF?# My Day test\r?\n/.test(content)) {
    throw new Error('Для первой проверки нужен My-Day-test.md с заголовком из тестового шаблона.');
  }
  return {meta: after, content};
}

export async function saveDraft(draft, request, expectedName, retryMissing = () => false) {
  if (!writableNote(expectedName)) throw new Error('Эта заметка открывается только для чтения.');
  const read = () => snapshot(draft.fileId, request, expectedName);
  const current = await read();
  const next = appendRecord(current.content, draft);
  if (next.already) return {verified:current, already:true};
  if ((draft.uncertain || (expectedName === INBOX && !draft.created)) && !retryMissing()) {
    throw new Error('Метка не найдена. Проверь датированную заметку после разбора. Черновик сохранён.');
  }
  const {verified, changed} = await conditionalWrite(current, next.content, request, read);
  const delivery = recordDelivery(verified.content, draft);
  if (changed) {
    if (delivery === 'delivered') return {verified, already:true};
    if (delivery === 'conflict') throw new Error(recordConflictMessage);
    throw new Error('Файл изменился перед записью. Черновик сохранён. Нажми «Проверить и повторить».');
  }
  if (delivery !== 'delivered' || !lfText(verified.content).startsWith(lfText(current.content))) {
    throw new Error('Не удалось подтвердить исходный текст и запись. Проверь файл перед повтором.');
  }
  return {verified, already:false};
}
