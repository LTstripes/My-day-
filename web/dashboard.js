import {contentLines, firstPlanAction, noteList} from './today.js?v=0.34.0';
import {markLabel, marks, parseRadar, RADAR, WISH} from './radar.js?v=0.38.0';

const $ = id => document.getElementById(id);

function reviewDate(content) {
  let date = '';
  for (const {literal, text} of contentLines(content)) {
    const match = !literal && /^##\s+Разбор\s+(\d{4})-(\d{2})-(\d{2})\s*$/i.exec(text);
    if (match) date = match[3] + '.' + match[2] + '.' + match[1];
  }
  return date;
}

function excerpt(content, section) {
  let text = '';
  for (const line of contentLines(content)) {
    if (line.literal) continue;
    if (section === 'review' && /^#{1,6}\s+Разбор(?=\s|$)/iu.test(line.text)) {
      text = '';
      continue;
    }
    if (/^\s*(#|<!--)/.test(line.text) || !line.text.trim()) continue;
    text += ' ' + line.text.trim().replace(/^[-*]\s+(\[.\]\s+)?/, '');
    if (section !== 'review' && text.length > 160) break;
  }
  return text.trim();
}

function preview(content, section) {
  if (section === 'ideas') {
    const items = noteList(content).flatMap(group => group.items)
      .filter(item => item.kind !== 'done').map(item => item.text);
    return items;
  }
  const text = (section === 'projects' && firstPlanAction(content)) || excerpt(content, section);
  return [text.length > 240 ? text.slice(0, 239) + '…' : text || 'Открыть заметку целиком'];
}

export function initDashboard({pick, open, detach, planIdea, planRelease, onRelease}) {
  document.querySelector('.hero').insertAdjacentHTML('afterbegin', scene());
  const theme = $('theme');
  function setTheme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    theme.setAttribute('aria-pressed', String(dark));
  }
  setTheme(matchMedia('(prefers-color-scheme: dark)').matches);
  theme.onclick = () => setTheme(theme.getAttribute('aria-pressed') !== 'true');
  const pages = ['today', 'week', 'ideas', 'projects', 'library', 'notes', 'search', 'connection'];
  const aliases = new Map([['plans', 'week'], ['note-reader', 'library'], ['handoff-queue', 'notes']]);
  const layout = $('layout');
  function showPage() {
    const key = location.hash.slice(1);
    const page = aliases.get(key) ?? (pages.includes(key) ? key : 'today');
    const full = new URLSearchParams(location.search).get('layout') === 'full';
    document.body.dataset.view = full ? 'full' : page;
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
    projects: 'Выбери заметку из папки Project. Можно добавить несколько проектов.'
  };
  const cards = new Map();
  let sources = [], pickDisabled = true, openDisabled = true;
  const buttons = document.querySelectorAll('[data-section]');
  for (const button of buttons) button.onclick = () => pick(button.dataset.section);

  function controls(noPick, noOpen) {
    pickDisabled = noPick;
    openDisabled = noOpen;
    for (const button of buttons) button.disabled = noPick;
    for (const button of document.querySelectorAll('[data-cards] button, #radar button')) button.disabled = noOpen;
  }

  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }

  let radarFilter = 'Все';
  function renderRadar(selected) {
    const radar = $('radar');
    const files = selected.filter(note => note.name === RADAR);
    $('radar-pick').hidden = files.length > 0;
    const data = files.length === 1 ? cards.get(files[0].id)?.radar : null;
    const list = radar.querySelector('.releases');
    const history = $('radar-hidden');
    const filters = $('radar-filters');
    filters.replaceChildren();
    list.replaceChildren();
    history.querySelector('ul').replaceChildren();
    $('radar-status').textContent = '';
    radar.hidden = !data || !(data.visible.length + data.hidden.length);
    history.hidden = !data?.hidden.length;
    if (history.hidden) {
      history.open = false;
      history.querySelector('summary').textContent = '';
    }
    if (radar.hidden) {
      radarFilter = 'Все';
      radar.open = false;
      radar.querySelector('summary span').textContent = '';
      return;
    }
    const wishes = data.visible.filter(row => row.mark === WISH).length;
    const count = data.visible.length ? data.visible.length + ' в подборке' : 'Все релизы скрыты';
    radar.querySelector('summary span').textContent = [data.issue, count, wishes ? '♥ ' + wishes : ''].filter(Boolean).join(' · ');
    const editable = data.issue && data.canEdit;
    if (!editable) $('radar-status').textContent = 'Радар доступен только для чтения.';

    function action(row, mark, label) {
      const button = element('button', label);
      button.type = 'button';
      button.setAttribute('aria-label', [label, row.title, row.type].join(' · '));
      const target = {id:files[0].id, version:data.version, row};
      button.onclick = () => mark === null ? planRelease(target) : onRelease(target, mark);
      return button;
    }
    for (const group of ['Уже вышло', 'Скоро']) {
      const rows = data.visible.filter(entry => entry.group === group);
      if (!rows.length) continue;
      const column = element('div', '');
      if (group === 'Скоро') column.className = 'upcoming';
      column.append(element('h4', group));
      for (const row of rows) {
        const item = element('article', '');
        item.dataset.category = row.category;
        if (row.mark === WISH) item.dataset.wish = '';
        const link = element('a', row.title + ' ↗');
        link.href = row.link;
        link.rel = 'noopener noreferrer';
        link.target = '_blank';
        item.append(element('small', row.date + ' · ' + row.type), link, element('p', row.reason));
        const buttons = element('div','');
        const plan = action(row, null, 'В планы');
        plan.className = 'plan-release';
        buttons.append(plan);
        if (editable) {
          const wish = row.mark === WISH;
          const toggle = action(row, wish ? '' : WISH, wish ? '♥ В хотелках' : '♡ Хочу');
          toggle.setAttribute('aria-pressed', String(wish));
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
      item.append(element('span',[row.title, row.category === 'Кино и сериалы' ? '' : row.type, markLabel(row, row.mark)].filter(Boolean).join(' · ')));
      if (editable) item.append(action(row, '', 'Вернуть'));
      history.querySelector('ul').append(item);
    }
  }

  function render(section) {
    const panel = $(section).querySelector('[data-cards]');
    const selected = sources.filter(note => note.section === section);
    panel.replaceChildren();
    if (section === 'projects') renderRadar(selected);
    if (!selected.length) panel.append(element('p', hints[section]));
    if (section === 'review') {
      const button = document.querySelector('[data-section="review"]');
      button.textContent = selected.length ? 'Сменить источник' : 'Выбрать разбор';
    }
    for (const note of selected) {
      const cardData = cards.get(note.id);
      const rows = cardData?.rows;
      const card = document.createElement('div');
      const date = cardData?.date;
      const duplicate = selected.some(other => other.id !== note.id && other.name === note.name);
      const label = cardData?.radar ? 'Радар релизов · подборка' : date ? 'Разбор за ' + date : note.name.replace(/\.md$/i, '');
      const title = element('button', label + (duplicate ? ' · ' + note.id : '') + '  →');
      title.dataset.source = note.id;
      title.className = 'card-link';
      title.onclick = () => open(note, () => Array.from(panel.querySelectorAll('.card-link'))
        .find(button => button.dataset.source === note.id));
      const remove = element('button', '×');
      remove.className = 'detach';
      remove.title = 'Убрать из раздела, оставить в заметках';
      remove.setAttribute('aria-label', 'Убрать из раздела «' + note.name + '»');
      remove.onclick = () => detach(note.id);
      card.append(remove, title);
      if (cardData?.radar) {
        const {issue, visible:rows, hidden} = cardData.radar;
        card.append(element('p', [issue, rows.length ? rows.map(row => row.title).join(' • ') : hidden.length ? 'Все релизы скрыты' : 'Нет новых релизов'].filter(Boolean).join(' · ')));
        if ((rows.length || hidden.length) && !$('radar').hidden) {
          const show = element('button', 'Открыть подборку →');
          show.onclick = () => {
            if (document.body.dataset.view !== 'full') navigate('#today');
            $('radar').open = true;
            $('radar').scrollIntoView({block:'start'});
            $('radar').querySelector('summary').focus({preventScroll:true});
          };
          card.append(show);
        }
      } else if (section === 'ideas' && rows?.length) {
        const list = document.createElement('ul');
        for (const row of rows) {
          const item = element('li', '');
          const action = element('button', 'В дело');
          const hint = element('small', '');
          hint.setAttribute('role', 'status');
          action.type = 'button';
          action.onclick = () => planIdea(note, row, message => { hint.textContent = message; });
          item.append(element('span', row), action, hint);
          list.append(item);
        }
        card.append(list);
      } else {
        const empty = rows ? 'Нет открытых пунктов списка.' : 'Нет свежих данных. Подключи Drive или обнови обзор.';
        card.append(element('p', rows?.[0] ?? empty));
      }
      panel.append(card);
    }
    if (section === 'ideas') $('idea-count').textContent = panel.querySelectorAll('li').length || '';
    if (section === 'projects') $('project-count').textContent = selected.length || '';
    controls(pickDisabled, openDisabled);
  }

  Object.keys(hints).forEach(render);
  return {
    controls, navigate,
    sources(notes) {
      const next = notes.filter(note => note.section);
      for (const note of sources) {
        if (!next.some(n => n.id === note.id && n.name === note.name && n.section === note.section)) cards.delete(note.id);
      }
      if (JSON.stringify(next) === JSON.stringify(sources)) return;
      sources = next;
      Object.keys(hints).forEach(render);
    },
    show(meta, content) {
      const note = sources.find(n => n.id === meta.id && n.name === meta.name);
      if (!note) return;
      const date = note.section === 'review' ? reviewDate(content) : '';
      const radar = note.section === 'projects' && note.name === RADAR;
      cards.set(note.id, radar ? {radar:{...parseRadar(content), version:meta.version, canEdit:meta.capabilities?.canEdit === true}} : {rows:preview(content, note.section), date});
      render(note.section);
    },
    remove(id) {
      if (cards.delete(id)) render(sources.find(n => n.id === id).section);
    },
    clear() {
      cards.clear();
      Object.keys(hints).forEach(render);
    },
    feedback(section, message) {
      render(section);
      if (message) $(section).querySelector('[data-cards]').prepend(element('p', message));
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
