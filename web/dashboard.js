import {plainSummary, contentLines, noteList, firstPlanAction, activeIdeas, validDate} from './today.js?v=0.44.1';
import {addCover, markLabel, marks, parseRadar, RADAR, releaseCard, WISH} from './radar.js?v=0.43.0';
import {listed, parseShopping, SHOPPING, stages} from './shopping.js?v=0.43.0';

const $ = id => document.getElementById(id);

export function reviewPreview(content) {
  const raw = content.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  let latest = null, current = null;
  const fallback = [];
  for (const {literal, text, lineIndex} of contentLines(content)) {
    if (literal || !text.trim()) continue;
    if (/^ {0,3}#{1,2}(?:[ \t]|$)/.test(text)) {
      if (/^ {0,3}##[ \t]+Разбор(?:[ \t]|$)/iu.test(text)) fallback.length = 0;
      const iso = /^ {0,3}##[ \t]+Разбор[ \t]+(\d{4}-\d\d-\d\d)[ \t]*$/iu.exec(text)?.[1];
      current = validDate(iso) ? {iso, lines:[], links:new Set()} : null;
      if (current && (!latest || iso > latest.iso)) latest = current;
      else if (current && iso === latest?.iso) latest.ambiguous = true;
      continue;
    }
    if (/^\s*#/.test(text)) continue;
    if (/^ *\[Полный разбор\]\(/iu.test(text)) {
      const url = /^ {0,3}\[Полный разбор\]\((https:\/\/drive\.google\.com\/file\/d\/[a-zA-Z0-9_-]+\/view)\)[ \t]*$/.exec(raw[lineIndex])?.[1];
      current?.links.add(url);
      if (current && !url) current.ambiguous = true;
      continue;
    }
    (current?.lines ?? fallback).push(text.trim().replace(/^[-*]\s+(\[.\]\s+)?/, ''));
  }
  const rows = [plainSummary((latest?.lines ?? fallback).join('\n')) || 'Открыть заметку целиком'];
  if (!latest) return {rows};
  const full = !latest.ambiguous && latest.links.size === 1 ? [...latest.links][0] : undefined;
  return {rows, full, date:latest.iso.split('-').reverse().join('.')};
}

function preview(content, section) {
  if (section === 'review') return reviewPreview(content);
  if (section === 'ideas') return {rows:activeIdeas(content)};
  let text = firstPlanAction(content) || '';
  if (!text) {
    for (const line of contentLines(content)) {
      if (line.literal || /^\s*(#|<!--)/.test(line.text) || !line.text.trim()) continue;
      text += ' ' + line.text.trim().replace(/^[-*]\s+(\[.\]\s+)?/, '');
      if (text.length > 240) break;
    }
    text = text.trim();
  }
  return {truncated:text.length > 240, rows:[text.length > 240 ? text.slice(0, 239) + '…' : text || 'Открыть заметку целиком']};
}

export function initDashboard({onView, pick, open, detach, restore, retry, planIdea, planRelease, planPurchase, changeCard}) {
  document.querySelector('.hero').insertAdjacentHTML('afterbegin', scene());
  const theme = $('theme');
  function setTheme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    theme.setAttribute('aria-pressed', String(dark));
  }
  setTheme(matchMedia('(prefers-color-scheme: dark)').matches);
  theme.onclick = () => setTheme(theme.getAttribute('aria-pressed') !== 'true');
  const pages = ['today', 'week', 'ideas', 'projects', 'radar', 'shopping', 'library', 'notes', 'search', 'connection'];
  const aliases = new Map([['plans', 'week'], ['note-reader', 'library'], ['handoff-queue', 'notes']]);
  const layout = $('layout');
  function showPage() {
    const key = location.hash.slice(1);
    const page = aliases.get(key) ?? (pages.includes(key) ? key : 'today');
    const full = new URLSearchParams(location.search).get('layout') === 'full';
    const previous = document.body.dataset.view;
    document.body.dataset.view = full ? 'full' : page;
    if (previous) onView(document.body.dataset.view);
    layout.textContent = full ? 'Разделить по вкладкам' : 'Все разделы на одной странице';
    for (const link of document.querySelectorAll('#page-menu a:not(.brand)')) {
      if (link.hash === '#' + (page === 'notes' ? 'library' : page)) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (!full) window.scrollTo(0, 0);
  }
  function navigate(hash, replace = false) {
    if (location.hash !== hash) {
      if (replace) history.replaceState(null, '', hash);
      else history.pushState(null, '', hash);
    }
    showPage();
    if (document.body.dataset.view === 'full') $(hash.slice(1))?.scrollIntoView();
  }
  layout.onclick = () => {
    const url = new URL(location.href);
    if (url.searchParams.get('layout') === 'full') url.searchParams.delete('layout');
    else url.searchParams.set('layout', 'full');
    history.replaceState(null, '', url);
    showPage();
  };
  window.addEventListener('hashchange', showPage);
  showPage();

  const hints = {
    review: 'Подключи «Последний разбор.md» один раз. После следующего разбора обнови обзор.',
    ideas: 'Отложенные идеи из списка To Do then.',
    shopping: 'Выбери заметку «Что купить.md» на Диске. Покупки появятся здесь, а релизы можно будет добавлять кнопкой «Купить».',
    projects: 'Выбери заметку из папки Project. Можно добавить несколько проектов.'
  };
  const cards = new Map();
  // Only keep the detached binding, never a copy of the note or the whole device.
  const removed = new Map();
  function unbind(note) {
    if (!detach(note)) return;
    removed.set(note.id, note);
    render(note.section);
    undoButton(note.id)?.focus();
  }
  function undoButton(id) {
    return [...document.querySelectorAll('[data-undo]')].find(button => button.dataset.undo === id);
  }
  function showUndo(section, panel) {
    for (const note of removed.values()) {
      if (note.section !== section) continue;
      const radar = section === 'projects' && note.name === RADAR;
      const row = element('p', '«' + note.name + '» убрана из раздела. Файл в Drive не изменён. ');
      row.setAttribute('role', 'status');
      const button = element('button', 'Вернуть');
      button.dataset.undo = note.id;
      button.onclick = async () => {
        if (!restore(note)) return;
        await retry(note.id);
        const target = section === 'shopping' ? $('shopping-refresh') : radar ? $('radar-sources').querySelector('button') :
          [...panel.querySelectorAll('.card-link')].find(b => b.dataset.source === note.id);
        target?.focus();
      };
      row.append(button);
      (radar ? $('radar-sources') : panel).append(row);
    }
  }
  let sources = [], pickDisabled = true, openDisabled = true;
  const waiting = $('coddy-waiting');
  const journals = new Map();
  function renderQuestions() {
    const [id, count] = journals.size === 1 ? journals.entries().next().value : [];
    waiting.hidden = !count;
    waiting.dataset.noteId = count ? id : '';
    waiting.querySelector('strong').textContent = count || '';
  }
  const buttons = document.querySelectorAll('[data-section]');
  for (const button of buttons) button.onclick = () => pick(button.dataset.section);

  let pending = new Set(), planning = null, marksEnabled = false;
  let shoppingPending = new Set(), shoppingFilter = 'active';
  const purchaseButtons = new Map();
  function updatePending() {
    for (const item of document.querySelectorAll('#radar [data-line]')) {
      const saving = pending.has(Number(item.dataset.line));
      item.setAttribute('aria-busy', String(saving));
      item.toggleAttribute('data-planning', planning === Number(item.dataset.line));
      for (const button of item.querySelectorAll('button')) button.disabled = saving || item.hasAttribute('data-planning') || (openDisabled && (!marksEnabled || button.classList.contains('plan-release')));
    }
  }
  function controls(noPick, noOpen, allowMarks = marksEnabled) {
    marksEnabled = allowMarks;
    pickDisabled = noPick;
    openDisabled = noOpen;
    waiting.disabled = noOpen;
    for (const button of buttons) button.disabled = noPick;
    for (const button of document.querySelectorAll('[data-cards] button, #radar-sources button')) button.disabled = noOpen;
    for (const button of document.querySelectorAll('#radar-sources .detach')) button.disabled = noOpen || pending.size > 0;
    updatePending();
    $('shopping-refresh').disabled = noOpen || shoppingPending.size > 0;
    for (const button of $('shopping-source').querySelectorAll('button')) button.disabled = noOpen || shoppingPending.size > 0;
    for (const select of $('shopping').querySelectorAll('select')) {
      const saving = shoppingPending.has(Number(select.dataset.line));
      select.disabled = noOpen || saving;
      select.closest('article').setAttribute('aria-busy', String(saving));
    }
    refreshPurchaseButtons();
  }

  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }

  function shoppingSource() {
    const files = sources.filter(note => note.section === 'shopping' && note.name === SHOPPING);
    return files.length === 1 ? cards.get(files[0].id)?.shopping : null;
  }
  function refreshPurchaseButtons() {
    const data = shoppingSource();
    for (const [button, row] of purchaseButtons) {
      const existing = data && listed(data.rows, row);
      const saving = shoppingPending.has(row.category + ':' + row.title);
      button.textContent = saving ? 'Добавляю…' : existing ? 'В покупках →' : 'Купить';
      button.title = existing ? 'Открыть покупки' : !data ? 'Подключить список покупок' :
        !data.canEdit ? 'Список доступен только для чтения' : 'Добавить в Что купить.md без заказа';
      button.setAttribute('aria-label', button.textContent + ' · ' + row.title);
      button.disabled = saving || openDisabled || pending.has(row.lineIndex) || Boolean(data && !existing && !data.canEdit);
    }
  }

  function displayShopping() {
    const data = shoppingSource();
    if (!data) return;
    const panel = $('shopping').querySelector('[data-cards]');
    const filter = $('shopping-filters');
    filter.replaceChildren();
    const search = $('shopping-search').value.trim().toLowerCase();
    const matches = (row, stage) => stage === 'active' ? row.stage !== '#куплено' : row.stage === stage;
    for (const [stage, label] of [['active','Все активные'], ...stages]) {
      const count = data.rows.filter(row => matches(row, stage)).length;
      const button = element('button', label + ' · ' + count);
      button.setAttribute('aria-pressed', String(stage === shoppingFilter));
      button.onclick = () => {
        shoppingFilter = stage;
        displayShopping();
        filter.querySelector('[aria-pressed=true]').focus({preventScroll:true});
      };
      filter.append(button);
    }
    const rows = data.rows.filter(row => matches(row, shoppingFilter) &&
      [row.title, row.detail, ...row.links.map(link => link.name)].join(' ').toLowerCase().includes(search));
    const grid = element('div', '');
    grid.className = 'releases';
    panel.replaceChildren();
    if (!data.canEdit) panel.append(element('p','Список доступен только для чтения.'));
    if (!rows.length) panel.append(element('p', search ? 'Совпадений нет.' : 'Здесь пока нет покупок.'));
    if (shoppingFilter === '#ищу_в_москве' && rows.length) {
      panel.append(element('p', 'По субботам Радар проверяет наличие этих товаров в Москве. Чтобы проверить сейчас, нажми «Искать в Москве» — откроется Яндекс.'));
    }
    panel.append(grid);
    for (const row of rows) {
      const item = element('article','');
      item.dataset.category = row.category;
      item.dataset.stage = row.stage;
      item.dataset.purchase = row.lineIndex;
      item.tabIndex = -1;
      addCover(item, row);
      const heading = element('h3', row.title);
      item.append(element('small', stages.get(row.stage)), heading);
      if (row.detail) item.append(element('p',row.detail));
      const links = element('div','');
      links.className = 'shops';
      const targets = [...row.links];
      if (row.stage === '#ищу_в_москве') {
        targets.push({name:'Искать в Москве', href:'https://yandex.ru/search/?text=' + encodeURIComponent(row.title + ' купить в Москве')});
      }
      for (const target of targets) {
        const link = element('a',target.name + ' ↗');
        if (target.name === 'Искать в Москве') link.title = 'Искать эту покупку в Яндексе';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.href = target.href;
        if (target.name === row.title) heading.replaceChildren(link);
        else links.append(link);
      }
      if (links.children.length) item.append(links);
      const actions = element('div','');
      if (data.canEdit) {
        const select = element('select','');
        select.setAttribute('aria-label','Статус · ' + row.title);
        for (const [value, name] of stages) select.add(new Option(name, value));
        select.value = row.stage;
        select.dataset.line = row.lineIndex;
        select.onchange = () => {
          const mark = select.value;
          select.value = row.stage;
          changeCard({id:data.snapshot.meta.id, snapshot:data.snapshot, row}, mark);
        };
        actions.append(select);
      }
      if (row.stage !== '#куплено') {
        const plan = element('button','В планы');
        plan.title = 'Открыть черновик дела и выбрать дату';
        plan.onclick = () => planPurchase(data.snapshot.meta.id, row);
        actions.append(plan);
      }
      if (actions.children.length) item.append(actions);
      grid.append(item);
    }
    controls(pickDisabled, openDisabled);
  }
  $('shopping-search').oninput = displayShopping;

  function renderShopping(selected, panel) {
    const note = selected[0], data = shoppingSource();
    $('shopping-toolbar').hidden = !data;
    if (!data) $('shopping-filters').replaceChildren();
    $('shopping-status').textContent = '';
    const footer = $('shopping-source');
    footer.replaceChildren();
    $('shopping-refresh').hidden = selected.length !== 1;
    $('shopping-refresh').onclick = () => retry(note.id);
    $('shopping').querySelector('[data-section]').hidden = selected.length === 1;
    if (!note) {
      shoppingFilter = 'active';
      $('shopping-search').value = '';
      panel.append(element('p', hints.shopping));
    } else if (!data) {
      panel.append(element('p', selected.length > 1 ? 'Выбери один список покупок.' :
        cards.get(note.id)?.error || 'Читаю список покупок…'));
    } else displayShopping();
    if (note && selected.length === 1) {
      const view = element('button', 'Открыть ' + SHOPPING + ' →');
      view.onclick = () => open(note, () => footer.querySelector('button'));
      const remove = element('button','Отвязать список');
      remove.onclick = () => unbind(note);
      footer.append(view, remove);
    }
    showUndo('shopping', panel);
    controls(pickDisabled, openDisabled);
  }

  let radarFilter = 'Все';
  function renderRadar(selected) {
    const radar = $('radar');
    const files = selected.filter(note => note.name === RADAR);
    $('radar-pick').hidden = files.length > 0;
    $('radar-refresh').hidden = files.length !== 1;
    const links = $('radar-sources');
    links.replaceChildren();
    for (const note of files) {
      const view = element('button', 'Открыть заметку →');
      view.onclick = () => open(note, () => links.querySelector('button'));
      const remove = element('button', 'Отвязать ' + note.name + (files.length > 1 ? ' · ' + note.id : ''));
      remove.className = 'detach';
      remove.onclick = () => unbind(note);
      links.append(view, remove);
    }
    const data = files.length === 1 ? cards.get(files[0].id)?.radar : null;
    const list = radar.querySelector('.releases');
    const history = $('radar-hidden');
    const filters = $('radar-filters');
    purchaseButtons.clear();
    filters.replaceChildren();
    list.replaceChildren();
    history.querySelector('ul').replaceChildren();
    $('radar-status').textContent = '';
    radar.hidden = !data || !(data.visible.length + data.hidden.length);
    $('radar-empty').hidden = !radar.hidden;
    $('radar-empty').textContent = !files.length ? 'Выбери Releases_Radar.md один раз.' :
      files.length > 1 ? 'Подключено несколько подборок. Оставь одну.' :
      data ? 'В подборке пока нет релизов.' : cards.get(files[0].id)?.error || 'Обнови подборку, чтобы увидеть релизы.';
    history.hidden = !data?.hidden.length;
    if (history.hidden) {
      history.open = false;
      history.querySelector('summary').textContent = '';
    }
    if (radar.hidden) {
      radarFilter = 'Все';
      $('radar-issue').textContent = '';
      return;
    }
    const wishes = data.visible.filter(row => row.mark === WISH).length;
    const count = data.visible.length ? data.visible.length + ' в подборке' : 'Все релизы скрыты';
    $('radar-issue').textContent = [data.issue, count, wishes ? '♥ ' + wishes : ''].filter(Boolean).join(' · ');
    const editable = data.issue && data.canEdit;
    if (!editable) $('radar-status').textContent = 'Радар доступен только для чтения.';

    function action(row, mark, label) {
      const button = element('button', label);
      button.type = 'button';
      button.setAttribute('aria-label', [label, row.title, row.type].join(' · '));
      const target = {id:files[0].id, snapshot:data.snapshot, row};
      button.onclick = async () => {
        if (mark !== null) return changeCard(target, mark);
        planning = row.lineIndex;
        updatePending();
        try { await planRelease(target); }
        finally { planning = null; updatePending(); }
      };
      return button;
    }
    for (const group of ['Уже вышло', 'Скоро']) {
      const rows = data.visible.filter(entry => entry.group === group);
      if (!rows.length) continue;
      const column = element('div', '');
      if (group === 'Скоро') column.className = 'upcoming';
      column.append(element('h4', group));
      for (const row of rows) {
        const item = releaseCard(row);
        item.dataset.line = row.lineIndex;
        const buttons = element('div','');
        const plan = action(row, null, 'В планы');
        plan.className = 'plan-release';
        plan.setAttribute('aria-describedby', 'release-help');
        buttons.append(plan);
        const buy = element('button', 'Купить');
        buy.className = 'buy';
        buy.setAttribute('aria-describedby', 'release-help');
        purchaseButtons.set(buy, row);
        buy.onclick = () => {
          const data = shoppingSource();
          if (!data) return navigate('#shopping');
          const existing = listed(data.rows, row);
          if (!existing) return changeCard({id:data.snapshot.meta.id, snapshot:data.snapshot, row}, 'add');
          shoppingFilter = existing.stage === '#куплено' ? existing.stage : 'active';
          $('shopping-search').value = '';
          displayShopping();
          navigate('#shopping');
          const target = $('shopping').querySelector('[data-purchase="' + existing.lineIndex + '"]');
          target.focus({preventScroll:true});
          target.scrollIntoView({block:'center'});
        };
        buttons.prepend(buy);
        if (editable) {
          const wish = row.mark === WISH;
          const toggle = action(row, wish ? '' : WISH, wish ? '♥ В хотелках' : '♡ Хочу');
          toggle.setAttribute('aria-pressed', String(wish));
          toggle.setAttribute('aria-describedby', 'release-help');
          toggle.title = wish ? 'Убрать из хотелок' : 'Сохранить без даты';
          buttons.prepend(toggle);
          for (const mark of marks.keys()) buttons.append(action(row, mark, markLabel(row, mark)));
        }
        item.append(buttons);
        column.append(item);
      }
      list.append(column);
    }
    const categories = ['Кино и сериалы', 'Книги', 'Винил'].filter(name =>
      data.visible.some(row => row.category === name));
    if (wishes) categories.push('Хотелки');
    if (!categories.includes(radarFilter)) radarFilter = 'Все';
    if (categories.length > 1) {
      function select(name) {
        radarFilter = name;
        for (const button of filters.children) button.setAttribute('aria-pressed', String(button.value === name));
        for (const column of list.children) {
          for (const item of column.querySelectorAll('article')) {
            item.hidden = name === 'Хотелки' ? !item.hasAttribute('data-wish') :
              name !== 'Все' && item.dataset.category !== name;
          }
          column.hidden = !column.querySelector('article:not([hidden])');
        }
      }
      for (const name of ['Все', ...categories]) {
        const button = element('button', name === 'Хотелки' ? '♥ Хотелки · ' + wishes : name);
        button.type = 'button';
        button.value = name;
        button.onclick = () => select(name);
        filters.append(button);
      }
      select(radarFilter);
    }
    if (history.hidden) return;
    history.querySelector('summary').textContent = 'Скрытые · ' + data.hidden.length;
    for (const row of data.hidden) {
      const item = element('li','');
      item.dataset.line = row.lineIndex;
      item.append(element('span',[row.title, row.category === 'Кино и сериалы' ? '' : row.type, markLabel(row, row.mark)].filter(Boolean).join(' · ')));
      if (editable) item.append(action(row, '', 'Вернуть'));
      history.querySelector('ul').append(item);
    }
  }

  function render(section) {
    const panel = $(section).querySelector('[data-cards]');
    let selected = sources.filter(note => note.section === section);
    panel.replaceChildren();
    if (section === 'shopping') return renderShopping(selected, panel);
    if (section === 'projects') {
      renderRadar(selected);
      selected = selected.filter(note => note.name !== RADAR);
    }
    if (!selected.length) panel.append(element('p', hints[section]));
    if (section === 'review') {
      const button = document.querySelector('[data-section="review"]');
      $('review-date').textContent = cards.get(selected[0]?.id)?.date || '';
      button.textContent = selected.length ? 'Сменить источник' : 'Выбрать разбор';
    }
    for (const note of selected) {
      const cardData = cards.get(note.id);
      const rows = cardData?.rows;
      const card = document.createElement('div');
      const date = cardData?.date;
      const duplicate = selected.some(other => other.id !== note.id && other.name === note.name);
      const label = date ? 'Открыть выжимку' : note.name.replace(/\.md$/i, '');
      const title = element('button', label + (duplicate ? ' · ' + note.id : '') + '  →');
      title.dataset.source = note.id;
      title.className = 'card-link';
      title.onclick = () => open(note, () => Array.from(panel.querySelectorAll('.card-link'))
        .find(button => button.dataset.source === note.id));
      const remove = element('button', '× Убрать из раздела');
      remove.className = 'detach';
      remove.title = 'Убрать из раздела, оставить в заметках';
      remove.setAttribute('aria-label', 'Убрать из раздела «' + note.name + '»');
      remove.onclick = () => unbind(note);
      card.append(title);
      if (section === 'ideas' && rows?.length && !cardData.loading) {
        const draftHint = element('p', '«В дело» откроет черновик. Идея останется здесь. Запись только после подтверждения.');
        draftHint.id = 'idea-help';
        card.append(draftHint);
        const list = document.createElement('ul');
        for (const row of rows) {
          const item = element('li', '');
          const action = element('button', 'В дело');
          const hint = element('small', '');
          hint.setAttribute('role', 'status');
          action.type = 'button';
          action.setAttribute('aria-describedby', 'idea-help');
          action.onclick = () => planIdea(note, row, message => { hint.textContent = message; });
          item.append(element('span', row), action, hint);
          list.append(item);
        }
        card.append(list);
      } else {
        const empty = rows ? 'Нет открытых пунктов списка.' : cardData?.error || 'Открой заметку для чтения.';
        card.append(element('p', rows?.[0] ?? empty));
      }
      if (cardData?.full) {
        const link = element('a', 'Читать полный разбор ↗');
        link.href = cardData.full;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        card.append(link);
      }
      if (cardData?.error) {
        const again = element('button', 'Повторить чтение');
        again.className = 'retry-card';
        again.onclick = () => retry(note.id);
        card.append(again);
      } else if (section === 'projects' && rows && !cardData.loading) {
        card.append(element('strong', cardData.truncated ? 'Читать полностью →' : 'Открыть проект →'));
      }
      card.append(remove);
      panel.append(card);
    }
    showUndo(section, panel);
    if (section === 'ideas') $('idea-count').textContent = panel.querySelectorAll('li').length || '';
    if (section === 'projects') $('project-count').textContent = selected.length || '';
    controls(pickDisabled, openDisabled);
  }

  Object.keys(hints).forEach(render);
  return {
    controls, navigate,
    pending(lines, shopping) {
      if (shopping) shoppingPending = new Set(lines);
      else pending = new Set(lines);
      controls(pickDisabled, openDisabled);
    },
    snapshot(id) { return cards.get(id)?.radar?.snapshot ?? cards.get(id)?.shopping?.snapshot; },
    sources(notes) {
      for (const id of journals.keys()) {
        if (!notes.some(note => note.id === id && note.name === 'Tasks.md')) journals.delete(id);
      }
      renderQuestions();
      const next = notes.filter(note => note.section);
      let undoChanged = false;
      for (const [id, note] of removed) {
        if (!notes.some(n => n.id === id && n.name === note.name && !n.section) ||
            (note.section !== 'projects' && next.some(n => n.section === note.section))) {
          removed.delete(id);
          undoChanged = true;
        }
      }
      for (const note of sources) {
        if (!next.some(n => n.id === note.id && n.name === note.name && n.section === note.section)) cards.delete(note.id);
      }
      if (!undoChanged && JSON.stringify(next) === JSON.stringify(sources)) return;
      sources = next;
      Object.keys(hints).forEach(render);
    },
    show(meta, content) {
      if (meta.name === 'Tasks.md') {
        // Only a selected note with both journal sections can trigger the shortcut.
        const groups = noteList(content, {includeEmptyHeadings:true});
        const questions = groups.find(group => group.heading === 'Жду Никиту');
        if (questions && groups.some(group => group.heading === 'Кодди обещала')) {
          journals.set(meta.id, questions.items.filter(item => item.kind !== 'done' && !/^Пока нет[.!…]?$/iu.test(item.text)).length);
        } else journals.delete(meta.id);
        renderQuestions();
      }
      const note = sources.find(n => n.id === meta.id && n.name === meta.name);
      if (!note) return;
      const radar = note.section === 'projects' && note.name === RADAR;
      const previous = cards.get(note.id)?.radar?.snapshot ?? cards.get(note.id)?.shopping?.snapshot;
      if (previous && BigInt(previous.meta.version) > BigInt(meta.version)) return;
      if (note.section === 'shopping') {
        try {
          cards.set(note.id, {shopping:{...parseShopping(content), snapshot:{meta,content}, canEdit:meta.capabilities?.canEdit === true}});
        } catch (error) { cards.set(note.id, {error:error.message}); }
        render(note.section);
        return;
      }
      cards.set(note.id, radar ? {radar:{...parseRadar(content), snapshot:{meta,content}, canEdit:meta.capabilities?.canEdit === true}} : preview(content, note.section));
      render(note.section);
    },
    remove(id, error) {
      if (journals.delete(id)) renderQuestions();
      const note = sources.find(n => n.id === id);
      if (!note) return;
      const message = error?.access === 'file' ? 'Нет доступа к файлу. Проверь доступ в Drive или выбери файл заново.' :
        error ? 'Не удалось прочитать заметку.' : 'Читаю заметку…';
      cards.set(id, error ? {error:message} : {rows:[message], loading:true});
      render(note.section);
    },
    clear() {
      journals.clear();
      renderQuestions();
      planning = null;
      pending.clear();
      shoppingPending.clear();
      shoppingFilter = 'active';
      $('shopping-search').value = '';
      cards.clear();
      removed.clear();
      Object.keys(hints).forEach(render);
    },
    feedback(section, message) {
      render(section);
      if (message && section === 'projects' && document.body.dataset.view === 'radar') $('radar-status').textContent = message;
      else if (message) $(section).querySelector('[data-cards]').prepend(element('p', message));
    }
  };
}

// Static landscape from the design. No note content enters SVG markup.
function scene(){
 let seed=203;
 const rand=()=>((seed=seed*16807%2147483647)/2147483647);
 let pines='',ripples='';
 for(const [a,b,h,c,s] of [[324,689,135,'#658e80',.55],[455,647,154,'#386e63',.65],[902,1201,143,'#507e6b',.75],[975,1201,165,'#21554b',1],[1030,1201,217,'#123f39',1.6]]){
   const slope=a<700?-1:1;
   let path='M'+a+' '+(h+5);
   for(let x=a;x<=b;x+=3){
    const rel=(x-a)/(b-a), t=slope===1?rel:1-rel;
    const y=h-Math.pow(t,1.07)*(h===217?62:34)+3*Math.sin(x/21)+rand()*3;
    const tall=(4+rand()**3*27)*s*(.2+t);
    pines+='<use href="#fir" x="0" y="0" transform="translate('+x+' '+y.toFixed(1)+') scale('+(tall*.008).toFixed(3)+' '+(tall*.01).toFixed(3)+')" fill="'+c+'"/>';
    path+='L'+x+' '+y.toFixed(1);
   }
   pines+='<path fill="'+c+'" d="'+path+(slope>0 ? 'V235H'+(a+100)+'L'+(a+24)+' '+(h+12)+'l-58 -5' : 'l40 5 -90 9 49 2 -130 28H'+a)+'Z"/>';
 }
 for(let i=0;i<115;i++){
   const x=580+rand()*540,y=145+rand()*85;
   ripples+='<path d="M'+x.toFixed(0)+' '+y.toFixed(1)+'h'+(rand()*36+3).toFixed(0)+'" stroke="'+(rand()>.44?'#faf0cc':'#43847b')+'" opacity=".36"/>';
 }
 return `<svg class="scene" aria-hidden="true" viewBox="0 0 1200 229" preserveAspectRatio="none">
 <defs>
 <linearGradient id="morning" x2="0" y2="1"><stop stop-color="#f3d6b6"/><stop offset=".55" stop-color="#ffe9be"/><stop offset="1" stop-color="#f9d9a3"/></linearGradient>
 <linearGradient id="lake" x2=".16" y2="1"><stop stop-color="#fbe4b6"/><stop offset=".6" stop-color="#a8c8b2"/><stop offset="1" stop-color="#6da397"/></linearGradient>
 <linearGradient id="shine"><stop stop-color="#fff7cc" stop-opacity="0"/><stop offset=".5" stop-color="#fff5c7"/><stop offset="1" stop-color="#fff7cc" stop-opacity="0"/></linearGradient>
 <filter id="paper"><feTurbulence type="fractalNoise" baseFrequency=".56" numOctaves="3" stitchTiles="stitch"/></filter>
 <path id="fir" d="M0-100l-6 23 3-2-9 20 6-3-11 21 9-4-15 24 11-5-18 23 28-7v12h4v-12l28 7-17-23 10 5-15-24 9 4-11-21 6 3-9-20 3 2Z"/>
 </defs>
 <path fill="url(#morning)" d="M0 0h1200v229H0z"/>
 <circle cx="836" cy="78" r="48" fill="#fff4c9" opacity=".45"/>
 <circle cx="836" cy="78" r="40" fill="#fff9de"/>
 <g fill="#ffefd1" opacity=".74"><path d="M492 52q51-11 82-6 28-23 67-5 31 0 59 9Z"/><path d="M920 37q33-9 63-9 34-19 74-2l60 6Z"/><path d="M612 78q39-7 88-6l115 6Z"/></g>
 <path fill="#e0b99a" d="m365 77 97-21 88 24 46-11 27 6 26-7 54 23 31-8 50 14 25-5 34 8 59-24 12 3 22-10 46-6 55-23 93 38 80-31v112H300Z"/>
 <path fill="#c4b49a" d="m391 79 139-7 30 10 60-3 61 22 53-6 61 15 53-1 79-10 70-31 42 3 92-25 69 23v80H400Z"/>
 <path fill="#9ea993" d="m333 57 81-9 46 22 34-3 52 22 42 1 98 24 65-4 77 13 66-11 39-2 69-26 111-12 89-22v98H347Z"/>
 <path fill="#849e8d" d="M323 88q111-37 211 5l55 4 39 15 60 4 44 10 82 12 90-15 69-17 77-9 150-33v83H328Z"/>
 <path fill="#658c80" d="M1200 74q-52-16-144 15L950 124l-85 16h335Z"/>
 <path fill="url(#lake)" d="M0 137h1200v92H0z"/><path fill="url(#shine)" d="M805 137h60l77 92H739Z"/>
 ${ripples}
 <path fill="#497665" opacity=".65" d="m1200 141-274 10 87 6-42 5 130 11 99 9Z"/>
 <path fill="#5c8777" opacity=".7" d="M422 138l231 17-31 4 76 6-91 7 24 4-173 19Z"/>
 ${pines}
 <g fill="#15433c"><use href="#fir" transform="translate(1186 202) scale(1.4 1.9)"/><use href="#fir" transform="translate(1156 198) scale(1.1 1.55)"/><use href="#fir" transform="translate(1116 198) scale(.75 1.05)"/></g>
 <g stroke="#35534b" stroke-width="1.7" fill="none" stroke-linecap="round"><path d="M690 58q7 0 12 5 2-6 9-8m14-12q6-1 10 4 3-6 9-7m-1 25q5 0 8 4 3-5 8-6"/></g>
 <g transform="translate(877 183)"><path d="M-29-4Q0 2 29-4L19 2h-39Z" fill="#774333"/><path d="M-27 5h49m-37 3h19" stroke="#607f71"/><circle cy="-12" r="3.3" fill="#283f39"/><path d="M-5-1q0-11 5-9t5 9" fill="#ba602e"/><path d="m-12-10 25 15" stroke="#314e46" stroke-width="2"/></g>
 <path fill="#15433c" d="M0 139q242-78 477 17l109 29 62 6 24 10 48 8-53 7 79 13H0Z"/>
 <path filter="url(#paper)" opacity=".11" d="M0 0h1200v229H0z"/>
 </svg>`
}
