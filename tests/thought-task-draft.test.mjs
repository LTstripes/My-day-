import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {chromium} from 'playwright-core';
import {fixture, firstFile, releaseLabel, saved} from './browser.mjs';
import {recordBlock} from '../web/core.js';

const live = process.env.MY_DAY_THOUGHT_TASK_SMOKE === 'live';
const firstOp = '11111111-1234-4321-abcd-123456789abc';
const secondOp = '22222222-1234-4321-abcd-123456789abc';
let browser;
before(async () => { browser = await chromium.launch(live ? {channel:'chrome'} : {}); });
after(async () => { await browser?.close(); });

async function setup(t, blocks = '') {
  const {ctx, state, open} = await fixture(browser, t, {viewport:{width:360,height:800}, serviceWorkers:'block'});
  const inbox = state.files.get('fixture-a');
  inbox.text += blocks;
  const tasks = {name:'To Do now.md', text:'## Сегодня\n- [ ] Из списка\n', version:1};
  state.files.set('target', tasks);
  let page;
  if (live) {
    const site = 'https://ltstripes.github.io/My-day-/';
    await ctx.route(site + '**', route => route.continue());
    page = await ctx.newPage();
    await page.goto(site);
    await page.getByText(releaseLabel, {exact:true}).waitFor();
  } else page = await open();
  page.setDefaultTimeout(7000);
  await firstFile(page, true);
  async function chooseTasks() {
    await page.evaluate(() => { pickTest.id = 'target'; });
    const pick = page.locator('[data-day-pick="To Do now.md"]');
    if (!await pick.isVisible()) await pick.locator('xpath=ancestor::details[1]/summary').click();
    await pick.click();
    await page.locator('#today-tasks [data-body]').getByText(/Из списка/).first().waitFor();
  }
  return {page, state, inbox, tasks, chooseTasks, fromDay:page.locator('#today > [data-receipt="thought"] [data-thought-task]'),
    fromHistory:page.locator('#handoff-thought-task'), feedback:page.locator('#thought-task-state')};
}

test('confirmed thought opens its exact target draft from Today, even after choosing a namesake Inbox', async t => {
  const {page, state, inbox, tasks, chooseTasks, fromDay, feedback} = await setup(t);
  const thought = 'Уточнить часы работы музея', next = 'Следующая мысль в другой заметке';
  await page.locator('#thought').fill(thought);
  await page.locator('#save').click();
  await fromDay.click();
  await feedback.getByText(/Выбери свой список/).waitFor();
  assert.equal((await saved(page)).taskDraft, undefined);
  await page.evaluate(() => { pickTest.id = 'fixture-b'; });
  await page.locator('#pick').click();
  await page.waitForFunction(() => document.getElementById('known').value === 'fixture-b');
  await page.locator('#thought').fill(next);
  const otherDraft = (await saved(page)).draft;
  const written = inbox.text;
  await chooseTasks();
  await fromDay.focus();
  await fromDay.press('Enter');
  await page.locator('#task-status').getByText(/Мысль перенесена/).waitFor();
  assert.deepEqual((await saved(page)).taskDraft, {fileId:'target', text:thought, op:null});
  assert.deepEqual((await saved(page)).draft, otherDraft);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'task-text');
  assert.equal(state.patches, 1);
  await page.locator('#task-text').fill('Позвонить в музей');
  await page.locator('#task-add').click();
  await page.locator('#task-status').getByText(/подтверждено/).waitFor();
  assert.equal(state.patches, 2);
  assert.match(tasks.text, /- \[ \] Позвонить в музей/);
  assert.equal(inbox.text, written);
  assert.deepEqual((await saved(page)).draft, otherDraft);
});

