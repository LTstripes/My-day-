import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {chromium} from 'playwright-core';
import {fixture, firstFile, releaseLabel, saved} from './browser.mjs';

const live = process.env.MY_DAY_PINNED_NOTES_SMOKE === 'live';
const published = 'https://ltstripes.github.io/My-day-/';
const name = 'Адреса.md';
const north = 'note-north', south = 'note-south';
let browser;
before(async () => { browser = await chromium.launch(live ? {channel: 'chrome'} : {}); });
after(async () => { await browser?.close(); });

async function setup(t, personal) {
  const {ctx, state, open} = await fixture(browser, t, {serviceWorkers: 'block', viewport: {width: 360, height: 760}});
  state.files.set(north, {name, text: 'Остановка на севере.', version: 1, canEdit: false});
  state.files.set(south, {name, text: 'Площадь на юге.', version: 1});
  let page;
  if (live) {
    await ctx.route(published + '**', route => route.continue());
    page = await ctx.newPage();
    assert.equal((await page.goto(published)).status(), 200);
    await page.getByText(releaseLabel, {exact: true}).waitFor();
  } else page = await open();
  await firstFile(page, personal);
  page.setDefaultTimeout(7500);
  const card = page.locator('#today-pinned-notes');
  const pin = page.locator('#reader-pin-note');
  async function pick(id) {
    await page.evaluate(value => { pickTest.id = value; }, id);
    await page.locator('#reader-pick').click();
    await page.locator('#reader-content').getByText(state.files.get(id).text).waitFor();
  }
  return {page, state, card, pin, pick};
}

async function press(button) {
  await button.focus();
  await button.press('Enter');
}

test('pins a read-only note, resolves namesakes, reloads fresh text and returns to the originating shortcut', async t => {
  const {page, state, card, pin, pick} = await setup(t, true);
  await page.locator('#thought').fill('Черновик поездки');
  await pick(north);
  await page.waitForLoadState('networkidle');
  const before = state.calls.length;
  await press(pin);
  await card.getByRole('button', {name: /Адреса/}).waitFor();
  assert.equal(state.calls.length, before);
  await pick(south);
  await pin.click();
  const northButton = card.getByRole('button', {name: /note-north/});
  const southButton = card.getByRole('button', {name: /note-south/});
  await southButton.waitFor();
  assert.deepEqual((await saved(page)).pinnedNoteIds, [north, south]);
  assert.doesNotMatch(JSON.stringify(await saved(page)), /Остановка на севере|Площадь на юге/);

  await page.reload();
  await page.locator('#connect').click();
  await northButton.waitFor();
  await page.waitForLoadState('networkidle');
  const external = 'Новый адрес на севере.';
  state.files.get(north).text = external;
  state.files.get(north).version++;
  const readCount = state.mediaReads.length;
  await press(northButton);
  await page.locator('#reader-content').getByText(external).waitFor();
  assert.deepEqual(state.mediaReads.slice(readCount), [north]);
  assert.equal(await page.locator('#reader-link').getAttribute('href'), 'https://drive.google.com/open?id=' + north);
  assert.equal(await page.evaluate(() => pickTest.opens), 0);
  await press(page.locator('#reader-back'));
  assert(await northButton.evaluate(el => document.activeElement === el));

  await press(northButton);
  await page.locator('#reader-content').getByText(external).waitFor();
  await pin.click();
  await press(page.locator('#reader-back'));
  assert.equal(await page.evaluate(() => document.activeElement.id), 'today-title');
  assert.equal(await card.getByRole('button').count(), 1);
  assert.deepEqual((await saved(page)).pinnedNoteIds, [south]);
  assert.equal(await page.locator('#thought').inputValue(), 'Черновик поездки');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(state.patches, 0);
});

test('shared mode pins only in the current tab and leaves no source after reload', async t => {
  const {page, state, card, pin, pick} = await setup(t, false);
  await pick(north);
  await pin.click();
  const shortcut = card.getByRole('button', {name: /Адреса/});
  await shortcut.waitFor();
  await press(shortcut);
  await page.locator('#reader-content').getByText('Остановка на севере.').waitFor();
  await press(page.locator('#reader-back'));
  assert(await shortcut.evaluate(el => document.activeElement === el));
  assert.equal(await saved(page), null);
  await page.reload();
  await page.locator('#connect').click();
  await page.waitForLoadState('networkidle');
  assert.equal(await card.isHidden(), true);
  assert.equal(await card.getByRole('button', {includeHidden: true}).count(), 0);
  assert.equal(await saved(page), null);
  assert.equal(state.patches, 0);
});
