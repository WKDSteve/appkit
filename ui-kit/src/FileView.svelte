<script lang="ts">
  // A file shown by its kind (`fileKind` of its name): a picture as `<img>` (an SVG only as a background), markdown through the app's reader (the
  // `markdown` snippet; without it as plain text), CSV and TSV as a table, other text coloured by `CodeView`, PDF and
  // HTML only as a link into a new tab (never inside the page: they could run script or ask for more than the page
  // may), and the rest as its name with "show in folder" when the app can do that. The module reads no file: the app
  // hands over the text (`text`, the first `limit` bytes; `truncated` when there is more) or a URL (`url`, for a
  // picture, a PDF or an HTML file). A URL that is not http(s), blob: or a picture's data: is not used. The URL of a
  // PDF or an HTML file is the app's to make safe: a document that cannot run script in the page's origin (a `blob:` of
  // a PDF, an HTML text that starts with a CSP that allows no script, or a route that answers with a CSP `sandbox`).
  import type { Snippet } from 'svelte';
  import CodeView from './CodeView.svelte';
  import CsvTable from './CsvTable.svelte';
  import Picture from './Picture.svelte';
  import { fileKind, MAX_PREVIEW_TEXT, safeFileUrl, type FileViewLabels } from './files';
  import { fill } from './i18n';
  import { tooltip } from './tooltip';

  let {
    name,
    text,
    truncated = false,
    limit = MAX_PREVIEW_TEXT,
    url,
    onreveal,
    markdown,
    lineNumbers = true,
    labels,
  }: {
    /** The name or path of the file: its kind and the name a screen reader hears. */
    name: string;
    /** The text of the file (its first `limit` bytes); undefined while the app is still reading it. */
    text?: string;
    /** The file is longer than `text`. */
    truncated?: boolean;
    /** How many bytes `text` holds at most (for the note). */
    limit?: number;
    /** Where the app serves the file: the picture's source, the target of the link into a new tab. */
    url?: string;
    /** Show the file in the folder of the system; without it there is no such button. */
    onreveal?: () => void;
    /** How the app shows a markdown text (its reader, with its references). */
    markdown?: Snippet<[string]>;
    lineNumbers?: boolean;
    labels: FileViewLabels;
  } = $props();

  const kind = $derived(fileKind(name));
  const base = $derived(name.split(/[/\\]/).pop() ?? name);
  const href = $derived(url === undefined ? undefined : safeFileUrl(url, kind.kind));
  const size = $derived(limit >= 1024 * 1024 ? `${Math.round(limit / (1024 * 1024))} MB` : `${Math.round(limit / 1024)} kB`);
  const needsText = $derived(kind.kind === 'markdown' || kind.kind === 'table' || kind.kind === 'text');
</script>

<div class="file-view" data-kind={kind.kind}>
  {#if kind.kind === 'image'}
    {#if href}
      <!-- An SVG only as a background: an <img> the browser offers to open on its own, and an SVG opened there runs
           its scripts in the page's origin (Picture.svelte). -->
      <Picture src={href} alt={base} background={kind.ext === 'svg'} cls="file-image" />
    {:else}
      <p class="file-note">{labels.noPreview}</p>
    {/if}
  {:else if kind.kind === 'pdf' || kind.kind === 'html'}
    {#if href}
      <p>
        <a {href} target="_blank" rel="noopener noreferrer" use:tooltip={labels.openTabHint}
          >{fill(labels.openTab, { name: base })}</a
        >
      </p>
    {:else}
      <p class="file-note">{labels.noPreview}</p>
    {/if}
  {:else if needsText}
    {#if text === undefined}
      <p class="file-note" role="status">{labels.loading}</p>
    {:else if kind.kind === 'markdown' && markdown}
      {@render markdown(text)}
    {:else if kind.kind === 'table'}
      <CsvTable
        {text}
        sep={kind.ext === 'tsv' ? '\t' : ','}
        labels={{
          name: base,
          raw: labels.raw,
          table: labels.table,
          hint: labels.tableHint,
          moreRows: labels.moreRows,
          moreColumns: labels.moreColumns,
        }}
      />
    {:else}
      <CodeView {text} lang={kind.lang} {lineNumbers} label={base} />
    {/if}
    {#if text !== undefined && truncated}
      <p class="file-note">{fill(labels.truncated, { size })}</p>
    {/if}
  {:else}
    <p class="file-note">{labels.noPreview}</p>
  {/if}
  {#if onreveal && kind.kind !== 'image' && !needsText}
    <p>
      <button type="button" use:tooltip={labels.revealHint} onclick={() => onreveal?.()}>{labels.reveal}</button>
    </p>
  {/if}
</div>

<style>
  .file-view :global(.file-image) {
    display: block;
    max-width: 100%;
    height: auto;
    background-color: var(--surface-2);
    border-radius: var(--radius);
  }
  .file-note {
    color: var(--muted);
  }
</style>
