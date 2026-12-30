<script lang="ts">
  // The frame of an app (`shell.css` says how it looks in its three forms): header, rail, side bar, tabs, content,
  // panel on the right, status bar, each a landmark with a name. The app gives the areas of the rail and what stands
  // in the header, the tabs and the status bar; the shown view announces its side bar and its panel (`ShellState`).
  //
  // Keys: F6 goes to the next surface, Shift+F6 back, each time to where the focus was in it. Escape closes a drawer.
  // What opens or folds a panel by a key of its own is the app's (`shell.toggle('side')`), with its other shortcuts.
  import { onMount, tick, untrack, type Snippet } from 'svelte';
  import './shell.css';
  import { nextSurface, SHELL_SIZES } from './shell-places';
  import { provideShell, type RailItem, type ShellKey, type ShellPart, type ShellState, type ShellWidth } from './shellState.svelte';
  import Splitter from './Splitter.svelte';
  import { tooltip } from './tooltip';

  let {
    shell,
    t,
    rail,
    railEnd = [],
    bar,
    tabs,
    status,
    children,
  }: {
    shell: ShellState;
    /** Looks up `shellTexts` in the app's dictionary. */
    t: (key: ShellKey, params?: Record<string, string>) => string;
    /** The areas of the app. With one there is nothing to choose between, so the shell has no rail. */
    rail: readonly RailItem[];
    /** Entries at the far end of the rail (the options). They go with it: an app with one area has them in its header too. */
    railEnd?: readonly RailItem[];
    bar: Snippet;
    tabs?: Snippet;
    status?: Snippet;
    children: Snippet;
  } = $props();

  untrack(() => provideShell(shell));

  let box: HTMLDivElement | undefined = $state();
  let frame: HTMLDivElement | undefined = $state();
  let main: HTMLElement | undefined = $state();
  const uid = $props.id();
  const view = $derived(shell.view);
  const drawer = $derived(shell.drawer);
  const railed = $derived(rail.length > 1);

  // ── the widths of the panels ───────────────────────────────────────────────────────────────────────────────────

  let panels = $state<Record<ShellPart, HTMLElement | undefined>>({ side: undefined, aside: undefined });
  const splitters = $state<Record<ShellPart, Splitter | undefined>>({ side: undefined, aside: undefined });
  /** The width a panel has while its splitter moves; kept is only where it ends. */
  const moving = $state<Record<ShellPart, number | null>>({ side: null, aside: null });
  const sideSize = $derived(moving.side ?? shell.size('side'));
  const asideSize = $derived(moving.aside ?? shell.size('aside'));
  function resize(part: ShellPart, px: number | null, done: boolean): void {
    moving[part] = done ? null : px;
    if (done) shell.setSize(part, px);
  }

  // The form is read from the stylesheet (`--shell-form`), which alone knows the limits.
  function measure(): void {
    if (!frame) return;
    const form = getComputedStyle(frame).getPropertyValue('--shell-form').trim();
    const width: ShellWidth = form === 'medium' || form === 'narrow' ? form : 'wide';
    if (width === shell.width) return;
    const inside = panelWith(document.activeElement);
    shell.measured(width);
    // A panel that the new form does not show takes the focus with it: the content gets it.
    if (inside !== null) void tick().then(() => !shell.isOpen(inside) && main?.focus({ preventScroll: true }));
  }
  onMount(() => {
    measure();
    if (typeof ResizeObserver === 'undefined' || !box) return;
    const seen = new ResizeObserver(measure);
    seen.observe(box);
    return () => seen.disconnect();
  });

  const surfaceOf = (el: Element | null): HTMLElement | null => el?.closest<HTMLElement>('[data-surface]') ?? null;
  function panelWith(el: Element | null): ShellPart | null {
    const name = surfaceOf(el)?.dataset['surface'];
    return frame?.contains(el) && (name === 'side' || name === 'aside') ? name : null;
  }

  // ── opening and closing ────────────────────────────────────────────────────────────────────────────────────────

  /** What had the focus when a drawer opened: it gets it back. */
  let opener: Element | null = null;
  const button = (part: ShellPart, what: 'open' | 'close') =>
    frame?.querySelector<HTMLElement>(`[data-shell-${what}="${part}"]`) ?? null;

  // The drawer may be opened by the app as well (an entry of the list was chosen), so the focus follows the state. In
  // an effect that runs before the page changes: the content is made inert by the same change, which takes the focus.
  $effect.pre(() => {
    if (drawer === null) return;
    const part = drawer;
    if (panelWith(document.activeElement) === null) opener = document.activeElement;
    void tick().then(() => button(part, 'close')?.focus());
    return () => {
      const held = panelWith(document.activeElement) === part || document.activeElement === document.body;
      void tick().then(() => {
        // Another drawer took its place, or the focus is elsewhere by now (the header stays usable).
        if (shell.drawer !== null || !(held || document.activeElement === document.body)) return;
        const back = opener instanceof HTMLElement && opener.isConnected && opener !== document.body ? opener : null;
        (back ?? button(part, 'open') ?? main)?.focus();
        opener = null;
      });
    };
  });

  /** A button of the shell opens or closes a panel: the button goes with it, its counterpart gets the focus. */
  async function press(part: ShellPart, open: boolean): Promise<void> {
    shell.set(part, open);
    if (shell.width !== 'wide') return;
    await tick();
    button(part, open ? 'close' : 'open')?.focus();
  }

  // ── the keys ───────────────────────────────────────────────────────────────────────────────────────────────────

  /** Where the focus was last in each surface. */
  const last = new Map<string, Element>();
  function remember(e: FocusEvent): void {
    const surface = surfaceOf(e.target as Element);
    const name = surface?.dataset['surface'];
    if (name !== undefined && e.target !== surface) last.set(name, e.target as Element);
  }

  const CONTROLS =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]';
  const usable = (el: HTMLElement): boolean =>
    el.tabIndex >= 0 && el.closest('[inert], [hidden]') === null && (el.checkVisibility?.({ visibilityProperty: true }) ?? true);

  function enter(surface: HTMLElement): void {
    const name = surface.dataset['surface'] ?? '';
    const was = last.get(name);
    if (was instanceof HTMLElement && surface.contains(was) && usable(was)) return was.focus();
    // The content itself, not its first control: the arrows scroll it then, and a reader starts at its beginning.
    const first = name === 'main' ? undefined : [...surface.querySelectorAll<HTMLElement>(CONTROLS)].find(usable);
    (first ?? surface).focus();
  }

  function onkeydown(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.key !== 'F6' || e.ctrlKey || e.altKey || e.metaKey || !frame) return;
    // A dialog over the page keeps the focus.
    if (document.activeElement?.closest('dialog, [aria-modal="true"]')) return;
    const surfaces = [...frame.querySelectorAll<HTMLElement>(':scope > [data-surface]')].filter((s) => !s.hidden && !s.inert);
    const next = nextSurface(surfaces, surfaceOf(document.activeElement) ?? undefined, e.shiftKey);
    if (!next) return;
    e.preventDefault();
    enter(next);
  }

  function escape(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.defaultPrevented || drawer === null) return;
    e.preventDefault();
    shell.set(drawer, false);
  }

  /** A plain click on a link is the app's to answer when it asked for it; with a modifier it is the browser's. */
  function choose(e: MouseEvent, item: RailItem): void {
    if (!item.onselect || (item.href !== undefined && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey))) return;
    e.preventDefault();
    item.onselect();
  }
