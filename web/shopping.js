import {contentLines} from './today.js?v=0.41.0';
import {markdownSnapshot} from './drive.js?v=0.42.1';
import {conditionalWrite, selectionError} from './conditional-write.js?v=0.41.0';
import {coverUrl, releaseCategory} from './radar.js?v=0.43.0';

export const SHOPPING = 'Что купить.md';
// Keep product photo sources separate from the Radar feed.
const photos = new Map([
  ['images.samsung.com', /^\/is\/image\/samsung\//],
  ['is1-ssl.mzstatic.com', /^\/image\/thumb\//],
  ['www.audiophonics.fr', /^\/\d+-big_default\//],
  ['coravin.msk.ru', /^\/wp-content\/uploads\//],
  ['cdn.insales-shop.ru', /^\/images\/products\//],
  ['resource.xreal.com', /^\/www-xreal-com\/images\//],
  ['www.ikea.com', /^\/[a-z]{2}\/[a-z]{2}\/images\/products\//],
  ['msk.tishina.shop', /^\/upload\/iblock\//],
  ['www.anime-oz.com', /^\/assets\/full\//]
]);
export const stages = new Map([
  ['', 'Выбираю'], ['#ищу_в_москве', 'Ищу в Москве'], ['#отложено', 'Отложено'],
  ['#заказано', 'Заказано'], ['#куплено', 'Куплено']
]);
const boundary = /^## Как помогать с покупками[ \t]*$/u;
const tag = / (#[а-яё_]+)$/u;
// Leave inline comments, the image and the Markdown hard break exactly where they were.
const end = /(?:[ \t]+(?:<!--[^<>]*-->|%%[^%]*%%))*[ \t]*$/;
const bullet = /^[-*+] +(?:\[([ xX])\] +)?/;
const key = text => text.normalize('NFC').toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ').trim();
const plain = text => text.replace(/\*\*|(?<!\S)_(?=\S)|(?<=\S)_(?!\p{L})/gu, '').trim();

function itemText(text) {
  const links = [];
  const title = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s)]+)/gu,
    (_, label, href, bare) => {
      const value = href || bare;
      if (!URL.canParse(value)) return label || '';
      const url = new URL(value);
      if (url.username || url.password) return label || '';
      const name = label || url.hostname.replace(/^www\./,'');
      links.push({name, href:url.href});
      return label || '';
    });
  return {text:plain(title).replace(/(?:\s+или)+(?=\s*(?:#|$))/g, '').trim() || links[0]?.name, links};
}

// The list is ordinary Markdown. Stop before the instructions even if they contain examples.
export function parseShopping(content) {
  const lines = content.split(/\r\n?|\n/);
  const rows = [];
  let at;
  for (const {text, literal, lineIndex} of contentLines(content, true)) {
    if (literal) continue;
    const raw = lines[lineIndex].replace(/^\uFEFF/, '');
    if (boundary.test(raw) && raw === text) {
      if (at !== undefined) throw new Error('В списке два раздела «Как помогать с покупками». Проверь заметку.');
      at = lineIndex;
    }
    if (at !== undefined || /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(text)) continue;
    const start = bullet.exec(raw);
    if (!start || !text.startsWith(start[0])) continue;
    const body = raw.slice(start[0].length).replace(end,'');
    // A partial or embedded comment can hide a tag or even the rest of this line.
    if (body !== text.slice(start[0].length).trimEnd()) continue;
    const suffix = tag.exec(body)?.[1];
    const label = stages.has(suffix) ? suffix : '';
    const stage = start[1]?.toLowerCase() === 'x' ? '#куплено' : label;
    const clean = label ? body.slice(0,-label.length).trimEnd() : body;
    const {text:description, links} = itemText(clean);
    if (!description) continue;
    const release = /^\[([^\]]+)\]\(https:\/\/[^\s)]+\) · (.+) · (?:\d\d\.)?\d\d\.\d{4}$/.exec(clean);
    const title = release?.[1] || description.split(/\s+\(~|,\s+(?=.{48})/u)[0];
    const category = release ? releaseCategory(release[2]) :
      /винил|(?:\d+x?)?LP\b|OST\b/iu.test(title) ? 'Винил' : 'Покупки';
    rows.push({lineIndex, raw, title, stage, label, category, links, cover:coverUrl(raw, photos), release:Boolean(release),
      detail:description.slice(title.length).replace(/^[ ,·]+/, '')});
  }
  if (at === undefined) throw new Error('Выбери Что купить.md с разделом «Как помогать с покупками».');
  return {rows, at};
}

export function listed(rows, release) {
  // A bare title may refer to a different book, film or pressing.
  const title = key(release.title);
  return rows.find(row => key(row.title) === title &&
    (row.release || !row.links.length ? row.category === release.category :
      row.links.some(link => link.href === new URL(release.link).href)));
}

export function changeShopping(content, {row, mark}) {
  const {rows, at} = parseShopping(content);
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const lines = content.slice(bom.length).split(/(\r\n|[\r\n])/);
  if (mark === 'add') {
    if (listed(rows, row)) return content;
    const newline = lines[1] || '\n';
    const insert = '- [' + row.title + '](' + row.link + ') · ' + row.type + ' · ' + row.date +
      (row.cover ? ' <!-- cover: ' + row.cover + ' -->' : '');
    if (/[\r\n]/.test(insert)) throw new Error('Проверь строку релиза.');
    lines.splice(at * 2, 0, insert, newline);
  } else {
    const item = rows.find(entry => entry.lineIndex === row.lineIndex && entry.raw === row.raw);
    if (!item || !stages.has(mark)) throw new Error('Покупка изменилась. Обнови список.');
    if (item.stage === mark) return content;
    const index = item.lineIndex * 2;
    let line = lines[index];
    if (item.label) line = line.replace(end, '').slice(0,-item.label.length-1) + line.match(end)[0];
    let suffix = mark;
    if (/^[-*+] +\[[ xX]\] /.test(line)) {
      line = line.replace(/\[[ xX]\]/, mark === '#куплено' ? '[x]' : '[ ]');
      if (mark === '#куплено') suffix = '';
    }
    lines[index] = suffix ? line.replace(end, tail => ' ' + suffix + tail) : line;
  }
  const next = bom + lines.join('');
  const result = parseShopping(next).rows;
  if (mark === 'add' ? result.length !== rows.length + 1 || !listed(result, row) :
    !result.some(item => item.lineIndex === row.lineIndex && item.stage === mark && item.title === row.title)) {
    throw new Error('Проверь оформление строки в списке покупок.');
  }
  return next;
}

export async function saveShopping(current, job, request) {
  const {meta, content} = current;
  if (meta.name !== SHOPPING || !meta.version || new TextEncoder().encode(content).byteLength !== Number(meta.size)) {
    throw new Error('Обнови список покупок перед записью.');
  }
  const next = changeShopping(content, job);
  const read = () => markdownSnapshot(meta.id, request, SHOPPING);
  const {verified} = next === content ? {verified:await read()} : await conditionalWrite(current, next, request, read);
  if (verified.content !== next) {
    throw selectionError(verified, 'Список изменился. Сверь свежие покупки и повтори действие.');
  }
  return verified;
}
