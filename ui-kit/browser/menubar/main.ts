// The example page of the menu bar with submenus, built and checked by `../menubar.browser.cjs`: the menu View with
// the submenu of the learning plans (as tasks-desktop will have it), and the last menu with a submenu that has no
// room on the right.

import '../../src/tokens.css';
import '../../src/base.css';
import './example.css';
import { mount } from 'svelte';
import MenuBar from '../../src/MenuBar.svelte';
import { installTooltips } from '../../src/tooltip';
import { live } from './live.svelte';
import type { Menu, MenuItem } from '../../src/menu';

const picked: string[] = [];
(window as unknown as { picked: string[] }).picked = picked;

// Longer than the menu is wide, as the hints of tasks-desktop are.
const HINTS: Record<string, string> = {
  Heute: 'Was heute dran ist: angefangen, fällig oder geplant. Taste: g h',
  Board: 'Die Aufgaben in Spalten nach ihrem Stand. Taste: g b',
  Kompetenzkarte: 'Alle Lernpfade als Karte, mit dem Stand jedes Knotens. Taste: g m',
  English: 'The words of the app in English, at once and without a restart.',
};

const radio = (label: string, checked: boolean, href?: string): MenuItem => ({
  kind: 'radio',
  label,
  checked,
  href,
  onselect: () => picked.push(label),
  onopennew: href ? () => picked.push(`new:${label}`) : undefined,
  hint: HINTS[label],
});
const action = (label: string, shortcut?: string): MenuItem => ({
  kind: 'action',
  label,
  shortcut,
  onselect: () => picked.push(label),
});

const check = (label: string, checked: boolean): MenuItem => ({
  kind: 'check',
  label,
  checked,
  onselect: () => picked.push(label),
});

const menus: Menu[] = [
  { id: 'tasks', label: 'Aufgaben', mnemonic: 'a', items: [action('Neu', 'Strg+N'), action('Suchen', 'Strg+F')] },
  {
    id: 'view',
    label: 'Ansicht',
    mnemonic: 'n',
    items: [
      { kind: 'section', label: 'Ansichten' },
      radio('Heute', false, '#view=today'),
      radio('Liste', false, '#view=list'),
      radio('Board', false, '#view=board'),
      radio('Repos', false, '#view=repos'),
      {
        kind: 'submenu',
        label: 'Lernpläne',
        hint: 'Kompetenzkarte und Lernpfade',
        items: [radio('Kompetenzkarte', true, '#view=pathmap'), radio('Lernpfade', false, '#view=paths')],
      },
      { kind: 'section', label: 'Export' },
      action('Als Markdown …'),
    ],
  },
  {
    // Taller than a low window: the popup scrolls (`longMenu` in `../menubar.browser.cjs`).
    id: 'long',
    label: 'Lang',
    mnemonic: 'l',
    items: Array.from({ length: 30 }, (_, i) => check(`Eintrag ${i + 1}`, i % 2 === 0)),
  },
  {
    id: 'options',
    label: 'Optionen',
    mnemonic: 'o',
    items: [
      action('Einstellungen …'),
      {
        kind: 'submenu',
        label: 'Sprache',
        items: [radio('Deutsch', true), radio('English', false), radio('Français', false)],
      },
    ],
  },
];

const props = live({ menus, label: 'Menü', labels: { submenuCurrent: '{label}, aktuell: {current}' } });
// What an app does when an answer arrives: the menu View gets other items, open or not.
(window as unknown as { changeView: (how: 'more' | 'moved' | 'less') => void }).changeView = (how) => {
  const view = menus.find((m) => m.id === 'view')!.items;
  const plans = view.filter((it) => it.kind === 'submenu');
  const rest = view.filter((it) => it.kind !== 'submenu');
  const items: Record<typeof how, MenuItem[]> = {
    more: [{ kind: 'info', label: '2 Bereiche, 3 Aufgaben' }, action('Neu laden'), ...view],
    // First in its section; an item that leaves its section is another one.
    moved: [...rest.slice(0, 1), ...plans, ...rest.slice(1)],
    less: rest,
  };
  props.menus = menus.map((m) => (m.id === 'view' ? { ...m, items: items[how] } : m));
};
installTooltips(document, window, { regionLabel: () => 'Hinweis' });
mount(MenuBar, { target: document.getElementById('bar')!, props });