test('chooses a phrase from the full older thought, matching the original text again after an external edit', async t => {
  const wanted = 'Сверить пересадку и номер поезда';
  const long = 'Первый абзац о поездке.\n\n' + 'Подробность. '.repeat(31) + '\n' + wanted;
  const answer = 'Совет помощника на ту же тему.';
  const blocks = recordBlock({op:firstOp,text:long}) + '\n<!-- my-day:assistant:' + firstOp + ' -->\n' + answer +
    '\n\n' + recordBlock({op:secondOp,text:'Самая свежая мысль.'});
  const {page, state, inbox, chooseTasks, fromHistory, feedback} = await setup(t, blocks.replaceAll('\n','\r\n'));
  await chooseTasks();
  await page.locator('#handoff-record').selectOption(firstOp);
  const excerpt = page.locator('#thought-task-text');
  async function chooseTail() {
    await fromHistory.click();
    await excerpt.waitFor();
    assert.equal((await excerpt.inputValue()).includes(answer), false);
    await excerpt.evaluate((field, text) => {
      const start = field.value.indexOf(text);
      field.setSelectionRange(start, start + text.length);
    }, wanted);
    await page.locator('#thought-task-apply').click();
  }
  await fromHistory.click();
  assert.equal(await excerpt.inputValue(), long);
  await page.locator('#thought-task-apply').click();
  await feedback.getByText(/до 300/).waitFor();
  await page.locator('#thought-task-close').click();
  inbox.text = inbox.text.replace('Первый абзац','Изменённый абзац');
  inbox.version++;
  await chooseTail();
  await feedback.getByText(/Мысль изменилась/).waitFor();
  assert.equal((await saved(page)).taskDraft, undefined);
  await chooseTail();
  await page.locator('#task-status').getByText(/Мысль перенесена/).waitFor();
  assert.deepEqual((await saved(page)).taskDraft, {fileId:'target',text:wanted,op:null});
  assert.equal(state.patches, 0);
});

test('a long confirmed receipt contains the complete thought and rejects a duplicate or changed origin', async t => {
  const {page, state, inbox, chooseTasks, fromDay, feedback} = await setup(t);
  await chooseTasks();
  const thought = 'Вступление\n\n' + 'Продолжение. '.repeat(35) + 'Финал';
  await page.locator('#thought').fill(thought);
  await page.locator('#save').click();
  await fromDay.click();
  const excerpt = page.locator('#thought-task-text');
  assert.equal(await excerpt.inputValue(), thought);
  const marker = inbox.text.match(/<!-- my-day:[\da-f-]+ -->/)[0];
  inbox.text += '\n' + marker + '\nФинал\n';
  inbox.version++;
  await excerpt.evaluate(field => field.setSelectionRange(field.value.length - 5, field.value.length));
  await page.locator('#thought-task-apply').click();
  await feedback.getByText(/неоднозначна/).waitFor();
  assert.equal((await saved(page)).taskDraft, undefined);
  assert.equal(await excerpt.isVisible(), false);
  assert.equal(state.patches, 1);
});

test('existing and submitted task drafts survive a transfer, and stale write access blocks creation', async t => {
  const {page, state, tasks, chooseTasks, fromHistory, feedback} = await setup(t, recordBlock({op:firstOp,text:'Открыть музей'}));
  await chooseTasks();
  tasks.canEdit = false;
  tasks.version++;
  await fromHistory.click();
  await feedback.getByText(/доступ на редактирование/).waitFor();
  assert.equal((await saved(page)).taskDraft, undefined);
  tasks.canEdit = true;
  tasks.version++;
  await chooseTasks();
  await page.locator('#task-entry summary').click();
  await page.locator('#task-text').fill('Начатое дело');
  const local = (await saved(page)).taskDraft;
  await fromHistory.click();
  await feedback.getByText(/Сначала закончи/).waitFor();
  assert.deepEqual((await saved(page)).taskDraft, local);
  state.loseReply = true;
  await page.locator('#task-add').click();
  await page.locator('#task-status').getByText(/неясен/).waitFor();
  const pending = (await saved(page)).taskDraft;
  assert.ok(pending.op && pending.version);
  await fromHistory.click();
  await feedback.getByText(/Сначала закончи/).waitFor();
  assert.deepEqual((await saved(page)).taskDraft, pending);
  assert.equal(state.patches, 1);
});
