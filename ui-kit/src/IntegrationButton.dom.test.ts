// @vitest-environment jsdom
// The integration button in a real DOM, with the page's one context menu: what it offers for the target that had the
// focus last, the second step, the same actions in the context menu and the palette, and what reaches `send`.
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ContextMenu from './ContextMenu.svelte';
import { contextTarget, ContextRegistry, type ContextTarget } from './contextmenu';
import { coreTexts, lookup } from './i18n';
import { Integration, type IntegrationChoice } from './integration.svelte';
import IntegrationButton from './IntegrationButton.svelte';
import type { MenuItem } from './menu';

const t = (key: string): string => lookup(coreTexts.en, key);
let mounted: ReturnType<typeof mount>[] = [];
let integration: Integration;
let selection: ContextTarget[] = [];
let off: () => void;
const send = vi.fn<(choice: IntegrationChoice) => void>();

beforeEach(() => {
  selection = [];
  send.mockReset();
  document.body.innerHTML = `
    <div id="bar"></div>
    <section id="view"><button id="one">One</button><button id="two">Two</button><button id="in-view">Sort</button></section>
    <button id="outside">Outside</button><p id="empty-kind" tabindex="0">nothing registered</p>`;
  contextTarget(el('view'), { kind: 'view', id: 'board' });
  contextTarget(el('one'), { kind: 'tile', id: 't1' });
  contextTarget(el('two'), { kind: 'tile', id: 't2' });
  contextTarget(el('empty-kind'), { kind: 'note' });
  const registry = new ContextRegistry();
  registry.provide('tile', () => [{ kind: 'action', label: 'Open', onselect: () => {} }]);
  let menu: { open: (items: MenuItem[], options: object) => boolean } | undefined;
  integration = new Integration({
    registry,
    t,
    name: (target) => `${target.kind} ${target.id ?? ''}`,
    selection: () => selection,
    open: (items, options) => menu?.open(items, options),
    send,
  });
  off = integration.provide('tile', () => [
    { id: 'tasks.new', label: 'Create a task', modes: ['agent', 'form'] },
    { id: 'rules.show', label: 'Show the rule', modes: ['form'] },
  ]);
  integration.provide('view', () => [
    { id: 'tasks.new', label: 'Create a task for the view', modes: ['form'] },
    { id: 'ai.handoff', label: 'Hand the view over', modes: ['form'] },
  ]);
  const button = mount(IntegrationButton, { target: el('bar'), props: { integration, t } });
  const contextMenu = mount(ContextMenu, { target: document.body, props: { registry, label: 'Context menu' } });
  menu = contextMenu as unknown as typeof menu;
  mounted = [button, contextMenu];
  flushSync();
});
afterEach(async () => {
  for (const m of mounted) await unmount(m);
  document.body.innerHTML = '';
});

const el = (id: string) => document.getElementById(id) as HTMLElement;
const button = () => document.querySelector('[data-integration-button]') as HTMLButtonElement;
const menu = () => document.querySelector('[role="menu"]');
const names = () => [...document.querySelectorAll('[role="menu"] .cm-text')].map((b) => b.textContent);
const heads = () => [...document.querySelectorAll('[role="menu"] .cm-section')].map((b) => b.textContent);
const settle = async () => {
  for (let i = 0; i < 4; i += 1) await tick();
};
const focus = async (id: string) => {
  el(id).focus();
  await settle();
};
const press = async () => {
  button().focus();
  button().click();
  await settle();
};
const pick = async (label: string) => {
  [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] .cm-item')].find((b) => b.textContent?.includes(label))?.click();
  await settle();
};

