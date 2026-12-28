import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {chromium} from 'playwright-core';
import {fixture, firstFile, saved, clickInMenu} from './browser.mjs';
import {eventRows} from '../web/calendar.js';
import {reviewPreview} from '../web/dashboard.js';
import {changeShopping, listed, parseShopping} from '../web/shopping.js';
import {activeIdeas, noteList, insertTask, reviseTask, taskDelivery, todayTasks} from '../web/today.js';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const shoppingTail = '## Как помогать с покупками\r\n- Это правило, а не покупка.\r\n';
const shoppingNote = '\uFEFFПодарки\r\n-  **Часы** [Магазин](https://example.org/shop) или https://example.org/other  \r\n' +
  '  - Уточнить размер\r\n- [x] Карандаши\r\n- Кофейник #заказано\r\n' + shoppingTail;
const cover = '<!-- cover: https://store.rhino.com/test.jpg -->';
const edition = '# Радар релизов · 18.12.2026\n## Скоро\n- [Весна · 2LP](https://example.org/album) · 02.2027 · Винил · Новая запись ' + cover +
  '\n- [Чайная](https://example.org/book) · 18.01.2027 · Книга · Детектив';

test('shopping tags round trip without touching indentation, links, examples, or instructions', () => {
  const content = shoppingNote.replace('#заказано','#заказано <!-- комментарий -->')
    .replace(shoppingTail, '- - -\r\n* * *\r\n- Чай <!-- личное #куплено\r\n-->\r\n~~~\r\n- Демо\r\n~~~\r\n' + shoppingTail);
  const {rows} = parseShopping(content);
  assert.equal(rows.length,3);
  assert.equal(rows[0].links.length,2);
  assert.equal(rows[1].stage,'#куплено');
  assert.equal(rows[2].stage,'#заказано');
  assert.equal(changeShopping(content,{row:rows[2],mark:'#отложено'}),content.replace('#заказано','#отложено'));
  const tagged = changeShopping(content,{row:rows[0],mark:'#отложено'});
  assert.equal(tagged,content.replace('/other  ','/other #отложено  '));
  assert.equal(changeShopping(tagged,{row:parseShopping(tagged).rows[0],mark:''}),content);
  assert.throws(() => parseShopping(content + shoppingTail),/два раздела/);
  assert.throws(() => parseShopping('- Другая заметка'),/Выбери/);
  const book = {title:'Маяк', link:'https://example.org/book', type:'Книга', category:'Книги', date:'01.2027'};
  const movie = {...book, type:'Кино',category:'Кино и сериалы',link:'https://example.org/movie'};
  const sameName = '- [Маяк](https://example.org/movie)\n' + shoppingTail;
  assert.ok(!listed(parseShopping(sameName).rows,book));
  const both = changeShopping(sameName,{row:book,mark:'add'});
  assert.equal(changeShopping(both,{row:movie,mark:'add'}),both);
  assert.equal(changeShopping(both,{row:{...book,link:'https://example.org/new'},mark:'add'}),both);
  assert.equal(parseShopping(both).rows.length,2);
  const bare = '- Маяк\n' + shoppingTail;
  assert.ok(!listed(parseShopping(bare).rows, movie));
  const lower = changeShopping(bare,{row:{...book,type:'книга'},mark:'add'});
  assert.ok(listed(parseShopping(lower).rows, book));
  const photo = 'https://is1-ssl.mzstatic.com/image/thumb/example.jpg';
  const monitored = '-  Винил #ищу_в_москве <!-- cover: ' + photo + ' -->  \r\n' + shoppingTail;
  const tracked = parseShopping(monitored).rows[0];
  assert.equal(tracked.cover,photo);
  assert.equal(tracked.stage,'#ищу_в_москве');
  assert.equal(changeShopping(monitored,{row:tracked,mark:'#заказано'}),monitored.replace('#ищу_в_москве','#заказано'));
  assert.equal(parseShopping(monitored.replace('/image/thumb/', '/private/')).rows[0].cover,null);
  assert.equal(parseShopping(monitored.replace('.com/', '.com.example.org/')).rows[0].cover,null);
});

test('a move preserves unrelated Markdown and the operation, including when a retry lands on another date', () => {
  const draft = {op:'01234567-0123-0123-0123-123456789abc', text:'Музей', due:'2026-12-19', date:'2026-12-18'};
  const original = '\uFEFF# To Do now\r\n- Оставить\r\n## Завтра, 2026-12-19\r\n## 2026-12-20\r\n';
  const content = insertTask(original, draft);
  const line = todayTasks(content, draft.due).items.find(row => row.text === draft.text).lineIndex;
  const target = {content, line, date:draft.due, scheduled:true};
  const moved = reviseTask(target, draft.text, '2026-12-20');
  assert.equal(moved, original + '<!-- my-day:task:' + draft.op + ' -->\r\n- [ ] Музей\r\n');
  assert.equal(taskDelivery(moved, draft), 'conflict');
  assert.equal(taskDelivery(moved, {...draft, due:'2026-12-20'}), 'delivered');
  const nested = content.replace('Музей', 'Музей\r\n  - [ ] Билеты');
  assert.throws(() => reviseTask({...target, content:nested}, 'Кино', '2026-12-20'), /вложенным/);
  assert.throws(() => insertTask(original + '## 2026-12-19', draft), /несколько разделов/);
});

test('calendar uses local days, excludes cancelled events and the exclusive end date', () => {
  const events = [
    {summary:'Матч',start:{dateTime:'2026-12-19T23:30:00'},end:{dateTime:'2026-12-20T01:00:00'}},
    {summary:'Выходной',start:{date:'2026-12-19'},end:{date:'2026-12-20'}}
  ];
  events.push({...events[1],status:'cancelled'});
  assert.deepEqual(eventRows(events,'2026-12-19').map(row => row.label), ['Весь день','23:30 – 24:00']);
  assert.deepEqual(eventRows(events,'2026-12-20').map(row => row.label), ['00:00 – 01:00']);
});

