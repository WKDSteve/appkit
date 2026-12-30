<script lang="ts">
  // "Versions": what this app is made of (`versions.ts`). The app itself, what it is built with, every engine it
  // carries with the commit that answers beside the one it was tested with, and where it runs. A commit and a release
  // are links to their repository (https only, in a new tab); "Copy" puts all of it on the clipboard as a text for a
  // report, without a path of the machine. The panel asks nobody: the app hands the data in.
  import { onDestroy } from 'svelte';
  import { versionsGroups, versionsText, type Versions, type VersionsLabels } from './versions';

  let {
    versions,
    labels,
    id = 'kit-versions',
    level = 2,
    write = (text: string) => navigator.clipboard.writeText(text),
  }: {
    versions: Versions;
    labels: VersionsLabels;
    /** The id of the heading; the ids of the group headings start with it. One panel per page needs none. */
    id?: string;
    /** The level of the heading (2: a section of a page; 3: inside a dialog that has its own title). */
    level?: 2 | 3;
    /** Puts the text on the clipboard; the page's own way by default. */
    write?: (text: string) => Promise<void>;
  } = $props();

  const groups = $derived(versionsGroups(versions, labels));

  // What the copy came to: said beside the button, for the eye and for a screen reader alike, and taken away again.
  let said = $state('');
  let failed = $state(false);
  let last = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** How long the answer stays. */
  const SAID_MS = 2500;

  function say(text: string, bad: boolean): void {
    clearTimeout(timer);
    // A screen reader skips a message that is the last one again: a no-break space makes it another.
    const message = text === last ? text + String.fromCharCode(0xa0) : text;
    last = message;
    said = message;
    failed = bad;
    timer = setTimeout(() => {
      said = '';
      failed = false;
    }, SAID_MS);
  }

  async function copy(): Promise<void> {
    try {
      await write(versionsText(versions, labels));
      say(labels.copied, false);
    } catch {
      // No clipboard here (not a secure context), or the browser refused: said, not only left undone.
      say(labels.copyFailed, true);
    }
  }

  onDestroy(() => clearTimeout(timer));
</script>

<section class="kit-versions" aria-labelledby={id} data-versions>
  <svelte:element this={`h${level}`} {id} class="kit-versions-title">{labels.title}</svelte:element>
  {#each groups as group (group.key)}
    <div class="kit-versions-group" data-group={group.key}>
      <svelte:element this={`h${level + 1}`} id={`${id}-${group.key}`} class="kit-versions-heading" translate="no"
        >{group.heading}</svelte:element
      >
      <dl aria-labelledby={`${id}-${group.key}`}>
        {#each group.rows as row (row.key)}
          <div class="kit-versions-row" data-row={row.key} data-state={row.state}>
            <dt>{row.label}</dt>
            <dd>
              {#if row.href}
                <a href={row.href} target="_blank" rel="noopener noreferrer"><code translate="no">{row.value}</code></a>
              {:else if row.code}
                <code translate="no">{row.value}</code>
              {:else}
                {row.value}
              {/if}
            </dd>
          </div>
        {/each}
      </dl>
      {#if group.note}
        <p class="kit-versions-note" data-state={group.note.state}>
          <span aria-hidden="true">{group.note.state === 'differs' ? '!' : '✓'}</span>
          {group.note.text}
        </p>
      {/if}
    </div>
  {/each}
  <div class="kit-versions-actions">
    <button type="button" class="kit-versions-copy" onclick={() => void copy()} data-versions-copy>{labels.copy}</button>
    <!-- Outside the button and always there: a live region that appears with its text is not reliably read out. -->
    <span class="kit-versions-said" role="status" data-failed={failed ? '' : undefined}>{said}</span>
  </div>
</section>

<style>
  .kit-versions {
    display: grid;
    gap: 0.9rem;
  }
  .kit-versions-title,
  .kit-versions-heading,
  .kit-versions-note,
  dl,
  dd {
    margin: 0;
  }
  .kit-versions-heading {
    font-size: 1rem;
    margin-block-end: 0.25rem;
  }
  dl {
    display: grid;
    gap: 0.15rem;
  }
  /* The label beside its value, and above it where the panel is narrow (a phone, a small dialog). */
  .kit-versions-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0 0.75rem;
  }
  dt {
    color: var(--muted);
    flex: 0 0 11rem;
  }
  dd {
    flex: 1 1 12rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  a {
    color: var(--accent);
  }
  .kit-versions-row[data-state='differs'] dd {
    font-weight: 600;
  }
  .kit-versions-note {
    margin-block-start: 0.3rem;
    color: var(--muted);
  }
  /* Not by colour alone: the mark and the words say it too. */
  .kit-versions-note[data-state='differs'] {
    color: var(--text);
    border-inline-start: 3px solid var(--warn);
    padding-inline-start: 0.5rem;
  }
  .kit-versions-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
  }
  /* The colours of the tokens: a button left to the browser keeps its own, which fail the contrast in the dark. */
  .kit-versions-copy {
    min-block-size: 24px;
    padding: 0.2rem 0.6rem;
    background: var(--surface-2);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    cursor: pointer;
  }
  .kit-versions-copy:hover {
    border-color: var(--accent);
  }
  @media (pointer: coarse) {
    .kit-versions-copy {
      min-block-size: 44px;
    }
  }
  .kit-versions-said {
    color: var(--muted);
  }
  .kit-versions-said[data-failed] {
    color: var(--text);
    font-weight: 600;
  }
</style>