describe('IntegrationButton', () => {
  it('is off without a target, says why, and does nothing', async () => {
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(button().getAttribute('data-hint')).toBe(coreTexts.en['kit.integration.nothing']);
    await press();
    expect(menu()).toBeNull();
    // A target of a kind nobody registered an action for is no better.
    await focus('empty-kind');
    expect(button().getAttribute('aria-disabled')).toBe('true');
  });

  it('works on the target that had the focus last, named in the hint and at the head of the menu', async () => {
    await focus('two');
    expect(button().getAttribute('aria-disabled')).toBe('false');
    expect(button().getAttribute('data-hint')).toBe('For tile t2 (Ctrl+I)');
    // The way to the button may pass a control that is no target.
    await focus('outside');
    await press();
    expect(heads()).toEqual(['tile t2']);
    // The innermost action of an id counts, the view adds its own.
    expect(names()).toEqual(['Create a task …', 'Show the rule', 'Hand the view over']);
    expect(menu()?.getAttribute('aria-label')).toBe('Integration');
    expect(button().getAttribute('aria-expanded')).toBe('true');
  });

  it('sends an action with one way at once, and asks how for one with several', async () => {
    await focus('one');
    await press();
    await pick('Show the rule');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ action: { id: 'rules.show' }, mode: 'form', targets: [{ kind: 'tile', id: 't1' }] });
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button());

    await press();
    await pick('Create a task');
    expect(send).toHaveBeenCalledTimes(1);
    expect(heads()).toEqual(['Create a task: tile t1']);
    expect(names()).toEqual(['Fill in the form', 'Hand to a coding agent']);
    await pick('Hand to a coding agent');
    expect(send.mock.calls[1]?.[0]).toMatchObject({ action: { id: 'tasks.new' }, mode: 'agent' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it('hands the whole selection on when the target is part of it; an action of the view works on the view', async () => {
    selection = [
      { kind: 'tile', id: 't1' },
      { kind: 'tile', id: 't2' },
    ];
    await focus('one');
    await press();
    expect(heads()).toEqual(['2 selected']);
    await pick('Show the rule');
    expect(send.mock.calls[0]?.[0].targets).toEqual(selection);
    await press();
    await pick('Hand the view over');
    expect(send.mock.calls[1]?.[0].targets).toEqual([{ kind: 'view', id: 'board' }]);
    // A target beside the selection stands for itself.
    selection = [{ kind: 'tile', id: 't2' }];
    await press();
    expect(heads()).toEqual(['tile t1']);
  });

  it('closes on a second press of the button and does not open again with its click', async () => {
    await focus('one');
    await press();
    button().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    button().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    button().click();
    await settle();
    expect(menu()).toBeNull();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    await press();
    expect(menu()).not.toBeNull();
  });

  it('is off again when the target leaves the page or its actions are taken away', async () => {
    await focus('one');
    el('one').remove();
    await press();
    expect(menu()).toBeNull();
    await focus('two');
    expect(integration.offers.map((o) => o.action.id)).toEqual(['tasks.new', 'rules.show', 'ai.handoff']);
    off();
    await settle();
    await press();
    expect(names()).toEqual(['Create a task for the view', 'Hand the view over']);
  });

  it('shows the same actions once in the context menu, under Integration, and the second step where the menu stood', async () => {
    el('one').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 30 }));
    await settle();
    expect(names()).toEqual(['Open', 'Create a task …', 'Show the rule', 'Hand the view over']);
    expect(heads()).toEqual(['Integration']);
    const style = (menu() as HTMLElement).style.cssText;
    await pick('Create a task');
    expect(names()).toEqual(['Fill in the form', 'Hand to a coding agent']);
    expect((menu() as HTMLElement).style.cssText).toBe(style);
    await pick('Fill in the form');
    expect(send.mock.calls[0]?.[0]).toMatchObject({ action: { id: 'tasks.new' }, mode: 'form', targets: [{ id: 't1' }] });
  });

  it('gives the palette the same actions, with the target beside them', async () => {
    expect(integration.paletteActions()).toEqual([]);
    await focus('two');
    const actions = integration.paletteActions();
    expect(actions.map((a) => [a.key, a.label, a.hint])).toEqual([
      ['integration:tasks.new', 'Integration: Create a task', 'tile t2'],
      ['integration:rules.show', 'Integration: Show the rule', 'tile t2'],
      ['integration:ai.handoff', 'Integration: Hand the view over', 'view board'],
    ]);
    void actions[0]?.run();
    await settle();
    expect(names()).toEqual(['Fill in the form', 'Hand to a coding agent']);
  });
});