async function setup(t) {
  const {ctx, state, open} = await fixture(browser,t);
  await ctx.clock.setFixedTime(new Date('2026-12-19T12:00:00'));
  const page = await open({tabs:true});
  page.setDefaultTimeout(7000);
  await firstFile(page,true);
  const go = async hash => {
    await page.locator('#page-menu a[href="#' + hash + '"]').last().click();
    await page.waitForFunction(key => document.body.dataset.view === key,hash);
  };
  const pick = async (selector,id,name,text) => {
    state.files.set(id,{name,text,version:1});
    await page.evaluate(x => pickTest.id = x,id);
    await clickInMenu(page.locator(selector));
    await page.locator('#reader-pick:enabled').waitFor({state:'attached'});
    return state.files.get(id);
  };
  await go('today');
  const tasks = await pick('[data-day-pick="To Do now.md"]','fixture-c','To Do now.md',
    '- Книга\n## 2026-12-17\n- [ ] Разобрать почту\n## 2026-12-20\n- [ ] Поездка\n');
  return {page, ctx, go, pick, tasks, state};
}

test('Today opens only unanswered Coddy questions in the selected journal and forgets stale counts', async t => {
  const {page, state, go, pick} = await setup(t);
  const prompt = page.locator('#today-tasks #coddy-waiting');
  const journal = (rows, promises = '- Подготовлю макет') =>
    '---\nmyday_view: list\n---\n## Жду Никиту\n' + rows + '\n## Кодди обещала\n' + promises;
  const refresh = async () => {
    await clickInMenu(page.locator('#today-refresh'));
    await page.locator('#today-refresh:enabled').waitFor({state:'attached'});
  };
  await go('library');
  const file = await pick('#reader-pick','journal','Tasks.md',journal('- Пока нет'));
  file.canEdit = false;
  await pick('#reader-pick','unrelated','Tasks.md','## Жду Никиту\n- Другой список');
  await go('today');
  assert.ok(await prompt.isHidden());
  file.text = journal('- Какой цвет выбрать? <!-- coddy:demo-a 2027-01-10T09:05+03:00 -->\n- [ ] Печатать?\n- [x] Уже решено');
  file.version++;
  const reads = state.mediaReads.length;
  await refresh();
  await prompt.waitFor();
  assert.equal(state.mediaReads.slice(reads).filter(id => id === 'journal').length,1);
  assert.equal(await prompt.locator('strong').innerText(),'2');
  assert.doesNotMatch(await prompt.innerText(),/цвет|Печатать/);
  await page.setViewportSize({width:360,height:740});
  const box = await prompt.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 360 && box.height >= 44);
  file.text = journal('- Печатать?', '');
  file.version++;
  await prompt.press('Enter');
  await page.locator('#reader-content:focus').getByText('Печатать?').waitFor();
  assert.equal((await saved(page)).readerId,'journal');
  const question = await page.locator('#reader-content li').first().boundingBox();
  assert.ok(question.y >= 0 && question.y + question.height <= 740);
  await page.locator('#reader-back').click();
  await page.locator('#coddy-waiting:focus').waitFor();
  assert.equal(await prompt.locator('strong').innerText(),'1');
  file.text = journal('');
  file.version++;
  await refresh();
  assert.ok(await prompt.isHidden());
  file.text = journal('- Отправлять в печать?');
  file.version++;
  await refresh();
  await prompt.waitFor();
  file.refusal = {status:403,reason:'insufficientFilePermissions'};
  await refresh();
  assert.ok(await prompt.isHidden());
  assert.equal(state.patches,0);
});

