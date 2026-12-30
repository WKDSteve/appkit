<script lang="ts">
  import Shell from '../../src/Shell.svelte';
  import { floatingIn } from '../../src/floating';
  import { fill, kitTexts, lookup } from '../../src/i18n';
  import OptionsFloat from '../../src/OptionsFloat.svelte';
  import { tabPanel, type PinnedTabs, type Tab } from '../../src/pinnedTabs.svelte';
  import { shellTexts, type RailItem, type ShellKey, type ShellState } from '../../src/shellState.svelte';
  import StatusBar from '../../src/StatusBar.svelte';
  import type { StatusField } from '../../src/statusField';
  import TabGone from '../../src/TabGone.svelte';
  import { versionsLabels, type Versions } from '../../src/versions';
  import VersionsPanel from '../../src/VersionsPanel.svelte';
  import TabStrip from '../../src/TabStrip.svelte';
  import ViewOptions from '../../src/ViewOptions.svelte';
  import DocumentView from './DocumentView.svelte';
  import ListView from './ListView.svelte';

  let { shell, pinned }: { shell: ShellState; pinned: PinnedTabs } = $props();
  const t = (key: ShellKey, params?: Record<string, string>) => fill(shellTexts.en[key], params);
  let area = $state('tasks');
  const all = [
    ['tasks', 'Tasks'],
    ['plan', 'Plan'],
    ['documents', 'Documents'],
    ['learning', 'Learning'],
  ] as const;
  // `?areas=one`: an app with one area, which has no rail.
  const areas = location.search === '?areas=one' ? all.slice(0, 1) : all;
  const views: Tab[] = ['List', 'Board', 'Inbox'].map((label) => ({ id: label.toLowerCase(), label, href: `#view=${label}` }));
  let tab = $state('list');
  let offer = $state<Tab | null>(null);
  /** Entry 1 was deleted meanwhile. */
  const gone = (id: string) => id === 'entry-1';
  const thing = $derived(pinned.list.find((one) => one.id === tab));

  let options = $state(false);
  const versions: Versions = {
    app: { name: 'example', version: '1.0.0', commit: 'a'.repeat(40), date: '2026-12-01T12:00:00Z', channel: 'latest', tag: null, repo: 'https://github.com/example/app' },
    parts: [],
    engines: [],
    env: { variant: 'desktop', os: 'windows', arch: 'x86_64' },
  };
  let large = $state(false);
  const float = floatingIn('example.floats');

  let ago = $state(12);
  let saved = $state(true);
  const fields: StatusField[] = $derived([
    { id: 'vault', label: 'Vault', text: 'example' },
    { id: 'hub', label: 'Hub', text: `${ago} s ago`, tone: 'ok', popover: hub, refresh: { every: 1000, ask: () => ago++ } },
    {
      id: 'save',
      label: 'Changes',
      text: saved ? 'saved' : 'not saved',
      tone: saved ? 'ok' : 'error',
      onselect: () => (saved = !saved),
      ...(saved ? {} : { say: 'Your last change was not saved' }),
    },
    { id: 'help', label: 'Help', text: 'Help', popover: help, end: true },
  ]);
  const rail: RailItem[] = $derived(
    areas.map(([id, label]) => ({
      id,
      label,
      icon: id === 'documents' ? sheet : box,
      href: `#view=${id}`,
      current: area === id,
      onselect: () => (area = id),
    })),
  );
</script>

{#snippet box()}
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4">
    <rect x="3" y="3" width="12" height="12" rx="2" /><path d="m6 9 2 2 4-4" />
  </svg>
{/snippet}
{#snippet sheet()}
  <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4">
    <path d="M5 2.5h5l3.5 3.5v9.5H5zM10 2.5V6h3.5" />
  </svg>
{/snippet}
{#snippet hub()}
  <p>The hub answers. <button type="button" id="again">Ask again</button></p>
{/snippet}
{#snippet appearance()}
  <p><label><input type="checkbox" id="large" bind:checked={large} /> Large title</label></p>
{/snippet}
{#snippet language()}<p>The words of the page.</p>{/snippet}
{#snippet hubPage()}
  <p>Where the hub runs.</p>
  <VersionsPanel {versions} labels={versionsLabels((key) => lookup(kitTexts.en, key))} level={3} />
{/snippet}
{#snippet help()}
  <p>F6 goes to the next part of the window.</p>
{/snippet}

<Shell
  {shell}
  {t}
  {rail}
  railEnd={[{ id: 'options', label: 'Options', icon: box, onselect: () => (options = true) }]}
>
  {#snippet bar()}
    <div class="bar"><strong>example</strong> <button type="button">Work</button> <button type="button">Help</button> <button type="button" id="open-options" onclick={() => (options = true)}>Options</button></div>
  {/snippet}
  {#snippet tabs()}
    <TabStrip label="Views" tabs={views} {pinned} current={tab} panel="view" {t} {gone} offer={shell.isOpen('aside') ? offer : null} onselect={(one) => (tab = one.id)}>
      {#snippet actions()}
        <ViewOptions label="View options"><label><input type="checkbox" id="zebra" /> Zebra</label></ViewOptions>
        <button type="button">Export</button>
      {/snippet}
    </TabStrip>
  {/snippet}
  {#snippet status()}
    <StatusBar {fields} />
  {/snippet}
  <div {...tabPanel('view', tab)} class:large>
    {#if area === 'documents'}<DocumentView />
    {:else if thing && gone(thing.id)}
      <h1>{thing.label}</h1>
      <TabGone
        label={thing.label}
        {t}
        onclose={() => {
          pinned.unpin(thing.id);
          tab = 'list';
        }}
      />
    {:else}<ListView onchoose={(entry) => (offer = { id: `entry-${entry}`, label: `Entry ${entry}`, href: `#entry=${entry}` })} />{/if}
  </div>
</Shell>

<OptionsFloat
  open={options}
  title="Options"
  pages={[
    { id: 'appearance', label: 'Appearance', content: appearance },
    { id: 'language', label: 'Language', content: language },
    { id: 'hub', label: 'Hub and engine', content: hubPage, apart: true },
  ]}
  {t}
  {float}
  onclose={() => (options = false)}
/>

<style>
  .large {
    font-size: 1.5rem;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.25rem 0.5rem;
  }
</style>
