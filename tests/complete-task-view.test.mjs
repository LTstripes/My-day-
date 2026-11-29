import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {after, before, test} from 'node:test';
import {chromium} from 'playwright-core';
import {fixture, firstFile, notice, saved, clickInMenu} from './browser.mjs';

const live = process.env.MY_DAY_TASK_SMOKE === 'live';
const published = 'https://ltstripes.github.io/My-day-/';
const taskSource = await readFile(new URL('./fixtures/To Do now.md', import.meta.url), 'utf8');
const checked = taskSource.replace('- [ ] Проверить фонарик', '- [x] Проверить фонарик');
assert.notEqual(checked, taskSource);
const taskId = 'day-tasks';
const cardSelector = '#today-tasks';
const draftText = 'Отдельная мысль для Inbox';
let browser;
before(async () => { browser = await chromium.launch(live ? {channel: 'chrome'} : {}); });
after(async () => { await browser?.close(); });

async function pick(page, id, selector) {
  await page.evaluate(fileId => { pickTest.id = fileId; }, id);
  await clickInMenu(page.locator(selector));
}

async function setup(t, canEdit = true) {
  const {ctx, open, state} = await fixture(browser, t, {serviceWorkers: 'block'});
  const tasks = {name: 'To Do now.md', text: taskSource, version: 1, canEdit};
  state.files.set(taskId, tasks);
  let page;
  if (live) {
    // Only the app comes from Pages. The fixture handles every request to Google.
    await ctx.route(published + '**', route => route.continue());
    page = await ctx.newPage();
    assert.equal((await page.goto(published)).status(), 200);
  } else {
    page = await open();
  }
  page.setDefaultTimeout(6000);
  await firstFile(page, true);
  await page.locator('#thought').fill(draftText);
  await pick(page, taskId, '[data-day-pick="To Do now.md"]');
  const card = page.locator(cardSelector);
  await card.locator('li').filter({hasText: 'Проверить фонарик'}).waitFor();
  return {ctx, page, state, tasks, card, openChecks: card.locator('[data-complete]')};
}

test('one click checks the selected source only after readback, leaving a pinned plan and Inbox draft in place', async t => {
  const {ctx, page, state, tasks, card, openChecks} = await setup(t);
  const plan = {name: 'Прогулка.md', text: '- [ ] Пройти маршрут', version: 1};
  state.files.set('plan-a', plan);
  await pick(page, 'plan-a', '#plan-pick');
  await page.locator('#plan-action').filter({hasText: 'Пройти маршрут'}).waitFor();
  await page.locator('#plan-pin').click();
  await page.locator('#today-plan-action').filter({hasText: 'Пройти маршрут'}).waitFor();
  const draft = (await saved(page)).draft;
  const inbox = {...state.files.get('fixture-a')};
  assert.equal(await openChecks.count(), 1);
  assert.equal(await card.locator('[data-kind=bullet] input').count(), 0);
  assert.equal(await page.locator('#today-plan [data-complete]').count(), 0);

  let readbackStarted, resumeRead;
  const started = new Promise(resolve => { readbackStarted = resolve; });
  const release = new Promise(resolve => { resumeRead = resolve; });
  await ctx.route('**/drive/v3/files/day-tasks?alt=media', async route => {
    if (state.patches) {
      readbackStarted();
      await release;
    }
    await route.fallback();
  });
  try {
    await openChecks.click();
    await Promise.race([started, page.locator('#status').filter({hasText: 'Дело выполнено'}).waitFor()]);
    assert.equal(tasks.text, checked);
    assert.equal(await openChecks.isDisabled(), true);
    assert.equal(await openChecks.isChecked(), false);
    assert.doesNotMatch(await page.locator('#status').textContent(), /отметка подтверждена/i);
    await page.locator('#today-title').focus();
  } finally { resumeRead(); }
  await notice(page, 'Отметка подтверждена чтением');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'today-title');
  assert.equal(await openChecks.count(), 0);
  assert.equal(await card.locator('[data-open]').getAttribute('href'), 'https://drive.google.com/open?id=day-tasks');
  assert.match(await card.textContent(), /Выполнено задач: 2/);
  assert.equal(state.patches, 1);
  assert.deepEqual(state.files.get('fixture-a'), inbox);
  assert.equal(plan.version, 1);
  assert.equal((await saved(page)).pinnedPlanId, 'plan-a');
  assert.deepEqual((await saved(page)).draft, draft);
  assert.equal(await page.locator('#thought').inputValue(), draftText);
});

test('reopen is offered in expanded, editable completed rows and reads back exactly the selected duplicate', async t => {
  const {page, state, tasks, card} = await setup(t);
  const same = 'Подготовить рюкзак';
  tasks.text += '<!-- my-day:task:786c81b9-ad3e-48e5-9350-019745c6c072 -->\r\n- [X] ' + same + '\r\n';
  tasks.version++;
  await clickInMenu(page.locator('#today-refresh'));
  const summary = card.locator('[data-body] summary');
  await summary.filter({hasText:'Выполнено задач: 2'}).waitFor();
  const checkedBoxes = card.getByRole('checkbox', {name:same, checked:true, exact:true});
  assert.equal(await card.locator('[data-reopen]').count(), 0);
  await summary.press('Enter');
  await checkedBoxes.last().waitFor();
  assert.equal(await checkedBoxes.count(), 2);
  const before = tasks.text;
  await checkedBoxes.nth(1).press('Space');
  await notice(page, 'Возврат подтверждён чтением');
  assert.equal(tasks.text, before.replace('- [X] ' + same, '- [ ] ' + same));
  assert.equal(state.patches, 1);
  assert.equal(await checkedBoxes.count(), 1);
  assert.equal(await summary.textContent(), 'Выполнено задач: 1');
  assert.equal(await card.getByRole('checkbox', {name:same, checked:false, exact:true}).count(), 1);
  assert.equal((await saved(page)).draft.text, draftText);
  tasks.canEdit = false;
  await checkedBoxes.click();
  await notice(page, /право редактирования/i);
  assert.equal(await card.locator('[data-reopen]').count(), 0);
  assert.equal(state.patches, 1);
});