test('buy links a list by choice, keeps wishes independent, and plans a pickup without creating an order', async t => {
  const {page,ctx,state,go,pick,tasks} = await setup(t);
  await ctx.route('https://store.rhino.com/**', route => route.fulfill({contentType:'image/svg+xml',
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="90"><rect width="80" height="90"/></svg>'}));
  await go('radar');
  const radar = await pick('#radar-pick','release-list','Releases_Radar.md',edition);
  const buy = page.getByRole('button',{name:'Купить · Весна'});
  await buy.click();
  const pickList = '[data-section=shopping]';
  await pick(pickList, 'wrong', 'Что купить.md', '- Совсем другой список');
  await page.locator('#shopping [data-cards]').filter({hasText:'Как помогать'}).waitFor();
  assert.ok(!(await saved(page)).notes.some(note => note.id === 'wrong'));
  const list = await pick(pickList,'list','Что купить.md',shoppingNote);
  assert.equal(state.patches,0);
  await go('radar');
  await page.getByRole('button',{name:'Хочу · Весна'}).click();
  await page.getByRole('button',{name:'В хотелках · Весна'}).waitFor();
  assert.equal(list.text,shoppingNote);
  const wish = radar.text;
  await buy.click();
  await page.getByRole('button',{name:'В покупках → · Весна'}).click();
  const active = page.locator('#shopping article');
  const album = active.filter({hasText:'Весна'});
  assert.equal(await album.count(),1);
  assert.equal(await album.locator('img').getAttribute('src'),'https://store.rhino.com/test.jpg');
  const added = '- [Весна · 2LP](https://example.org/album) · Винил · 02.2027';
  assert.equal(list.text,shoppingNote.replace(shoppingTail,added + ' ' + cover + '\r\n' + shoppingTail));
  await album.locator('select').selectOption('#заказано');
  await page.locator('#shopping-status').filter({hasText:'Сохранено'}).waitFor();
  assert.ok(list.text.includes(added + ' #заказано ' + cover));
  await page.locator('#shopping-filters button').filter({hasText:'Заказано'}).click();
  await album.getByRole('button',{name:'В планы'}).click();
  await page.locator('#task-text').waitFor();
  assert.equal((await saved(page)).taskDraft.text,'Забрать Весна · 2LP');
  assert.equal(tasks.version,1);
  assert.equal(radar.text,wish);
  assert.equal(state.patches,3);
  await go('shopping');
  await page.reload();
  await page.locator('#connect').click();
  await page.getByRole('heading',{name:'Весна · 2LP'}).waitFor();
  assert.equal(await active.count(),3);
  assert.equal(await page.locator('#shopping').getByText('Карандаши').count(),0);
  await page.getByRole('button',{name:'Куплено · 1'}).click();
  await active.locator('select').selectOption('#ищу_в_москве');
  const find = page.locator('#shopping a').filter({hasText:'Искать в Москве'});
  await page.getByRole('button',{name:/Ищу в Москве · 1/}).click();
  assert.equal(new URL(await find.getAttribute('href')).searchParams.get('text'),'Карандаши купить в Москве');
  assert.ok(list.text.includes('- [ ] Карандаши #ищу_в_москве'));
  await go('connection');
  await page.locator('#disconnect').click();
  assert.equal(await active.count(),0);
  assert.equal(await page.locator('#shopping-search').inputValue(),'');
});

test('buy serializes fast clicks, verifies a lost reply and rejects a competing edit or read-only list', async t => {
  const {page,state,go,pick,ctx} = await setup(t);
  await go('shopping');
  const list = await pick('[data-section=shopping]','list','Что купить.md',shoppingNote);
  await go('radar');
  const radar = await pick('#radar-pick','release-list','Releases_Radar.md',edition);
  const buy = page.getByRole('button',{name:'Купить · Весна'});
  state.loseReply = true;
  await buy.click();
  await page.locator('#radar-status').filter({hasText:'подтвердить'}).waitFor();
  await buy.click();
  await page.getByRole('button',{name:'В покупках → · Весна'}).waitFor();
  assert.equal(state.patches,1);
  assert.equal(list.text.split('Весна').length,2);
  state.beforeTaskWrite = file => { file.text += '\r\nИз Obsidian'; file.version++; file.canEdit = false; };
  const book = page.getByRole('button',{name:'Купить · Чайная'});
  await book.click();
  await page.locator('#radar-status').filter({hasText:'Список изменился'}).waitFor();
  assert.ok(await book.isDisabled());
  assert.equal(radar.text,edition);
  assert.equal(state.patches,1);
  assert.ok(list.text.endsWith('Из Obsidian'));
  list.canEdit = true;
  list.text = shoppingNote;
  list.version++;
  delete state.beforeTaskWrite;
  await go('shopping');
  await page.locator('#shopping-refresh').click();
  await go('radar');
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  await ctx.route('**/upload/drive/v2/files/list*', async route => {
    if (route.request().method() === 'PUT') await hold;
    await route.fallback();
  });
  try {
    await buy.click();
    await book.click();
    await go('shopping');
    assert.equal(state.patches,1);
  } finally { resume(); }
  await page.getByRole('heading',{name:'Чайная'}).waitFor();
  assert.equal(state.patches,3);
  assert.equal(list.text.split('Весна').length,2);
  assert.equal(list.text.split('Чайная').length,2);
  assert.equal(radar.text,edition);
});

test('idea becomes a dated draft and can be completed on the week without altering its source', async t => {
  const {page, go, pick, tasks} = await setup(t);
  await go('ideas');
  const ideas = await pick('[data-section=ideas]','fixture-d','To Do then.md','- Музей');
  await page.locator('#ideas li button').click();
  await page.locator('#task-add-form [data-when=tomorrow]').click();
  assert.equal((await saved(page)).taskDraft.due,'2026-12-20');
  await page.locator('#task-add').click();
  await page.locator('#task-status').filter({hasText:'20.12.2026'}).waitFor();
  assert.equal(ideas.text,'- Музей');
  await go('week');
  await page.locator('.week .day').nth(1).click();
  await page.locator('#agenda li').filter({hasText:'Музей'}).getByRole('checkbox').click();
  await page.locator('#agenda li').filter({hasText:'Музей'}).waitFor({state:'detached'});
  assert.match(tasks.text, /- \[x\] Музей/);
  await page.locator('#agenda-add').click();
  assert.equal(await page.locator('#task-due').inputValue(),'2026-12-20');
  await page.locator('#task-text').fill('Афиша');
  assert.equal((await saved(page)).taskDraft.due,'2026-12-20');
});

test('edit overdue task, schedule plain bullet and refuse to overwrite an external edit', async t => {
  const {page, tasks} = await setup(t);
  await page.locator('#overdue summary').click();
  await page.locator('#overdue [data-edit-task]').click();
  await page.locator('#edit-text').fill('Письма');
  await page.locator('#edit-task [data-when=tomorrow]').click();
  await page.locator('#edit-save').click();
  await page.locator('#edit-task').waitFor({state:'hidden'});
  assert.match(tasks.text,/## 2026-12-20\n- \[ \] Поездка\n- \[ \] Письма/);
  await page.locator('[data-kind=bullet] [data-edit-task]').click();
  await page.locator('#edit-date').fill('2027-01-05');
  await page.locator('#edit-save').click();
  await page.locator('#edit-task').waitFor({state:'hidden'});
  assert.match(tasks.text,/## 2027-01-05\n- \[ \] Книга/);
  await page.locator('.week .day').nth(1).click();
  await page.locator('#agenda [data-edit-task]').first().click();
  await page.locator('#edit-text').fill('Другая поездка');
  tasks.version++;
  const external = tasks.text += '- Внешняя правка\n';
  await page.locator('#edit-save').click();
  await page.locator('#edit-message').filter({hasText:'заново'}).waitFor();
  assert.equal(tasks.text,external);
  assert.equal(await page.locator('#edit-text').inputValue(),'Другая поездка');
});

test('personal opt-in reconnects calendar in a new tab and respects a partial grant and disconnect', async t => {
  const {ctx,page} = await setup(t);
  const drive = 'https://www.googleapis.com/auth/drive.file';
  const calendar = 'https://www.googleapis.com/auth/calendar.events.owned.readonly';
  const calls = [];
  await ctx.route('https://www.googleapis.com/calendar/v3/**', route => {
    const req = route.request();
    const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, OPTIONS'};
    if (req.method() === 'OPTIONS') return route.fulfill({status:204,headers});
    calls.push(req.method());
    return route.fulfill({headers,json:{items:[{summary:'День рождения',start:{date:'2026-12-19'},end:{date:'2026-12-20'}}]}});
  });
  assert.equal(await page.evaluate(() => gis.requested),drive);
  await page.locator('#calendar-auto').check();
  assert.equal((await saved(page)).calendarOnLogin,true);
  const login = async allowed => {
    const next = await ctx.newPage();
    next.setDefaultTimeout(6000);
    await next.goto(page.url());
    await next.locator('#connect:enabled').waitFor();
    if (allowed) await next.evaluate(value => gis.allowed = value,allowed);
    await next.locator('#connect').click();
    await next.locator('#today-tasks').getByText('Книга').waitFor();
    return next;
  };
  const partial = await login(drive);
  await partial.locator('#calendar-status').filter({hasText:'отдельно'}).waitFor();
  await partial.locator('#agenda').getByText(/не загружены/).waitFor();
  assert.deepEqual(calls,[]);
  await partial.close();
  const next = await login();
  assert.equal(await next.evaluate(() => gis.requested),drive + ' ' + calendar);
  await next.locator('#agenda').getByText('День рождения').waitFor();
  assert.equal(await next.evaluate(() => JSON.stringify([localStorage,sessionStorage]).includes('synthetic-browser-token')),false);
  await next.locator('#calendar-off').click();
  assert.equal((await saved(next)).calendarOnLogin,false);
  const last = await login();
  assert.equal(await last.evaluate(() => gis.requested),drive);
  assert.deepEqual(calls,['GET']);
});

test('a brief outage restores the calendar and Drive, limits do not prompt and a denied grant stays disconnected', async t => {
  const {ctx,page,state,tasks} = await setup(t);
  let refusal, reads = 0;
  await ctx.route('https://www.googleapis.com/calendar/v3/**', route => {
    const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, OPTIONS'};
    if (route.request().method() === 'OPTIONS') return route.fulfill({status:204,headers});
    reads++;
    if (refusal) return route.fulfill({headers,status:403,json:{error:{errors:[{reason:refusal}]}}});
    return route.fulfill({headers,json:{items:[{summary:'Событие ' + reads, start:{date:'2026-12-19'}, end:{date:'2026-12-20'}}]}});
  });
  await page.locator('#calendar-connect').click();
  const event = page.locator('.appointment');
  await event.filter({hasText:'Событие 1'}).waitFor();
  const prompts = await page.evaluate(() => gis.prompts);
  await ctx.setOffline(true);
  await page.locator('#calendar-status').filter({hasText:'Нет сети'}).waitFor();
  assert.equal(await event.count(),0);
  tasks.text = '- Новая строка\n';
  tasks.version++;
  await ctx.setOffline(false);
  await event.filter({hasText:'Событие 2'}).waitFor();
  await page.locator('#today-tasks').getByText('Новая строка').waitFor();
  refusal = 'rateLimitExceeded';
  await page.locator('#calendar-connect').click();
  await page.locator('#calendar-status').filter({hasText:'Повторю'}).waitFor();
  refusal = null;
  await event.filter({hasText:'Событие 4'}).waitFor({timeout:8500});
  assert.deepEqual(await page.evaluate(() => gis.prompts),prompts);
  refusal = 'insufficientPermissions';
  await page.locator('#calendar-connect').click();
  await page.locator('#calendar-status').filter({hasText:'не разрешил'}).waitFor();
  assert.equal(await page.locator('#calendar-connect').textContent(),'Подключить Google Календарь');
  assert.equal(state.patches,0);
});

test('calendar is optional, reads only the visible week and clears events on logout', async t => {
  const {ctx,page,go} = await setup(t);
  const calls = [];
  await ctx.route('https://www.googleapis.com/calendar/v3/**', route => {
    const req = route.request();
    const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, OPTIONS'};
    if (req.method() === 'OPTIONS') return route.fulfill({status:204,headers});
    calls.push([req.method(), new URL(req.url()).pathname]);
    return route.fulfill({headers,json:{items:[{summary:'День рождения', start:{date:'2026-12-19'}, end:{date:'2026-12-20'}}]}});
  });
  await page.evaluate(() => gis.grant = false);
  await page.locator('#calendar-connect').click();
  await page.locator('#calendar-status').filter({hasText:'не подключён'}).waitFor();
  assert.equal(calls.length,0);
  await page.evaluate(() => gis.grant = true);
  await page.locator('#calendar-connect').click();
  await page.locator('.appointment').filter({hasText:'День рождения'}).waitFor();
  await page.locator('.week .day').nth(1).click();
  assert.equal(await page.locator('.appointment').count(),0);
  assert.deepEqual(calls,[['GET','/calendar/v3/calendars/primary/events']]);
  assert.match(await page.locator('#event-add').getAttribute('href'), /20261220\/20261221/);
  await page.locator('#next-week').click();
  await page.locator('.appointment').waitFor({state:'detached'});
  await page.locator('#back-today').click();
  await page.locator('.appointment').waitFor();
  await go('connection');
  await clickInMenu(page.locator('#disconnect'));
  assert.equal(await page.locator('.appointment').count(),0);
  assert.doesNotMatch(JSON.stringify(await saved(page)),/День рождения|synthetic-browser-token/);
});

test('radar displays a selected issue, skips unsafe links and clears on disconnect', async t => {
  const {page, go, pick, tasks} = await setup(t);
  await go('radar');
  await pick('#radar-pick','fixture-radar','Releases_Radar.md',[
    '# Радар релизов · 19.12.2026','## Уже вышло',
    '- [Премьера](https://example.org/movie) · 18.12.2026 · Фильм · Продолжение',
    '## Скоро','- [Новый сезон](https://example.org/show) · 15.01.2027 · Сериал · Знакомый автор',
    '- [Иной](javascript:bad) · 20.01.2027 · Фильм · Остальное'
  ].join('\n'));
  assert.equal(await page.locator('#radar a:visible').count(),2);
  assert.equal(await page.locator('#radar a').first().getAttribute('href'),'https://example.org/movie');
  assert.equal(tasks.version,1);
  await go('connection');
  await clickInMenu(page.locator('#disconnect'));
  assert.equal(await page.locator('#radar a').count(),0);
});

const sample = ['\uFEFF---','myday_view: list','---','# Радар релизов · 19.12.2026',
  '## Уже вышло','- [Маяк](https://example.org/movie) · 18.12.2026 · Кино · По книге',
  '## Скоро','- [Зима · 1 сезон](https://example.org/show) · 15.01.2027 · Сериал · Знакомый автор',
  '', 'Моя запись.'].join('\r\n');

test('books and vinyl can be filtered and marked independently of a film with the same title', async t => {
  const {page, go, pick} = await setup(t);
  await go('radar');
  const issue = sample + '\r\n## Скоро\r\n' + [
    '- [Маяк](https://example.org/book) · 01.2027 · Книга · Перевод',
    '- [Маяк](https://example.org/lp) · 15.01.2027 · Винил · Саундтрек'
  ].join('\r\n');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',issue);
  const radar = page.locator('#radar');
  const action = name => radar.getByRole('button',{name, exact:true}).click();
  await action('Книги');
  assert.equal(await radar.locator('a:visible').getAttribute('href'),'https://example.org/book');
  await action('Прочитал · Маяк · Книга');
  await radar.locator('#radar-hidden summary').click();
  await radar.getByText('Маяк · Книга · Прочитал').waitFor();
  assert.equal(file.text,issue.replace('- [Маяк](https://example.org/book)', '- [x] [Маяк](https://example.org/book)'));
  await action('Винил');
  assert.equal(await radar.locator('a:visible').getAttribute('href'),'https://example.org/lp');
  await action('Уже есть · Маяк · Винил');
  await radar.getByText('Маяк · Винил · Уже есть').waitFor();
  await radar.getByRole('button',{name:'Посмотрел · Маяк'}).waitFor();
  await action('Вернуть · Маяк · Книга');
  await action('Книги');
  await radar.getByRole('button',{name:'Прочитал · Маяк'}).waitFor();
  assert.equal(file.text,issue.replace('- [Маяк](https://example.org/lp)', '- [x] [Маяк](https://example.org/lp)'));
});

test('a new browser can select previously authorised sources without Picker or persistent storage', async t => {
  const {state,open} = await fixture(browser,t);
  state.pickerDown = true;
  const page = await open({tabs:true});
  page.setDefaultTimeout(6000);
  const files = [
    ['tasks','To Do now.md','- [ ] Позвонить'], ['inbox','Мысли.md','Мысль'],
    ['issue','Releases_Radar.md',sample], ['review','Последний разбор.md','## Разбор 2026-12-19\nЕсть ответ'],
    ['ideas','To Do then.md','- Отложить'], ['other','To Do then.md','- Похожий файл']
  ];
  for (const [id,name,text] of files) state.files.set(id,{name,text,version:1});
  const rows = files.map(([id,name]) => ({id,name}));
  state.listPage = token => token ? {files:rows.slice(-1)} : {files:rows.slice(0,-1),nextPageToken:'more'};
  await page.locator('#connect').click();
  await page.locator('#find-files').click();
  await page.locator('#open-files').waitFor();
  assert.equal(await page.locator('#found-files input').count(),4);
  assert.deepEqual(state.mediaReads,[]);
  await page.getByLabel('Мысли.md',{exact:true}).uncheck();
  await page.locator('#open-files').click();
  await page.locator('#today-tasks').getByText('Позвонить').waitFor();
  await page.locator('#review > summary').click();
  await page.locator('#review').getByText('Есть ответ').waitFor();
  await page.locator('#page-menu a[href="#radar"]').click();
  await page.locator('#radar-issue').waitFor();
  assert.deepEqual([...new Set(state.mediaReads)].sort(),['issue','review','tasks']);
  assert.equal(await saved(page),null);
  await page.locator('#page-menu a[href="#connection"]').last().click();
  await page.locator('#disconnect').click();
  assert.equal(await page.locator('#found-files input, #radar a').count(),0);
  assert.equal(await saved(page),null);
  assert.deepEqual(state.errors,[]);
});

test('a refused file in quick start is not silently bound or opened', async t => {
  const {state,open} = await fixture(browser,t);
  state.listPage = () => ({files:[{id:'blocked',name:'To Do now.md'}]});
  state.files.set('blocked',{name:'To Do now.md',text:'- Тест',version:1,refusal:{status:403,reason:'insufficientFilePermissions'}});
  const page = await open({tabs:true});
  page.setDefaultTimeout(6000);
  await page.locator('#connect').click();
  await page.locator('#find-files').click();
  await page.locator('#open-files').click();
  await page.locator('#find-info').filter({hasText:'Не удалось открыть'}).waitFor();
  assert.deepEqual(state.mediaReads,[]);
  assert.equal(await saved(page),null);
  assert.equal(state.patches,0);
});

test('reannouncing a wish above its original row keeps the chosen edition until unmarked', async t => {
  const {page,go,pick} = await setup(t);
  await go('radar');
  const issue = sample.replace('## Уже вышло','## Уже вышло\r\n- [Маяк](https://example.org/repeat) · 19.12.2026 · Кино · Повтор');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',issue.replace('- [Маяк](https://example.org/movie)', '- [♥] [Маяк](https://example.org/movie)'));
  await page.getByRole('button',{name:/Хотелки · 1/}).click();
  assert.equal(await page.locator('#radar a:visible').getAttribute('href'),'https://example.org/movie');
  await page.getByRole('button',{name:'В хотелках · Маяк'}).click();
  await page.locator('#radar-status').filter({hasText:'Убрано'}).waitFor();
  assert.equal(file.text,issue);
});

test('wishlist round trip preserves bytes, drafts a dated task once, and keeps the source', async t => {
  const {page,go,pick,tasks} = await setup(t);
  await go('radar');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',sample);
  const action = name => page.locator('#radar').getByRole('button',{name}).click();
  await action('Хочу · Маяк');
  await action('Хотелки');
  assert.equal(await page.locator('#radar a:visible').count(),1);
  const wished = sample.replace('- [Маяк]', '- [♥] [Маяк]');
  assert.equal(file.text,wished);
  await action('В планы · Маяк');
  await page.locator('#task-add-form [data-when=tomorrow]').click();
  assert.equal((await saved(page)).taskDraft.text,'Посмотреть «Маяк»');
  await page.locator('#task-add').click();
  await page.locator('#task-status').filter({hasText:'20.12.2026'}).waitFor();
  await go('radar');
  await action('В планы · Маяк');
  await page.locator('#radar-status').filter({hasText:'уже есть'}).waitFor();
  assert.equal(tasks.text.split('Посмотреть «Маяк»').length,2);
  assert.equal(file.text,wished);
  await action('В хотелках · Маяк');
  await page.locator('#radar-status').filter({hasText:'Убрано'}).waitFor();
  assert.equal(file.text,sample);
  file.text = sample.replace('Маяк','Изменено');
  file.version++;
  await action('В планы · Маяк');
  await page.locator('#radar-status').filter({hasText:'Релиз изменился'}).waitFor();
  assert.ok(!(await saved(page)).taskDraft);
});

test('radar marks survive refresh, suppress a reannounced title and allow restoration without changing other bytes', async t => {
  const {page, go, pick, tasks} = await setup(t);
  await go('radar');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',sample);
  const action = name => page.getByRole('button',{name}).click();
  await action('Посмотрел · Маяк');
  await page.locator('#radar-hidden summary').click();
  await page.locator('#radar-hidden').getByText('Маяк · Посмотрел').waitFor();
  assert.equal(file.text,sample.replace('- [Маяк]', '- [x] [Маяк]'));
  await action('Вернуть · Маяк');
  await page.locator('#radar a').filter({hasText:'Маяк'}).waitFor();
  assert.equal(file.text,sample);
  await action('Неинтересно · Маяк');
  await action('Уже знаю · Зима');
  await page.locator('#radar-issue').filter({hasText:'Все релизы скрыты'}).waitFor();
  assert.equal(file.text,sample.replace('- [Маяк]', '- [-] [Маяк]').replace('- [Зима', '- [~] [Зима'));
  assert.equal(await page.locator('#projects [data-cards]').getByText(/Маяк/).count(),0);
  file.text += '\r\n- [Маяк](https://example.org/different) · 23.12.2026 · Кино · Повтор' +
    '\r\n- [Зима · 2 сезон](https://example.org/show) · 15.02.2027 · Сериал · Новый сезон';
  file.version++;
  await page.reload();
  await page.locator('#connect').click();
  await go('radar');
  await page.locator('#radar a').filter({hasText:'2 сезон'}).waitFor();
  assert.equal(await page.locator('#radar a').count(),1);
  assert.equal(await page.locator('#radar-hidden li').count(),2);
  assert.equal(tasks.version,1);
});

test('radar refuses a concurrent update and honours read-only access', async t => {
  const {page, go, pick, state} = await setup(t);
  await go('radar');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',sample);
  state.beforeTaskWrite = current => {
    current.text += '\r\nПравка из Obsidian';
    current.version++;
    current.canEdit = false;
  };
  await page.getByRole('button',{name:'Неинтересно · Маяк'}).click();
  await page.locator('#radar-status').filter({hasText:'Радар изменился'}).waitFor();
  assert.equal(file.text, sample + '\r\nПравка из Obsidian');
  assert.equal(state.patches,0);
  assert.equal(await page.locator('#radar button:not(.plan-release):not(.buy)').count(),0);
  assert.equal(await page.locator('#radar button.buy').count(),2);
  await page.getByRole('button',{name:'В планы · Маяк'}).click();
  await page.locator('#task-text').waitFor();
  assert.equal((await saved(page)).taskDraft.text,'Посмотреть «Маяк»');
  assert.equal(state.patches,0);
});

test('a comment cannot redirect a radar mark to an unrelated line', async t => {
  const {page, go, pick, state} = await setup(t);
  await go('radar');
  const tricky = sample.replace('- [Маяк]', '<!--\r\n- [Черновик] -->- [Маяк]');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',tricky);
  await page.getByRole('button',{name:'Посмотрел · Маяк'}).click();
  await page.locator('#radar-status').filter({hasText:'разметку'}).waitFor();
  assert.equal(file.text,tricky);
  assert.equal(state.patches,0);
});

test('a lost response cannot duplicate a radar mark', async t => {
  const {page, go, pick, state} = await setup(t);
  await go('radar');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',sample);
  state.loseReply = true;
  await page.getByRole('button',{name:'Посмотрел · Маяк'}).click();
  await page.locator('#radar-status').filter({hasText:'подтвердить'}).waitFor();
  await page.getByRole('button',{name:'Посмотрел · Маяк'}).click();
  await page.locator('#radar-hidden summary').waitFor();
  assert.equal(file.text,sample.replace('- [Маяк]', '- [x] [Маяк]'));
  assert.equal(state.patches,1);
});

test('slow radar writes keep navigation and other cards usable, then show verified cards in Notes', async t => {
  const {page, ctx, state, go, pick} = await setup(t);
  await go('radar');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',sample);
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  await ctx.route('**/upload/drive/v2/files/**', async route => {
    if (route.request().method() === 'PUT') await hold;
    await route.fallback();
  });
  const first = page.getByRole('button',{name:'Хочу · Маяк'});
  const reads = state.mediaReads.length;
  try {
    await first.click();
    assert.ok(await first.isDisabled());
    await page.getByRole('button',{name:'Уже знаю · Зима'}).click();
    assert.equal(await page.locator('#radar article[aria-busy=true]').count(),2);
    await go('projects');
    assert.ok(await page.locator('#radar').isHidden());
    assert.ok(await page.locator('[data-section=projects]').isEnabled());
    assert.equal(state.patches,0);
    await go('today');
    await clickInMenu(page.locator('#today-refresh'));
    await page.locator('#status').filter({hasText:'Обзор обновлён'}).waitFor();
  } finally { resume(); }
  await go('radar');
  await page.locator('#radar-hidden summary').waitFor();
  assert.equal(file.text,sample.replace('- [Маяк]', '- [♥] [Маяк]').replace('- [Зима', '- [~] [Зима'));
  assert.equal(state.mediaReads.slice(reads).filter(id => id === 'fixture-radar').length,2);
  await page.locator('#radar-sources button').first().click();
  await page.locator('#reader-content .releases a:visible').waitFor();
  assert.equal(await page.locator('#reader-view').inputValue(),'cards');
  assert.match(await page.locator('#reader-content').innerText(),/В хотелках/);
  await page.locator('#reader-full').click();
  assert.match(await page.locator('#reader-content pre').innerText(),/https:\/\/example.org\/movie/);
  assert.equal(state.patches,2);
});

test('a competing edit cancels the pending marks without overwriting the note', async t => {
  const {page, ctx, state, go, pick} = await setup(t);
  await go('radar');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',sample);
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  await ctx.route('**/drive/v2/files/**', async route => {
    if (route.request().method() === 'GET') await hold;
    await route.fallback();
  });
  try {
    await page.getByRole('button',{name:'Хочу · Маяк'}).click();
    await page.getByRole('button',{name:'Уже знаю · Зима'}).click();
    file.text += '\r\nНовая строка';
    file.version++;
  } finally { resume(); }
  await page.locator('#radar-status').filter({hasText:'Остальные отметки не отправлены'}).waitFor();
  assert.equal(state.patches,0);
  assert.equal(file.text,sample + '\r\nНовая строка');
  file.refusal = {status:401, reason:'authError'};
  await page.getByRole('button',{name:'Хочу · Маяк'}).click();
  await page.getByRole('button',{name:'Подключиться снова'}).waitFor();
  assert.equal(await page.locator('#radar article').count(),0);
  assert.equal(await page.locator('#drive-until').textContent(),'');
  assert.equal(state.patches,0);
});

test('release covers are optional, restricted to public hosts and preserved on a verified mark', async t => {
  const {ctx, page, go, pick} = await setup(t);
  const cover = 'https://upload.wikimedia.org/sample.jpg';
  const requests = [];
  await ctx.route('https://upload.wikimedia.org/**', route => {
    const req = route.request();
    requests.push([req.url(), req.headers().referer, req.headers().authorization]);
    if (req.url() !== cover) return route.abort();
    return route.fulfill({contentType:'image/svg+xml', body:'<svg xmlns="http://www.w3.org/2000/svg" width="30" height="45"/>'});
  });
  const source = sample.replace('По книге', 'По книге <!-- cover: ' + cover + ' -->')
    .replace('Знакомый автор', 'Знакомый автор <!-- cover: https://upload.wikimedia.org/missing.jpg -->')
    + '\r\n- [Лес](https://example.org/new) · 02.2027 · Кино · Описание <!-- cover: https://upload.wikimedia.org.example.org/image.jpg -->';
  await go('radar');
  const file = await pick('#radar-pick','fixture-radar','Releases_Radar.md',source);
  const image = page.locator('#radar .cover img').first();
  await image.waitFor();
  await page.locator('#radar .upcoming .cover').waitFor({state:'detached'});
  assert.equal(await page.locator('#radar .cover').count(),1);
  assert.equal(await image.evaluate(img => img.naturalHeight),45);
  assert.deepEqual(requests.map(([url]) => url).sort(),['https://upload.wikimedia.org/missing.jpg',cover]);
  assert.ok(requests.every(([,ref,auth]) => !ref && !auth));
  await image.click();
  assert.equal(await page.locator('#radar .cover[open]').count(),1);
  await page.getByRole('button',{name:'Хочу · Маяк'}).click();
  await page.locator('#radar-status').filter({hasText:'Добавлено'}).waitFor();
  assert.equal(file.text,source.replace('- [Маяк]', '- [♥] [Маяк]'));
  await page.locator('#radar-sources button').first().click();
  await page.locator('#reader-content .cover img').first().waitFor();
  assert.doesNotMatch(await page.locator('#reader-content').innerText(), /cover:|wikimedia/);
});

const target = 'https://drive.google.com/file/d/test_latest/view';
const link = '[Полный разбор](' + target + ')';
const latest = '## Разбор 2026-12-19\n**Выжимка**\n### Разбор темы\nПодробнее\n';
test('a review comes from one latest valid issue and a single exact Drive line', () => {
  const older = '## Разбор 2026-12-18\nВчера\n' + link.replace('latest','old');
  for (const parts of [[latest + link,older], [older,latest + link]]) {
    assert.deepEqual(reviewPreview(parts.join('\r\n') + '\n## Разбор 2026-02-31\nНе дата'),
      {rows:['Выжимка\nПодробнее'],date:'19.12.2026',full:target});
  }
  for (const invalid of ['',link + '\n' + link.replace('latest','other'),link.replace('.com','.com.example'),
    link.replace('https','http'),link + '?x',link.replace('view','edit'),link.replace('google','goo<!-- -->gle'),
    '~~~\n' + link + '\n~~~','    ' + link, '<!--\n' + link + '\n-->', '%%\n' + link + '\n%%', '> ' + link]) {
    const issue = reviewPreview('---\n' + link + '\n---\n' + older + '\n' + latest + invalid);
    assert.equal(issue.full,undefined);
    assert.match(issue.rows[0],/Выжимка/);
  }
  assert.equal(reviewPreview(older + '\n## Разбор 2026-12-19\n').full,undefined);
  assert.equal(reviewPreview(link).full,undefined);
  assert.equal(reviewPreview(latest + '## Архив\n' + link).full,undefined);
});

test('even a denied full review opens separately and leaves day and draft intact', async t => {
  const {page,ctx,pick,state} = await setup(t);
  await ctx.route(target,r => r.fulfill({status:403,body:'Denied'}));
  await page.locator('#review > summary').click();
  await pick('[data-section=review]','review','Последний разбор.md',latest + link);
  await pick('#today-capture','inbox','Мысли.md','# Входящие');
  await page.locator('#thought').fill('Не потерять');
  await page.locator('#today-capture-close').click();
  await page.locator('.week:visible .day').nth(2).click();
  const before = await page.locator('#agenda').innerText();
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:800});
    const full = page.getByRole('link',{name:'Читать полный разбор ↗'});
    const [tab] = await Promise.all([ctx.waitForEvent('page',{timeout:7000}),full.click()]);
    await tab.waitForURL(target);
    assert.equal(await tab.evaluate(() => window.opener),null);
    assert.equal(await tab.locator('body').innerText(),'Denied');
    await tab.close();
    assert.equal((await saved(page)).draft.text,'Не потерять');
    assert.equal(await page.locator('#agenda').innerText(),before);
  }
  assert.equal(state.patches,0);
});

test('ideas exclude history descendants but keep namesakes and recheck before drafting', async t => {
  const markdown = '- Радар для поездок\n## История\n- Радар релизов\n### Передано проекту\n- Атлас\n- Отмена\n## Хобби\n- Атлас\n- [x] Снято';
  assert.deepEqual(activeIdeas(markdown),['Радар для поездок','Атлас']);
  assert.deepEqual(activeIdeas('## История идей\n- Готово'),[]);
  assert.equal(noteList(markdown).flatMap(g => g.items).length,6);
  const {page,go,pick,state} = await setup(t);
  await go('ideas');
  const file = await pick('[data-section=ideas]','fixture-d','To Do then.md',markdown);
  assert.equal(await page.locator('#idea-count').textContent(),'2');
  file.text = file.text.replace('## Хобби','### Готово');
  file.version++;
  await page.locator('#ideas li').filter({hasText:'Атлас'}).getByRole('button').click();
  await page.getByText('Идея изменилась. Обнови обзор.').waitFor();
  assert.ok(!(await saved(page)).taskDraft);
  assert.equal(state.patches,0);
});

test('Drive follows the active tab through cancellation and login without reopening the picker', async t => {
  const {page,go,pick,ctx,state} = await setup(t);
  await go('projects');
  await pick('[data-section=projects]', 'project-a', 'Мост.md', 'Место встречи');
  await go('ideas');
  await pick('[data-section=ideas]', 'ideas-a', 'To Do then.md', '- Экскурсия');
  await page.locator('#ideas li button').click();
  await page.locator('#task-text').fill('Моя экскурсия');
  const other = await ctx.newPage();
  other.setDefaultTimeout(6000);
  await other.goto(new URL('#ideas',page.url()).href);
  await other.locator('#status').filter({hasText:'идеи'}).waitFor();
  for (const [name,hint] of [['today','мысль'],['week','неделю'],['projects','проектов']]) {
    await other.locator('nav a[href="#'+name+'"]').press('Enter');
    await other.locator('#status').filter({hasText:hint}).waitFor();
  }
  await other.evaluate(() => gis.cancel = true);
  await other.locator('#connect').press('Enter');
  await other.locator('nav a[href="#ideas"]').press('Enter');
  await other.locator('#status.error').filter({hasText:'закрыто'}).waitFor();
  await other.locator('nav a[href="#projects"]').press('Enter');
  await other.locator('#page-menu a[href="#connection"]').click();
  await other.evaluate(() => gis.cancel = false);
  await other.locator('#connect').click();
  await other.locator('#projects').getByText('Место встречи').waitFor();
  assert.equal(await other.evaluate(() => pickTest.opens),0);
  assert.equal((await saved(other)).taskDraft.text,'Моя экскурсия');
  state.files.get('project-a').refusal = {status:401};
  await other.locator('#projects .card-link').click();
  await other.locator('#status.error').waitFor();
  await other.locator('nav a[href="#projects"]').click();
  assert.equal(await other.locator('#projects [data-cards]').isVisible(),false);
  delete state.files.get('project-a').refusal;
  await other.locator('#connect').click();
  await other.locator('#projects').getByText('Место встречи').waitFor();
  assert.equal((await saved(other)).taskDraft.text,'Моя экскурсия');
  assert.equal(state.patches,0);
});

test('undo restores only this project and rereads it, including failure and retry', async t => {
  const {page,go,pick,state} = await setup(t);
  await go('projects');
  const file = await pick('[data-section=projects]','project-a','Река.md','Берег '.repeat(60));
  await page.locator('#projects').getByText('Читать полностью →').waitFor();
  await page.locator('#projects .detach').press('Enter');
  assert.equal(await page.locator('[data-undo]:focus').count(),1);
  await pick('[data-section=projects]','project-b','Озеро.md','Второй проект');
  file.refusal = {status:404};
  await page.locator('[data-undo]').press('Enter');
  await page.locator('#projects').getByText(/Нет доступа к файлу/).waitFor();
  assert.doesNotMatch(await page.locator('#projects').innerText(),/Берег/);
  delete file.refusal;
  file.text = 'Новый маршрут';
  file.version++;
  await page.locator('#projects .retry-card').click();
  await page.locator('#projects').getByText('Новый маршрут').waitFor();
  assert.match(await page.locator('#projects').innerText(),/Второй проект/);
  assert.equal((await saved(page)).notes.filter(n => n.section === 'projects').length,2);
  assert.equal(state.patches,0);
});

test('a renamed task source gives the same recovery steps on both tabs without reading its contents', async t => {
  const {page, go, tasks, state} = await setup(t);
  await go('week');
  await page.locator('.week .day').nth(1).click();
  const trip = page.locator('#agenda').getByText('Поездка');
  await trip.waitFor();
  const reads = state.mediaReads.length;
  tasks.name = 'Check-To Do now.md';
  await page.locator('#agenda-retry').click();
  const error = page.locator('#agenda-task-status.error');
  await error.waitFor();
  const message = await error.innerText();
  assert.match(message, /Верни.*To Do now\.md.*Обновить дела.*выбери/i);
  assert.doesNotMatch(message, /Мысли|My-Day-test|шаблон/);
  assert.equal(state.mediaReads.length, reads);
  assert.equal(await trip.count(), 0);
  await go('today');
  assert.equal(await error.innerText(), message);
  tasks.name = 'To Do now.md';
  await page.locator('#agenda-retry').click();
  await trip.waitFor();
  assert.equal(await error.count(), 0);
  assert.equal(state.patches, 0);
});

test('week keeps independent read times, refuses late events and retries just the failed source', async t => {
  const {page,ctx,go,tasks,state} = await setup(t);
  let fail = false, calls = 0, release;
  await ctx.route('https://www.googleapis.com/calendar/v3/**',async route => {
    const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, OPTIONS'};
    if (route.request().method() === 'OPTIONS') return route.fulfill({status:204,headers});
    calls++;
    if (calls === 1) await new Promise(resolve => release = resolve);
    return route.fulfill({headers,status:fail ? 503 : 200,json:{items:[{summary:'Встреча',start:{date:'2026-12-19'},end:{date:'2026-12-20'}}]}});
  });
  await go('week');
  const stamp = page.locator('#agenda-task-status');
  await stamp.filter({hasText:'12:00'}).waitFor();
  await page.locator('#calendar-connect').click();
  await page.locator('#calendar-status').filter({hasText:'Загружаю'}).waitFor();
  await page.locator('#next-week').click();
  await page.locator('#calendar-status').filter({hasText:'12:00'}).waitFor();
  release();
  await page.locator('#back-today').click();
  await page.locator('.appointment').waitFor();
  await ctx.clock.setFixedTime(new Date('2026-12-19T12:05:00'));
  tasks.refusal = {status:503};
  await go('today');
  await clickInMenu(page.locator('#today-refresh'));
  await page.locator('#status.error').waitFor();
  await go('week');
  await stamp.filter({hasText:/12:00.*устарев/}).waitFor();
  assert.equal(await page.locator('.appointment').count(),1);
  const before = calls;
  delete tasks.refusal;
  await page.locator('#agenda-retry').click();
  await stamp.filter({hasText:'12:05'}).waitFor();
  assert.equal(calls,before);
  assert.equal(await page.locator('#status.error').count(),0);
  const reads = state.mediaReads.length;
  fail = true;
  await page.locator('#calendar-connect').click();
  await page.locator('#calendar-status').filter({hasText:/12:05.*Не удалось/}).waitFor();
  assert.equal(await page.locator('.appointment').count(),0);
  await page.locator('.week .day').nth(1).click();
  await page.locator('#agenda').getByText('Поездка').waitFor();
  assert.equal(state.mediaReads.length,reads);
});
