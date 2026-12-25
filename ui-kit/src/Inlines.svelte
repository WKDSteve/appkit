<script lang="ts">
  import { drawableImageUrl } from './image-url';
  import type { ImageSource, Inline, RefInline } from './markdown';
  import { markHidden } from './text';
  import Inlines from './Inlines.svelte';
  import Picture from './Picture.svelte';

  // `images` is the app's way to the files of `assets/`: without it every image stays its description. `inLink`:
  // an image inside a link is not a button of its own (a button inside a link is no valid element). `onref`: what a
  // plain click on a reference of the app does (`ParseOptions.refs`); the link keeps its route, so a click with a
  // modifier, a middle click and "open in a new tab" are the browser's. `onrecording`: what a place in a recording
  // does (`ParseOptions.recordings`): the page opens its player at that second. Without it the place is its words.
  let {
    items,
    images,
    inLink = false,
    onref,
    onrecording,
  }: {
    items: Inline[];
    images?: ImageSource;
    inLink?: boolean;
    onref?: (ref: RefInline, event: MouseEvent) => void;
    onrecording?: (file: string, start: number, event: MouseEvent) => void;
  } = $props();

  const fileName = (src: string) => src.slice(src.lastIndexOf('/') + 1);

  /** A plain click (the left button, no modifier) goes to the app; every other click stays the browser's. */
  function clickRef(ref: RefInline, event: MouseEvent): void {
    if (!onref || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onref(ref, event);
  }
</script>

{#each items as item, i (i)}
  {#if item.t === 'text'}
    {markHidden(item.text)}
  {:else if item.t === 'code'}
    <code translate="no">{markHidden(item.text)}</code>
  {:else if item.t === 'br'}
    <br />
  {:else if item.t === 'em'}
    <em><Inlines items={item.children} {images} {inLink} {onref} {onrecording} /></em>
  {:else if item.t === 'strong'}
    <strong><Inlines items={item.children} {images} {inLink} {onref} {onrecording} /></strong>
  {:else if item.t === 'del'}
    <del><Inlines items={item.children} {images} {inLink} {onref} {onrecording} /></del>
  {:else if item.t === 'ref'}
    {@const ref = item}
    {#if ref.external}
      <!-- an address outside the app: the browser opens it in a new tab, the app is not asked -->
      <a href={ref.href} class="ref" data-ref-kind={ref.kind} target="_blank" rel="noopener noreferrer nofollow"
        ><Inlines items={ref.children} {images} inLink={true} /></a
      >
    {:else}
      <a href={ref.href} class="ref" data-ref-kind={ref.kind} onclick={(e) => clickRef(ref, e)}
        ><Inlines items={ref.children} {images} inLink={true} /></a
      >
    {/if}
  {:else if item.t === 'recording'}
    {@const place = item}
    {#if onrecording && !inLink}
      {@const play = onrecording}
      <button
        type="button"
        class="recording"
        data-recording={place.file}
        data-at={place.start}
        onclick={(e) => play(place.file, place.start, e)}><Inlines items={place.children} {images} inLink={true} /></button
      >
    {:else}
      <Inlines items={place.children} {images} {inLink} />
    {/if}
  {:else if item.t === 'link'}
    {#if item.href}
      <a href={item.href} rel="noopener noreferrer nofollow" target="_blank"
        ><Inlines items={item.children} {images} inLink={true} /></a
      >{#if item.host}<span class="host"> ({item.host})</span>{/if}
    {:else}
      <Inlines items={item.children} {images} {inLink} />
    {/if}
  {:else if item.t === 'image'}
    {@const src = item.src}
    {#if src !== undefined && images}
      {@const url = drawableImageUrl(images.url(src))}
      {@const alt = markHidden(item.alt) || fileName(src)}
      {#if url === null}
        <span class="missing">{images.missing}: {alt}</span>
      {:else if url === undefined}
        <span class="alt">{alt}</span>
      {:else if images.open && !inLink}
        {@const open = images.open}
        <button type="button" class="img-open" title={alt} onclick={() => open(src, url, alt)}
          ><Picture src={url} {alt} background={images.background?.(url) ?? false} cls="md-img" decoding="async" /></button
        >
      {:else}
        <Picture src={url} {alt} background={images.background?.(url) ?? false} cls="md-img" decoding="async" />
      {/if}
    {:else}
      <span class="alt">{markHidden(item.alt)}</span>
    {/if}
  {/if}
{/each}

<style>
  a {
    color: var(--accent);
    overflow-wrap: anywhere;
  }
  code {
    background: var(--surface-2);
    border-radius: 3px;
    padding: 0 0.25em;
  }
  .alt,
  .host,
  .missing {
    color: var(--muted);
  }
  .missing {
    font-style: italic;
  }
  :global(.picture.md-img) {
    display: inline-block;
    max-width: 100%;
    max-height: 24rem;
    height: auto;
    vertical-align: middle;
  }
  /* A place in a recording: a button in the line of the text, told from a link by its frame. */
  .recording {
    font: inherit;
    font-variant-numeric: tabular-nums;
    color: var(--text);
    background: var(--surface-2);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 0 0.35em;
    min-block-size: 24px;
    cursor: pointer;
  }
  .recording:hover {
    border-color: var(--accent);
  }
  .img-open {
    display: inline-block;
    padding: 0;
    border: 0;
    background: none;
    cursor: zoom-in;
    max-width: 100%;
  }
</style>
