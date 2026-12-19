import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {chromium} from 'playwright-core';
import {fixture, firstFile, notice, saved, original} from './browser.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

test('navigation stays accessible on phone and desktop', async t => {
  const {open} = await fixture(browser, t, {viewport:{width:360,height:800}});
  const page = await open({tabs:true});
  const menu = page.locator('#page-menu');
  const library = menu.getByRole('link', {name:'Заметки'});
  await library.waitFor();
  await library.click();
  assert.equal(new URL(page.url()).hash, '#library');
  assert.equal(await library.isVisible(), true);
  await page.setViewportSize({width:1024,height:800});
  await library.waitFor();
});

async function chooseForToday(page, id) {
  await page.evaluate(id => { pickTest.id = id; }, id);
  await page.locator('#today-capture').click();
}

async function inLibrary(page) {
  assert.equal(await page.locator('#notes > #capture').count(), 1);
  assert.equal(await page.locator('#today-capture-slot').isHidden(), true);
  assert.equal(await page.locator('#library-capture-back').isHidden(), true);
}

test('Today and the library share one editor, unsent thought and explicit Inbox', async t => {
  const {open, state} = await fixture(browser, t, {viewport: {width: 360, height: 800}});
  const page = await open();
  await firstFile(page, true);
  const inbox = {name: 'Мысли.md', text: '# Входящие\n', version: 1};
  state.files.set('inbox', inbox);
  await chooseForToday(page, 'inbox');
  const inline = page.locator('#today-capture-slot #thought');
  await inline.waitFor();
  assert.equal(await inline.evaluate(el => el === document.activeElement), true);
  assert.equal(await page.locator('#thought').count(), 1);
  const text = 'Проверить расписание перед встречей';
  await inline.fill(text);
  const draft = (await saved(page)).draft;
  assert.equal(draft.fileId, 'inbox');

  await page.locator('#today-capture-close').click();
  await inLibrary(page);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'today-capture');
  assert.equal(await page.locator('#notes #thought').inputValue(), text);
  assert.equal(await page.locator('#today-capture').textContent(), 'К черновику');
  await page.locator('#today-capture').click();
  await inline.waitFor();
  await page.locator('#library-capture-back').click();
  await inLibrary(page);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'thought');
  assert.deepEqual((await saved(page)).draft, draft);
  assert.equal(state.patches, 0);

  await page.locator('#today-capture').click();
  await page.locator('#today-capture-slot #save').click();
  await notice(page, 'подтверждено');
  assert.equal(state.patches, 1);
  assert.equal(inbox.text.split(text).length, 2);
  assert.equal(state.files.get('fixture-a').text, original);
  assert.equal(await inline.inputValue(), '');
});

test('a template draft keeps its address and leaving the session restores the library editor', async t => {
  const {open} = await fixture(browser, t);
  const page = await open();
  await firstFile(page, true);
  await page.locator('#thought').fill('Черновик тестового файла');
  await page.locator('#today-capture').click();
  await page.locator('#today-capture-slot #thought').waitFor();
  assert.equal((await saved(page)).draft.fileId, 'fixture-a');
  await page.locator('#disconnect').click();
  await inLibrary(page);
  assert.equal(await page.locator('#thought').inputValue(), 'Черновик тестового файла');
  page.once('dialog', d => d.accept());
  await page.locator('#forget').click();
  await inLibrary(page);
  assert.equal(await page.locator('#thought').inputValue(), '');
});

test('an unsuitable or read-only Inbox cannot open the Today editor', async t => {
  const {open, state} = await fixture(browser, t);
  const page = await open();
  await firstFile(page, true);
  await chooseForToday(page, 'fixture-a');
  await notice(page, 'Выбери Мысли.md');
  await inLibrary(page);
  state.files.set('read-inbox', {name: 'Мысли.md', text: '# Входящие\n', version: 1, canEdit: false});
  await chooseForToday(page, 'read-inbox');
  await notice(page, 'требуется право редактирования');
  await inLibrary(page);
  assert.equal(state.patches, 0);
});

test('losing edit access closes Today while retaining the draft for a later verified write', async t => {
  const {open, state} = await fixture(browser, t);
  const inbox = {name: 'Мысли.md', text: '# Inbox\n', version: 1, canEdit: true};
  state.files.set('inbox', inbox);
  const page = await open();
  await firstFile(page, true);
  await chooseForToday(page, 'inbox');
  const text = 'Дождаться доступа к файлу';
  await page.locator('#today-capture-slot #thought').fill(text);
  const draft = (await saved(page)).draft;
  inbox.canEdit = false;
  await page.locator('#refresh').click();
  await notice(page, 'требуется право редактирования');
  await inLibrary(page);
  assert.equal(await page.locator('#save').isDisabled(), true);
  assert.deepEqual((await saved(page)).draft, draft);
  assert.equal(state.patches, 0);

  inbox.canEdit = true;
  await page.locator('#refresh').click();
  await notice(page, 'актуальное содержимое');
  await page.locator('#today-capture').click();
  assert.equal(await page.locator('#today-capture-slot #thought').inputValue(), text);
  assert.equal(await page.locator('#save').isEnabled(), true);
});

