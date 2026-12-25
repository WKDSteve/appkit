<script lang="ts">
  import type { Run } from './highlight';
  import type { Block, ImageSource, RefInline } from './markdown';
  import { markHidden } from './text';
  import Blocks from './Blocks.svelte';
  import Inlines from './Inlines.svelte';

  // `headingBase` is the level of the heading the text sits under: its own headings start one level below it, so the
  // page keeps one order of headings (a text under an h2 starts at h3).
  // `images`: the app's way to the files below `assets/` of a text read with `parseMarkdown(…, { assets: true })`;
  // without it every image stays its description.
  // `onref`: what a plain click on a reference of the app does (`parseMarkdown(…, { refs })`, see `Inlines`).
  // `onrecording`: what a place in a recording does (`parseMarkdown(…, { recordings: true })`, see `Inlines`).
  // `highlight`: colours the text of a code block by the language of its fence (`highlight` of `appkit-ui/highlight`,
  // which the app loads when it wants it); without it a code block is plain text.
  let {
    blocks,
    headingBase = 1,
    images,
    onref,
    onrecording,
    highlight,
  }: {
    blocks: Block[];
    headingBase?: number;
    images?: ImageSource;
    onref?: (ref: RefInline, event: MouseEvent) => void;
    onrecording?: (file: string, start: number, event: MouseEvent) => void;
    highlight?: (text: string, lang: string) => Run[][];
  } = $props();

  /** The runs of a code block: its lines without the line break that ends the last one. */
  function codeRuns(text: string, lang: string, colour: (text: string, lang: string) => Run[][]): Run[][] {
    const lines = colour(text, lang);
    const last = lines[lines.length - 1];
    return lines.length > 1 && last !== undefined && last.length === 0 ? lines.slice(0, -1) : lines;
  }

  const heading = (level: number) => Math.min(6, level + headingBase);
</script>

{#each blocks as block, i (i)}
  {#if block.t === 'p'}
    <p><Inlines items={block.children} {images} {onref} {onrecording} /></p>
  {:else if block.t === 'h'}
    {@const level = heading(block.level)}
    <svelte:element this={`h${level}`} class="md-h"
      ><Inlines items={block.children} {images} {onref} {onrecording} /></svelte:element
    >
  {:else if block.t === 'list'}
    <svelte:element this={block.ordered ? 'ol' : 'ul'} start={block.ordered ? block.start : undefined}>
      {#each block.items as item, j (j)}
        <li><Blocks blocks={item} {headingBase} {images} {onref} {onrecording} {highlight} /></li>
      {/each}
    </svelte:element>
  {:else if block.t === 'quote'}
    <blockquote><Blocks blocks={block.children} {headingBase} {images} {onref} {onrecording} {highlight} /></blockquote>
  {:else if block.t === 'pre'}
    <!-- A scrolling block is reached with the keyboard. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    {#if highlight}
      {@const lines = codeRuns(block.text, block.lang, highlight)}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <pre tabindex="0" translate="no" data-lang={block.lang || undefined}><code
          >{#each lines as line, j (j)}{#each line as run, k (k)}{#if run.cls}<span class="tok-{run.cls}"
                  >{markHidden(run.text)}</span
                >{:else}{markHidden(run.text)}{/if}{/each}{#if j < lines.length - 1}{'\n'}{/if}{/each}</code
        ></pre>
    {:else}
      <pre tabindex="0" translate="no"><code>{markHidden(block.text)}</code></pre>
    {/if}
  {:else if block.t === 'hr'}
    <hr />
  {:else if block.t === 'table'}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="scroll" tabindex="0">
      <table>
        {#if block.head.length > 0}
          <thead>
            <tr>
              {#each block.head as cell, j (j)}
                <th><Inlines items={cell} {images} {onref} {onrecording} /></th>
              {/each}
            </tr>
          </thead>
        {/if}
        <tbody>
          {#each block.rows as row, j (j)}
            <tr>
              {#each row as cell, k (k)}
                <td><Inlines items={cell} {images} {onref} {onrecording} /></td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
{/each}

<style>
  p {
    margin: 0 0 0.6em;
    overflow-wrap: anywhere;
  }
  .md-h {
    font-size: 0.95rem;
    margin: 0.8em 0 0.4em;
  }
  ul,
  ol {
    margin: 0 0 0.6em;
    padding-left: 1.4em;
  }
  blockquote {
    margin: 0 0 0.6em;
    padding-left: 0.8em;
    border-left: 3px solid var(--line);
    color: var(--muted);
  }
  pre {
    background: var(--surface-2);
    border-radius: var(--radius);
    padding: 0.6rem 0.8rem;
    overflow: auto;
    margin: 0 0 0.6em;
  }
  .scroll {
    overflow: auto;
    margin: 0 0 0.6em;
  }
  table {
    border-collapse: collapse;
  }
  th,
  td {
    border: 1px solid var(--line);
    padding: 0.2rem 0.5rem;
    text-align: left;
  }
</style>