test('Space moves focus through the open checkboxes, then to the completed disclosure', async t => {
  const {page, state, tasks, card} = await setup(t);
  tasks.text = '## Сегодня\n- [ ] Первая\n- Обычный пункт\n- [ ] Вторая\n- [ ] Третья';
  tasks.version++;
  await clickInMenu(page.locator('#today-refresh'));
  const first = card.getByRole('checkbox', {name:'Первая', checked:false});
  await first.focus();
  await page.keyboard.press('Space');
  for (const name of ['Вторая','Третья']) {
    await page.waitForFunction(expected => document.activeElement.labels?.[0]?.textContent === expected, name);
    await page.keyboard.press('Space');
  }
  const summary = card.locator('[data-body] summary');
  await page.waitForFunction(() => document.activeElement.tagName === 'SUMMARY' && document.activeElement.textContent === 'Выполнено задач: 3');
  assert.equal(state.patches, 3);
  await summary.press('Enter');
  const last = card.getByRole('checkbox', {name:'Третья', checked:true});
  await last.press('Space');
  await page.waitForFunction(() => document.activeElement.labels?.[0]?.textContent === 'Вторая');
  assert.equal(await card.getByRole('checkbox', {name:'Третья', checked:false}).count(), 1);
});

test('a lost write reply without any plan can be reconciled by refresh without another write', async t => {
  const {page, state, tasks, card, openChecks} = await setup(t);
  state.loseReply = true;
  await openChecks.click();
  await notice(page, /не удалось связаться/i);
  assert.equal(tasks.text, checked);
  assert.doesNotMatch(await page.locator('#status').textContent(), /отметка подтверждена/i);
  const reads = state.mediaReads.length;
  await clickInMenu(page.locator('#today-refresh'));
  await card.filter({hasText: 'Выполнено задач: 2'}).waitFor();
  await notice(page, 'Обзор обновлён из Drive.');
  assert.equal(await page.locator('#status').evaluate(el => el.classList.contains('error')), false);
  assert(state.mediaReads.slice(reads).includes(taskId));
  assert.equal(await openChecks.count(), 0);
  assert.equal(state.patches, 1);
  assert.equal(await page.locator('#thought').inputValue(), draftText);
});

test('refresh keeps a source failure visible while another Today source loads successfully', async t => {
  const {page, state, tasks, card} = await setup(t);
  state.files.set('focus', {name: 'Now.md', text: '# Now\nФокус', version: 1});
  await pick(page, 'focus', '[data-day-pick="Now.md"]');
  await page.locator('#today-context').filter({hasText: 'Фокус'}).waitFor();
  tasks.refusal = {status: 403, reason: 'appNotAuthorizedToFile'};
  await clickInMenu(page.locator('#today-refresh'));
  await notice(page, 'Не удалось обновить весь обзор');
  assert.match(await card.textContent(), /403/);
  assert.equal(await page.locator('#status').evaluate(el => el.classList.contains('error')), true);
});

test('a concurrent edit yields 412, refreshes the card, and a new click marks the chosen row', async t => {
  const {page, state, tasks, card, openChecks} = await setup(t);
  const updated = '- [ ] Проверить батарейки\n' + taskSource;
  state.beforeTaskWrite = file => {
    file.text = updated;
    file.version++;
    delete state.beforeTaskWrite;
  };
  await openChecks.click();
  await notice(page, /список изменился/i);
  assert.equal(state.patches, 0);
  assert.equal(tasks.text, updated);
  assert.equal(await openChecks.count(), 2);
  assert.deepEqual(await openChecks.evaluateAll(inputs => inputs.map(input => input.checked)), [false, false]);
  await page.waitForFunction(() => document.activeElement.labels?.[0]?.textContent === 'Проверить фонарик');
  await page.keyboard.press('Space');
  await notice(page, 'Отметка подтверждена чтением');
  assert.equal(tasks.text, '- [ ] Проверить батарейки\n' + checked);
  const batteries = card.getByRole('checkbox', {name: 'Проверить батарейки', checked:false});
  await batteries.waitFor();
  state.beforeTaskWrite = file => { file.text = file.text.replace('Проверить батарейки','Убрать фонарик'); file.version++; };
  await batteries.press('Space');
  await notice(page, /список изменился/i);
  await page.waitForFunction(() => document.activeElement === document.querySelector('#today-tasks h3'));
  await page.keyboard.press('Space');
  assert.equal(await card.getByRole('checkbox', {name:'Убрать фонарик',checked:false}).count(), 1);
  assert.equal(state.patches, 1);
});

test('a read-only source stays readable without an action, including after write permission is revoked', async t => {
  const {page, state, tasks, card, openChecks} = await setup(t, false);
  assert.match(await card.textContent(), /только чтение/i);
  assert.equal(await openChecks.count(), 0);
  assert.equal(await card.getByRole('checkbox', {name:'Проверить фонарик'}).isDisabled(), true);
  tasks.canEdit = true;
  await clickInMenu(page.locator('#today-refresh'));
  await openChecks.waitFor();
  tasks.canEdit = false;
  await openChecks.click();
  await notice(page, /право редактирования/i);
  assert.equal(await openChecks.count(), 0);
  assert.equal(state.patches, 0);
  assert.equal(tasks.text, taskSource);
  assert.equal(await page.locator('#thought').inputValue(), draftText);
});