test('forgetting in a second tab cancels an outstanding Today Inbox selection', async t => {
  const {ctx, open, state} = await fixture(browser, t);
  const page = await open();
  await firstFile(page, true);
  const second = await open();
  state.files.set('pending', {name: 'Мысли.md', text: '# Входящие\n', version: 1});

  let finishRead;
  const hold = new Promise(resolve => { finishRead = resolve; });
  const media = '**/drive/v3/files/pending?alt=media';
  await ctx.route(media, async route => { await hold; await route.fallback(); }, {times: 1});
  try {
    await Promise.all([page.waitForRequest(media), chooseForToday(page, 'pending')]);
    await second.locator('#forget').click();
    await notice(page, 'удалены в другой вкладке');
  } finally { finishRead(); }
  await page.waitForFunction(() => !document.getElementById('connect').disabled);
  await inLibrary(page);
  assert.equal(await page.locator('#thought').isDisabled(), true);
  assert.equal(state.patches, 0);
});

test('dashboard binds by id, reloads selected files and keeps future plans separate from today', async t => {
  const {open, state, ctx} = await fixture(browser, t);
  const page = await open({tabs:true});
  await page.clock.install({time:new Date('2026-12-19T12:00:00')});
  await page.reload();
  await firstFile(page, true);
  async function go(tab) {
    await page.locator('#page-menu nav a[href="#' + tab + '"]').click();
    await page.waitForFunction(key => document.body.dataset.view === key, tab);
  }
  await go('today');
  for (const id of ['library','projects','ideas','connection','notes','search','plans']) {
    assert.equal(await page.locator('#' + id).isVisible(), false);
  }
  async function pick(selector, id, name, text) {
    state.files.set(id, {name, text, version:1});
    await page.evaluate(value => { pickTest.id = value; }, id);
    await page.locator(selector).click();
    await page.locator('#reader-pick:enabled').waitFor({state:'attached'});
  }
  await pick('[data-day-pick="To Do now.md"]', 'list', 'To Do now.md', '- Общий список\n## 2026-12-19\n- [ ] Позвонить\n## 2026-12-20\n- [ ] Завтра на каток');
  assert.match(await page.locator('#agenda').innerText(), /Сегодня, 19 декабря/);
  await page.locator('.week .day').nth(1).click();
  assert.match(await page.locator('#agenda').innerText(), /Завтра на каток/);
  assert.doesNotMatch(await page.locator('#today-tasks').innerText(), /Завтра на каток/);
  assert.match(await page.locator('#today-tasks').innerText(), /Позвонить[^]*Без даты[^]*Общий список/);
  await go('ideas');
  await pick('[data-section=ideas]', 'ideas', 'To Do then.md', '- Маршрут\n- [x] Закрыто');
  await go('today');
  await page.locator('#review > summary').click();
  await pick('[data-section=review]', 'review', 'Архив.md', 'Исходное\n## Разбор 19.12\nИтог дня');
  await go('projects');
  await pick('[data-section=projects]', 'one', 'Поездка.md', 'Первый');
  await pick('[data-section=projects]', 'two', 'Поездка.md', 'Второй');
  await page.reload();
  await page.locator('#connect').click();
  await page.locator('#projects').getByText('Первый').waitFor();
  await go('ideas');
  assert.doesNotMatch(await page.locator('#ideas').innerText(), /Закрыто/);
  assert.match(await page.locator('#ideas').innerText(), /Маршрут/);
  await go('today');
  await page.locator('#review > summary').click();
  assert.match(await page.locator('#review').innerText(), /Итог дня/);
  assert.doesNotMatch(await page.locator('#review').innerText(), /Исходное/);
  state.files.get('review').text = '## Разбор 2026-12-20\nНовый итог';
  state.files.get('review').version++;
  await page.clock.fastForward(10 * 60 * 1000);
  await notice(page, 'Обзор обновлён');
  assert.match(await page.locator('#review').innerText(), /20\.12\.2026[^]*Новый итог/);
  await go('week');
  assert(await page.locator('#plans').isVisible());
  assert(await page.locator('#today-tasks').isHidden());
  await go('projects');
  const link = page.locator('#projects .card-link').filter({hasText:'one'});
  await link.click();
  await page.locator('#reader-link[href$="=one"]').waitFor();
  await page.locator('#reader-back').click();
  assert(await link.evaluate(el => el === document.activeElement));
  await page.locator('#projects .detach').first().click();
  assert.doesNotMatch(await page.locator('#projects').innerText(), /Первый/);
  assert.match(await page.locator('#projects').innerText(), /Второй/);
  await ctx.setOffline(true);
  await page.locator('#projects').getByText('Второй').waitFor({state:'hidden'});
  assert.equal(state.patches, 0);
});
