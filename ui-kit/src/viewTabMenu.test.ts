// The tabs of views: a submenu from two offered views on, one view plain, none missing; sections and bare groups; what
// leaves a view out or greys it; and the items of the menu bar made of the entries.
import { describe, expect, it } from 'vitest';
import { submenuCurrent, type MenuItem } from './menu';
import { groupsOfTab, isViewOfGroups, viewMenu, viewMenuItems, type ViewGroup, type ViewMenuEntry, type ViewTab } from './viewTabMenu';

type Id = 'today' | 'board' | 'views' | 'repos' | 'plan';
type Need = 'views' | 'machine' | 'reorder';
type Group = 'daily' | 'more' | 'plan';

const TABS: readonly ViewTab<Id, Need, Group, 'view' | 'plan'>[] = [
  {
    id: 'view',
    groups: [
      { id: 'daily', form: 'section', views: [{ id: 'today' }, { id: 'board', usable: 'reorder' }] },
      {
        id: 'more',
        form: 'submenu',
        views: [
          { id: 'views', needs: ['views'] },
          { id: 'repos', needs: ['views', 'machine'] },
        ],
      },
    ],
  },
  { id: 'plan', groups: [{ id: 'plan', form: 'bare', views: [{ id: 'plan' }] }] },
];

const can = (...have: Need[]) => ({ can: (n: Need) => have.includes(n) });
const shape = (entries: ViewMenuEntry[]) =>
  entries.map((e) =>
    e.kind === 'section' ? `§${e.group}` : e.kind === 'view' ? e.id : `${e.group}▸${e.views.map((v) => v.id).join(',')}`,
  );
const more = (form: 'section' | 'submenu' | 'bare'): ViewGroup<Id, Need, Group>[] => [
  { id: 'more', form, views: [{ id: 'views', needs: ['views'] }, { id: 'repos', needs: ['machine'] }] },
];

describe('viewMenu', () => {
  it('shows a submenu from two offered views on, one view plain, none not at all', () => {
    expect(shape(viewMenu(can('views', 'machine'), more('submenu')))).toEqual(['more▸views,repos']);
    expect(shape(viewMenu(can('machine'), more('submenu')))).toEqual(['repos']);
    expect(shape(viewMenu(can(), more('submenu')))).toEqual([]);
  });

  it('puts a heading before a section, none before a bare group, and no heading over nothing', () => {
    expect(shape(viewMenu(can('views'), more('section')))).toEqual(['§more', 'views']);
    expect(shape(viewMenu(can('views', 'machine'), more('bare')))).toEqual(['views', 'repos']);
    expect(shape(viewMenu(can(), more('section')))).toEqual([]);
  });

  it('offers a view only when every need holds', () => {
    const view = groupsOfTab(TABS, 'view');
    expect(shape(viewMenu(can('views'), view))).toEqual(['§daily', 'today', 'board', 'views']);
    expect(shape(viewMenu(can('views', 'machine'), view))).toEqual(['§daily', 'today', 'board', 'more▸views,repos']);
  });

  it('greys a view whose use is missing and keeps it in the menu', () => {
    const board = (entries: ViewMenuEntry[]) => entries.find((e) => e.kind === 'view' && e.id === 'board');
    expect(board(viewMenu(can(), groupsOfTab(TABS, 'view')))).toMatchObject({ disabled: true });
    expect(board(viewMenu(can('reorder'), groupsOfTab(TABS, 'view')))).toMatchObject({ disabled: false });
  });

  it('knows the groups of a tab and whether a view is one of them', () => {
    expect(groupsOfTab(TABS, 'plan').map((g) => g.id)).toEqual(['plan']);
    expect(groupsOfTab(TABS, 'none' as 'plan')).toEqual([]);
    expect(isViewOfGroups('repos', groupsOfTab(TABS, 'view'))).toBe(true);
    expect(isViewOfGroups('repos', groupsOfTab(TABS, 'plan'))).toBe(false);
  });
});

describe('viewMenuItems', () => {
  const chosen: Id[] = [];
  const texts = (current: Id) => ({
    view: (id: Id) => ({ label: id.toUpperCase(), checked: id === current, onselect: () => chosen.push(id), href: `#view=${id}` }),
    section: (g: Group) => `section ${g}`,
    submenu: (g: Group) => ({ label: `sub ${g}`, hint: 'more of them' }),
  });
  const items = (current: Id, ...have: Need[]): MenuItem[] =>
    viewMenuItems(viewMenu(can(...have), groupsOfTab(TABS, 'view')), texts(current));

  it('makes headings, radios and a submenu of radios, with what the app says about each view', () => {
    const [head, today, board, sub] = items('repos', 'views', 'machine');
    expect(head).toEqual({ kind: 'section', label: 'section daily' });
    expect(today).toMatchObject({ kind: 'radio', label: 'TODAY', checked: false, href: '#view=today' });
    expect(today).not.toHaveProperty('disabled');
    expect(board).toMatchObject({ kind: 'radio', disabled: true });
    expect(sub).toMatchObject({ kind: 'submenu', label: 'sub more', hint: 'more of them' });
    if (sub?.kind !== 'submenu') throw new Error('no submenu');
    expect(sub.items.map((i) => i.kind)).toEqual(['radio', 'radio']);
    // the checked view of the submenu is what the bar names behind the dot
    expect(submenuCurrent(sub)).toBe('REPOS');
  });

  it('runs what the app gave for the view', () => {
    chosen.length = 0;
    const today = items('today')[1];
    if (today?.kind !== 'radio') throw new Error('no radio');
    today.onselect();
    expect(chosen).toEqual(['today']);
  });
});