</script>

<svelte:window {onkeydown} />

{#snippet sideIcon()}
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
    <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="1.5" /><path d="M6 3v10" />
  </svg>
{/snippet}
{#snippet asideIcon()}
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
    <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="1.5" /><path d="M10 3v10" />
  </svg>
{/snippet}
{#snippet closeIcon()}
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
    <path d="m4 4 8 8M12 4l-8 8" />
  </svg>
{/snippet}

{#snippet entry(item: RailItem)}
  <li>
    <svelte:element
      this={item.href !== undefined ? 'a' : 'button'}
      class="kit-shell-rail-item"
      type={item.href !== undefined ? undefined : 'button'}
      href={item.href}
      role={item.href !== undefined ? 'link' : 'button'}
      aria-current={item.current ? 'page' : undefined}
      data-rail={item.id}
      onclick={(e: MouseEvent) => choose(e, item)}
      use:tooltip={shell.icons && shell.width !== 'narrow' ? item.label : ''}
    >
      <span class="kit-shell-icon" aria-hidden="true">{@render item.icon()}</span>
      <span class="kit-shell-rail-name">{item.label}</span>
    </svelte:element>
  </li>
{/snippet}

{#snippet opens(part: ShellPart, label: string)}
  {#if !shell.isOpen(part)}
    <button
      type="button"
      class="kit-shell-button"
      data-shell-open={part}
      aria-label={t('kit.shell.open', { name: label })}
      aria-expanded="false"
      use:tooltip={t('kit.shell.open', { name: label })}
      onclick={() => void press(part, true)}
    >
      {#if part === 'side'}{@render sideIcon()}{:else}{@render asideIcon()}{/if}
    </button>
  {/if}
{/snippet}

<!-- The way to another width without dragging. By the keyboard it is the splitter itself, so these take no stop. -->
{#snippet sizes(part: ShellPart, label: string)}
  {#if shell.width !== 'narrow'}
    {#each [['narrower', -1, '−'], ['wider', 1, '+']] as const as [what, way, sign] (what)}
      <button
        type="button"
        class="kit-shell-button kit-shell-size"
        data-shell-size="{part}-{what}"
        tabindex="-1"
        aria-label={t(`kit.shell.${what}`, { name: label })}
        use:tooltip={t(`kit.shell.${what}`, { name: label })}
        onclick={() => splitters[part]?.step(way)}><span aria-hidden="true">{sign}</span></button
      >
    {/each}
  {/if}
{/snippet}

{#snippet splitter(part: ShellPart, label: string)}
  {@const panel = panels[part]}
  {#if panel && shell.width !== 'narrow' && shell.isOpen(part)}
    <Splitter
      bind:this={splitters[part]}
      {panel}
      edge={part === 'side' ? 'end' : 'start'}
      label={t('kit.shell.size', { name: label })}
      min={SHELL_SIZES[part].min}
      max={SHELL_SIZES[part].max}
      onsize={(px, done) => resize(part, px, done)}
      onfold={() => void press(part, false)}
    />
  {/if}
{/snippet}

{#snippet closes(part: ShellPart, label: string)}
  <button
    type="button"
    class="kit-shell-button"
    data-shell-close={part}
    aria-label={t('kit.shell.close', { name: label })}
    aria-expanded="true"
    use:tooltip={t('kit.shell.close', { name: label })}
    onclick={() => void press(part, false)}
  >
    {#if part === 'side' && drawer === null}{@render sideIcon()}{:else}{@render closeIcon()}{/if}
  </button>
{/snippet}

<div class="kit-shell" bind:this={box}>
  <!-- svelte-ignore a11y_no_static_element_interactions (Escape and the memory of the focus, for all surfaces) -->
  <div
    class="kit-shell-frame"
    bind:this={frame}
    data-areas={railed ? undefined : 'one'}
    onkeydown={escape}
    onfocusin={remember}
    style:--shell-side-size={sideSize === null ? undefined : `${sideSize}px`}
    style:--shell-aside-size={asideSize === null ? undefined : `${asideSize}px`}
  >
    <a
      class="kit-shell-skip"
      href="#{uid}-main"
      onclick={(e) => {
        // Not over the address: many a page keeps its view in the part after the #.
        e.preventDefault();
        main?.focus();
      }}>{t('kit.shell.skip')}</a
    >

    <header class="kit-shell-bar" data-surface="bar" aria-label={t('kit.shell.bar')} tabindex="-1">
      {@render bar()}
    </header>

    {#if railed}
      <nav class="kit-shell-rail" class:icons={shell.icons} data-surface="rail" aria-label={t('kit.shell.rail')} tabindex="-1">
        <ul>
          {#each rail as item (item.id)}{@render entry(item)}{/each}
        </ul>
        <ul>
          {#each railEnd as item (item.id)}{@render entry(item)}{/each}
          <li class="kit-shell-rail-fold">
            <button
              type="button"
              class="kit-shell-rail-item"
              aria-pressed={shell.icons}
              aria-label={t('kit.shell.rail_icons')}
              use:tooltip={t(shell.icons ? 'kit.shell.rail_names' : 'kit.shell.rail_icons')}
              onclick={() => shell.setIcons(!shell.icons)}
            >
              <span class="kit-shell-icon" aria-hidden="true">{shell.icons ? '»' : '«'}</span>
            </button>
          </li>
        </ul>
      </nav>
    {/if}

    {#if view?.side}
      {@const side = view.side}
      <aside
        id="{uid}-side"
        class="kit-shell-panel kit-shell-side"
        bind:this={panels.side}
        data-surface="side"
        aria-label={side.label}
        tabindex="-1"
        hidden={!shell.isOpen('side')}
      >
        <div class="kit-shell-panel-head">
          <h2>{side.label}</h2>
          {@render sizes('side', side.label)}
          {@render closes('side', side.label)}
        </div>
        <div class="kit-shell-panel-body">
          {#each side.sections as section (section.id)}
            <details
              class="kit-shell-section"
              data-section={section.id}
              open={shell.sectionOpen(section)}
              ontoggle={(e) => {
                const { open } = e.currentTarget;
                if (open !== shell.sectionOpen(section)) shell.setSection(section.id, open);
              }}
            >
              <summary>
                <span class="kit-shell-section-name">{section.label}</span>
                {#if section.count !== undefined}<span class="kit-shell-count">{section.count}</span>{/if}
              </summary>
              {@render section.content()}
            </details>
          {/each}
        </div>
        {@render splitter('side', side.label)}
      </aside>
    {/if}

    <section class="kit-shell-tabs" data-surface="tabs" aria-label={t('kit.shell.tabs')} tabindex="-1" inert={drawer !== null}>
      {#if view?.side}{@render opens('side', view.side.label)}{/if}
      <div class="kit-shell-tabs-in">{@render tabs?.()}</div>
      {#if view?.aside}{@render opens('aside', view.aside.label)}{/if}
    </section>

    <main
      id="{uid}-main"
      class="kit-shell-main"
      data-surface="main"
      aria-label={view?.label ?? t('kit.shell.main')}
      tabindex="-1"
      bind:this={main}
      inert={drawer !== null}
    >
      {@render children()}
    </main>

    {#if drawer !== null}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (Escape and the button do the same) -->
      <div class="kit-shell-shade" onclick={() => shell.set(drawer, false)}></div>
    {/if}

    {#if view?.aside}
      {@const aside = view.aside}
      <aside
        id="{uid}-aside"
        class="kit-shell-panel kit-shell-aside"
        bind:this={panels.aside}
        data-surface="aside"
        aria-label={aside.label}
        tabindex="-1"
        hidden={!shell.isOpen('aside')}
      >
        <div class="kit-shell-panel-head">
          {#if aside.head}{@render aside.head()}{:else}<h2>{aside.label}</h2>{/if}
          {@render sizes('aside', aside.label)}
          {@render closes('aside', aside.label)}
        </div>
        <div class="kit-shell-panel-body">{@render aside.content()}</div>
        {@render splitter('aside', aside.label)}
      </aside>
    {/if}

    <footer class="kit-shell-status" data-surface="status" aria-label={t('kit.shell.status')} tabindex="-1">
      {@render status?.()}
    </footer>
  </div>
</div>
