import {contentLines} from './today.js?v=0.34.0';
import {markdownSnapshot} from './drive.js?v=0.41.0';
import {conditionalWrite, selectionError} from './conditional-write.js?v=0.41.0';

export const RADAR = 'Releases_Radar.md';
export const marks = new Map([['x', 'Посмотрел'], ['-', 'Неинтересно'], ['~', 'Уже знаю']]);

export const WISH = '♥';
export function releaseTask(row) {
  const verb = row.category === 'Книги' ? 'Прочитать' : row.category === 'Винил' ? 'Найти на виниле' : 'Посмотреть';
  const text = (verb + ' «' + row.title + '»').replace(/\s+/g, ' ');
  return text.length > 300 ? text.slice(0, 298).trimEnd() + '…»' : text;
}

export function releaseCategory(type) {
  if (/^книг/iu.test(type)) return 'Книги';
  if (/^винил/iu.test(type)) return 'Винил';
  return 'Кино и сериалы';
}

export function markLabel(row, mark) {
  if (mark === 'x' && row.category === 'Книги') return 'Прочитал';
  if (mark === 'x' && row.category === 'Винил') return 'Уже есть';
  return marks.get(mark);
}

// Never load arbitrary URLs from a private note. Use only public image hosts.
const coverHosts = new Set([
  'upload.wikimedia.org',
  'image.tmdb.org',
  'i.ytimg.com',
  'cdn.azbooka.ru',
  'cdn.ast.ru',
  'covers.openlibrary.org',
  'assets.aboutamazon.com',
  'dnm.nflximg.net',
  'store.thedoors.com',
  'store.rhino.com',
  'i.discogs.com',
  'media.cdn.adultswim.com',
  'm.media-amazon.com'
]);

export function coverUrl(line, extraPaths) {
  const value = /<!-- cover: (https:\/\/[^\s<>"']{1,1024}) -->\s*$/.exec(line)?.[1];
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null;
  if (!coverHosts.has(url.hostname) && !extraPaths?.get(url.hostname)?.test(url.pathname)) return null;
  return url.href;
}

// Keep the original Markdown row, including its link and season, as the history.
export function parseRadar(content) {
  const lines = content.split(/\r\n?|\n/);
  const rows = [];
  let group, issue = '';
  for (const {text, literal, lineIndex} of contentLines(content)) {
    if (literal) continue;
    if (text.startsWith('#')) {
      issue ||= /^# Радар релизов · (\d\d\.\d\d\.\d{4})\s*$/.exec(text)?.[1] ?? '';
      group = /^## (Уже вышло|Скоро)\s*$/.exec(text)?.[1];
      continue;
    }
    if (!group) continue;
    const match = /^- (?:\[([xX~♥-])\] )?\[([^\]]+)\]\((https:\/\/[^\s)]+)\) · ((?:\d\d\.)?\d\d\.\d{4}) · (.+?) · (.+)$/u.exec(text);
    if (!match) continue;
    const [, mark = '', title, link, date, type, reason] = match;
    if (!URL.canParse(link)) continue;
    rows.push({group, title, link, date, type, category:releaseCategory(type), reason:reason.trimEnd(),
      cover:coverUrl(lines[lineIndex]), mark:mark.toLowerCase(), lineIndex});
  }
  // A changed date or a new source must not revive the same title and season.
  const key = row => row.category + ':' + row.title.normalize('NFC').toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ').trim();
  const hidden = rows.filter(row => marks.has(row.mark));
  const wishes = new Set(rows.filter(row => row.mark === WISH).map(key));
  const seen = new Set(hidden.map(key));
  const visible = rows.filter(row => {
    if (seen.has(key(row)) || (row.mark !== WISH && wishes.has(key(row)))) return false;
    seen.add(key(row));
    return true;
  });
  return {issue, visible, hidden, rows};
}

export function addCover(item, row) {
  if (row.cover) {
    const zoom = document.createElement('details');
    zoom.className = 'cover';
    const toggle = document.createElement('summary');
    const image = document.createElement('img');
    image.alt = 'Обложка · ' + row.title;
    image.referrerPolicy = 'no-referrer';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.onerror = () => zoom.remove();
    image.onload = () => {
      if (image.naturalWidth > image.naturalHeight) zoom.classList.add('wide');
    };
    image.src = row.cover;
    toggle.append(image);
    zoom.append(toggle);
    item.append(zoom);
  }
}

export function releaseCard(row, showMark = false) {
  const item = document.createElement('article');
  item.dataset.category = row.category;
  if (row.mark === WISH) item.dataset.wish = '';
  addCover(item, row);
  const info = document.createElement('small');
  const status = showMark && row.mark ? (row.mark === WISH ? '♥ В хотелках' : markLabel(row, row.mark)) : '';
  info.textContent = [row.date, row.type, status].filter(Boolean).join(' · ');
  const link = document.createElement('a');
  link.textContent = row.title + ' ↗';
  link.href = row.link;
  link.rel = 'noopener noreferrer';
  link.target = '_blank';
  const description = document.createElement('p');
  description.textContent = row.reason;
  item.append(info, link, description);
  return item;
}

export async function markRelease(current, row, mark, request) {
  const {id} = current.meta;
  const read = () => markdownSnapshot(id, request, RADAR);
  // conditionalWrite checks the displayed version against Drive before sending any bytes.
  const stale = 'Радар изменился. Сверь свежую подборку и выбери релиз ещё раз.';
  if (new TextEncoder().encode(current.content).byteLength !== Number(current.meta.size)) {
    throw new Error('Не удалось проверить размер заметки. Обнови обзор.');
  }
  const data = parseRadar(current.content);
  const original = [...data.visible, ...data.hidden].find(item => item.lineIndex === row.lineIndex);
  const allowed = marks.has(row.mark) ? mark === '' :
    marks.has(mark) || (row.mark === WISH ? mark === '' : mark === WISH);
  if (!data.issue || current.meta.name !== RADAR || !current.meta.version || !original || original.title !== row.title ||
      original.link !== row.link || original.mark !== row.mark || !allowed) {
    throw selectionError(current, stale);
  }
  const lines = current.content.split(/(\r\n|[\r\n])/);
  const index = row.lineIndex * 2;
  const prefix = row.mark ? /^- \[[xX~♥-]\] (?=\[)/ : /^- (?=\[)/;
  if (!prefix.test(lines[index])) throw selectionError(current, 'Проверь оформление строки в Obsidian.');
  lines[index] = lines[index].replace(prefix, mark ? '- [' + mark + '] ' : '- ');
  const content = lines.join('');
  const next = parseRadar(content);
  const candidates = row.mark === WISH && !mark ? next.rows : marks.has(mark) ? next.hidden : next.visible;
  const moved = candidates.find(item => item.lineIndex === row.lineIndex);
  if (moved?.mark !== mark || moved.title !== row.title || moved.link !== row.link) {
    throw selectionError(current, 'Проверь разметку или повторяющиеся названия в заметке радара.');
  }
  const {verified, changed} = await conditionalWrite(current, content, request, read);
  if (verified.content !== content) {
    throw selectionError(verified, changed ? stale : 'Drive не подтвердил отметку. Проверь обновлённый радар.');
  }
  return verified;
}
