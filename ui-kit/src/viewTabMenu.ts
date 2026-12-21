// The tabs of a menu bar that show views: the views in groups, a group as a section with a heading, as a submenu or
// flat. The groups, the view ids and what a view needs are data of the app; the kit knows no view. A view the app does
// not offer is left out, not greyed; a submenu is shown from two views on, with one it becomes a plain entry, with none
// the group is missing.

import type { MenuItem } from './menu';

/** How a group is shown: a section with a heading, a submenu, or its views alone (no heading). */
export type ViewGroupForm = 'section' | 'submenu' | 'bare';

export interface ViewEntry<Id extends string = string, Need extends string = string> {
  id: Id;
  /** What must hold for the view to be offered (all of them); without it the view is left out. */
  needs?: readonly Need[];
  /** What must hold for the view to be used; without it the entry is shown greyed. */
  usable?: Need;
}

export interface ViewGroup<Id extends string = string, Need extends string = string, Group extends string = string> {
  id: Group;
  form: ViewGroupForm;
  views: readonly ViewEntry<Id, Need>[];
}

/** One tab of views and its groups, in the order of the menu. */
export interface ViewTab<
  Id extends string = string,
  Need extends string = string,
  Group extends string = string,
  Tab extends string = string,
> {
  id: Tab;
  groups: readonly ViewGroup<Id, Need, Group>[];
}

/** What decides which views are offered and which can be used. */
export interface ViewFacts<Need extends string = string> {
  can: (need: Need) => boolean;
}

export interface OfferedView<Id extends string = string> {
  id: Id;
  disabled: boolean;
}

/** One entry of the menu: a heading, a view, or a submenu with its views. */
export type ViewMenuEntry<Id extends string = string, Group extends string = string> =
  | { kind: 'section'; group: Group }
  | ({ kind: 'view' } & OfferedView<Id>)
  | { kind: 'submenu'; group: Group; views: OfferedView<Id>[] };

/** The entries of `groups` with what is offered now. */
export function viewMenu<Id extends string, Need extends string, Group extends string>(
  facts: ViewFacts<NoInfer<Need>>,
  groups: readonly ViewGroup<Id, Need, Group>[],
): ViewMenuEntry<Id, Group>[] {
  const out: ViewMenuEntry<Id, Group>[] = [];
  for (const group of groups) {
    const views = group.views
      .filter((v) => (v.needs ?? []).every((n) => facts.can(n)))
      .map((v) => ({ id: v.id, disabled: v.usable !== undefined && !facts.can(v.usable) }));
    if (views.length === 0) continue;
    if (group.form === 'submenu' && views.length >= 2) {
      out.push({ kind: 'submenu', group: group.id, views });
      continue;
    }
    if (group.form === 'section') out.push({ kind: 'section', group: group.id });
    for (const v of views) out.push({ kind: 'view', ...v });
  }
  return out;
}

/** The groups of tab `id`; none for a tab that is not there. */
export function groupsOfTab<Id extends string, Need extends string, Group extends string, Tab extends string>(
  tabs: readonly ViewTab<Id, Need, Group, Tab>[],
  id: NoInfer<Tab>,
): readonly ViewGroup<Id, Need, Group>[] {
  return tabs.find((t) => t.id === id)?.groups ?? [];
}

/** Whether `view` is a view of these groups (offered or not). */
export function isViewOfGroups(view: string, groups: readonly ViewGroup[]): boolean {
  return groups.some((g) => g.views.some((v) => v.id === view));
}

/** What the app says about a view: what its radio item shows and does. */
export type ViewRadio = Omit<Extract<MenuItem, { kind: 'radio' }>, 'kind' | 'disabled'>;

export interface ViewMenuTexts<Id extends string = string, Group extends string = string> {
  view: (id: Id) => ViewRadio;
  /** The heading of a group of the form `section`. */
  section: (group: Group) => string;
  /** The entry of a group of the form `submenu`. */
  submenu: (group: Group) => { label: string; hint?: string };
}

/** The entries as items of the menu bar: headings, radios and submenus of radios. */
export function viewMenuItems<Id extends string, Group extends string>(
  entries: readonly ViewMenuEntry<Id, Group>[],
  texts: ViewMenuTexts<NoInfer<Id>, NoInfer<Group>>,
): MenuItem[] {
  const radio = (v: OfferedView<Id>): MenuItem => ({
    kind: 'radio',
    ...texts.view(v.id),
    ...(v.disabled ? { disabled: true } : {}),
  });
  return entries.map((e): MenuItem => {
    if (e.kind === 'section') return { kind: 'section', label: texts.section(e.group) };
    if (e.kind === 'view') return radio(e);
    return { kind: 'submenu', ...texts.submenu(e.group), items: e.views.map(radio) };
  });
}
