// @vitest-environment jsdom
// `checkFrame`: a whole frame passes, and each rule finds the one thing that is broken for it.
import { beforeEach, expect, it } from 'vitest';
import { checkFrame } from './shell-check';

const FRAME = `
  <header data-surface="bar" aria-label="Header"></header>
  <nav data-surface="rail" aria-label="Areas"></nav>
  <aside data-surface="side" aria-label="In Tasks"></aside>
  <section data-surface="tabs" aria-label="Views">
    <button id="fold">fold</button>
    <div class="kit-shell-tabs-in">
      <div role="tablist" aria-label="Views of Tasks">
        <a role="tab" id="t1" href="#a" aria-selected="true" aria-controls="p" tabindex="0">A</a>
        <a role="tab" id="t2" href="#b" aria-selected="false" tabindex="-1">B</a>
      </div>
      <button>More</button>
    </div>
  </section>
  <main data-surface="main" aria-label="List"><div id="p" role="tabpanel" aria-labelledby="t1"></div></main>
  <aside data-surface="aside" aria-label="Entry"></aside>
  <footer data-surface="status" aria-label="Status"></footer>`;
const get = (selector: string) => document.querySelector<HTMLElement>(selector)!;
beforeEach(() => {
  document.body.innerHTML = FRAME;
});

it('passes a whole frame, and one without the surfaces a view may leave out', () => {
  expect(checkFrame()).toEqual([]);
  get('[data-surface="side"]').remove();
  get('[data-surface="aside"]').hidden = true;
  get('[data-surface="aside"]').removeAttribute('aria-label');
  get('.kit-shell-tabs-in').replaceChildren();
  expect(checkFrame()).toEqual([]);
});

it('passes a frame that says it has one area without a rail, and still misses every other surface there', () => {
  get('nav').remove();
  document.body.dataset['areas'] = 'one';
  expect(checkFrame()).toEqual([]);
  get('footer').remove();
  expect(checkFrame()).toEqual(['status: not on the page']);
  delete document.body.dataset['areas'];
  expect(checkFrame()).toEqual(['rail: not on the page', 'status: not on the page']);
});

const BROKEN: [string, () => void, string][] = [
  ['a surface that is missing', () => get('nav').remove(), 'rail: not on the page'],
  ['a surface that is there twice', () => get('nav').after(Object.assign(document.createElement('div'), { innerHTML: '<main data-surface="main" aria-label="Two"></main>' })), 'main: 2 times on the page'],
  ['a status bar without a name', () => get('footer').removeAttribute('aria-label'), 'status: has no name'],
  ['a name that names nothing', () => { get('footer').removeAttribute('aria-label'); get('footer').setAttribute('aria-labelledby', 'gone'); }, 'status: has no name'],
  ['a surface that is no landmark', () => { get('nav').outerHTML = '<div data-surface="rail" aria-label="Areas"></div>'; }, 'rail: is no landmark (navigation)'],
  ['a footer inside a section', () => { get('footer').outerHTML = '<section aria-label="x"><footer data-surface="status" aria-label="Status"></footer></section>'; }, 'status: is no landmark (contentinfo)'],
  ['two panels with one name', () => get('[data-surface="aside"]').setAttribute('aria-label', 'In Tasks'), 'aside: has the name of side ("In Tasks")'],
  ['tabs that are only links', () => { get('.kit-shell-tabs-in').innerHTML = '<a href="#a">A</a>'; }, 'tabs: no tab list'],
  ['a tab list without a name', () => get('[role="tablist"]').removeAttribute('aria-label'), 'tabs: the tab list has no name'],
  ['a tab list without a tab', () => get('[role="tablist"]').replaceChildren(), 'tabs: the tab list has no tab'],
  ['a button among the tabs', () => get('[role="tablist"]').append(document.createElement('button')), 'tabs: 1 control(s) in the tab list that are no tab'],
  ['a tab that does not say whether it is open', () => get('#t2').removeAttribute('aria-selected'), 'tabs: 1 tab(s) do not say whether they are open (aria-selected)'],
  ['two stops', () => (get('#t2').tabIndex = 0), 'tabs: 2 stops for the Tab key, not one'],
  ['no stop', () => (get('#t1').tabIndex = -1), 'tabs: 0 stops for the Tab key, not one'],
  ['a tab without a panel', () => get('#t1').removeAttribute('aria-controls'), 'tabs: the open tab names no panel (aria-controls)'],
  ['a panel that is none', () => get('#p').removeAttribute('role'), 'tabs: what the open tab names is no tabpanel'],
  ['a panel without a name', () => get('#p').removeAttribute('aria-labelledby'), 'tabs: the panel has no name (aria-labelledby)'],
];
it.each(BROKEN)('finds %s, and nothing else', (_what, harm, finding) => {
  harm();
  expect(checkFrame()).toEqual([finding]);
});

it('finds two tabs that are open at once', () => {
  get('#t2').setAttribute('aria-selected', 'true');
  get('#t2').setAttribute('aria-controls', 'p');
  expect(checkFrame()).toEqual(['tabs: 2 tabs are open at once']);
});

it('is sent to the browser as text, so it names nothing around it', () => {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const alone = new Function(`return (${checkFrame.toString()})()`) as () => string[];
  expect(alone()).toEqual([]);
});
