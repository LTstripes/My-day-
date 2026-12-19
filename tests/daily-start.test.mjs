import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {chromium} from 'playwright-core';
import {fixture, releaseLabel, saved} from './browser.mjs';

const live = process.env.MY_DAY_DAILY_FLOW_SMOKE === 'live';
const published = 'https://ltstripes.github.io/My-day-/';
let browser;
before(async () => { browser = await chromium.launch(live ? {channel:'chrome'} : {}); });
after(async () => { await browser?.close(); });

async function start(t) {
  const {ctx, state, open} = await fixture(browser, t, {viewport:{width:360,height:800},serviceWorkers:'block'});
  let page;
  if (live) {
    await ctx.route(published + '**', route => route.continue());
    page = await ctx.newPage();
    assert.equal((await page.goto(published)).status(), 200);
  } else page = await open({tabs:true});
  await page.getByText(releaseLabel, {exact:true}).waitFor();
  state.files.set('inbox', {name:'Мысли.md',text:'# Мысли\n',version:1});
  state.files.set('tasks', {name:'To Do now.md',text:'## Сегодня\n- [ ] Купить билеты\n',version:1});
  assert.equal(await page.locator('#today').isVisible(), false);
  assert.equal(await page.locator('#plans').isVisible(), false);
  await page.locator('#connect').click();
  await page.locator('#welcome-title').waitFor();
  return {page,state};
}

test('first thought resumes the selected route after configuring Picker and opens an editable draft', async t => {
  const {page,state} = await start(t);
  await page.locator('#welcome-thought').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'key');
  await page.locator('#key').fill('AIza' + 'p'.repeat(35));
  await page.locator('#remember').check();
  await page.evaluate(() => { pickTest.id = 'inbox'; });
  await page.locator('#welcome-continue').click();
  await page.locator('#today-capture-slot #thought').waitFor();
  assert.equal(await page.evaluate(() => [document.activeElement.id, pickTest.query].join('/')), 'thought/Мысли.md');
  await page.locator('#thought').fill('Черновик поездки');
  assert.equal(state.patches, 0);
  await page.reload();
  assert.equal(await page.locator('#welcome').isVisible(), false);
  await page.locator('#connect').click();
  await page.locator('#today-capture').click();
  assert.equal(await page.locator('#thought').inputValue(), 'Черновик поездки');
  assert.equal((await saved(page)).draft.fileId, 'inbox');
});

test('shared first task opens only the chosen list, with its first item and quick actions in the phone viewport', async t => {
  const {page,state} = await start(t);
  await page.locator('#welcome-tasks').click();
  await page.locator('#key').fill('AIza' + 'p'.repeat(35));
  await page.evaluate(() => { pickTest.id = 'tasks'; });
  await page.locator('#welcome-continue').click();
  const first = page.locator('#today-tasks li[data-kind=open]').first();
  await first.waitFor();
  await page.waitForFunction(() => document.activeElement === document.querySelector('#today-tasks h3'));
  await page.evaluate(() => scrollTo(0,0));
  for (const entry of [first,page.locator('#today-capture'),page.locator('#today-new-task')]) {
    assert(await entry.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  }
  assert.deepEqual(state.mediaReads, ['tasks']);
  await page.locator('#today-new-task').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'task-text');
  await page.locator('#task-text').fill('Отложенный черновик');
  assert.equal(state.patches, 0);
  await page.reload();
  await page.locator('#welcome-settings').waitFor();
  assert.equal(await saved(page), null);
  assert.equal(await page.locator('#welcome-choices').isVisible(), false);
});
