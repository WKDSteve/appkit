import { expect, it } from 'vitest';
import { isOwnAddress, parseTabs, PinnedTabs, tabId, tabPanel, type Tab } from './pinnedTabs.svelte';

const tab = (id: string): Tab => ({ id, label: id.toUpperCase(), href: `#task=${id}` });
class Memory {
  kept: string | null = null;
  full = false;
  getItem = (): string | null => this.kept;
  setItem(_key: string, value: string): void {
    if (this.full) throw new Error('full');
    this.kept = value;
  }
}
const ids = (tabs: PinnedTabs) => tabs.list.map((t) => t.id);

it('reads only what is a tab of the app, each once', () => {
  for (const text of [null, '', '{', '{}', '3']) expect(parseTabs(text)).toEqual([]);
  const kept = [tab('a'), null, 3, { id: 'b' }, { ...tab('c'), href: 'https://x.y/' }, { ...tab('d'), href: 'javascript:1' }, tab('a'), { ...tab('e'), more: 1 }];
  expect(parseTabs(JSON.stringify(kept))).toEqual([tab('a'), tab('e')]);
  const addresses = ['#a', '?a', '/', '/a', '//x.y', '/\\x.y', 'a', ''];
  expect(addresses.map(isOwnAddress)).toEqual([true, true, true, true, false, false, false, false]);
});

it('pins, renames, moves and closes, and a restart finds all of it', () => {
  const store = new Memory();
  const tabs = new PinnedTabs('app.tabs', store);
  for (const id of ['a', 'b', 'c']) tabs.pin(tab(id));
  tabs.pin({ ...tab('b'), label: 'new name', count: 3 });
  tabs.move('c', 0);
  tabs.move('a', 99);
  tabs.move('gone', 0);
  expect(ids(tabs)).toEqual(['c', 'b', 'a']);
  tabs.unpin('c');
  const again = new PinnedTabs('app.tabs', store);
  expect(again.list).toEqual([{ ...tab('b'), label: 'new name' }, tab('a')]);
  expect([again.has('a'), again.has('c')]).toEqual([true, false]);
  expect(() => again.pin({ ...tab('x'), href: 'https://x.y/' })).toThrow('address of the app');
});

it('keeps what another window pinned, and works on when the storage refuses', () => {
  const store = new Memory();
  const one = new PinnedTabs('app.tabs', store);
  const two = new PinnedTabs('app.tabs', store);
  one.pin(tab('a'));
  two.pin(tab('b'));
  expect(ids(new PinnedTabs('app.tabs', store))).toEqual(['a', 'b']);
  store.full = true;
  two.pin(tab('c'));
  two.pin(tab('d'));
  expect(ids(two)).toEqual(['a', 'b', 'c', 'd']);
  const none = new PinnedTabs('app.tabs', null);
  none.pin(tab('a'));
  expect(ids(none)).toEqual(['a']);
  const blocked = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {},
  };
  expect(ids(new PinnedTabs('app.tabs', blocked))).toEqual([]);
});

it('ties a panel to the tab that is open', () => {
  expect(tabId('views', 'a b/c')).toBe('views-tab-a%20b%2Fc');
  expect(tabPanel('views', 'list')).toEqual({ id: 'views', role: 'tabpanel', 'aria-labelledby': 'views-tab-list' });
});
