<script lang="ts">
  // A CSV or TSV text as a table (the first row is the head), with a switch to its raw text (coloured by `CodeView`).
  // At most `MAX_TABLE_ROWS` rows, `MAX_TABLE_COLUMNS` columns and `MAX_TABLE_CELLS` cells are read; a note says
  // when there were more. Every cell is set as text.
  import CodeView from './CodeView.svelte';
  import { isNumberCell, parseDelimited, MAX_TABLE_ROWS } from './files';
  import { fill } from './i18n';
  import { tooltip } from './tooltip';

  export interface CsvTableLabels {
    /** The name of the table and of the raw text for a screen reader (the name of the file). */
    name: string;
    /** The switch while the table shows. */
    raw: string;
    /** The switch while the raw text shows. */
    table: string;
    /** Hover hint of the switch. */
    hint: string;
    /** The note when rows were left out; `{n}` is the number shown. */
    moreRows: string;
    /** The note when columns were left out; `{n}` is the number shown. */
    moreColumns: string;
  }

  let {
    text,
    sep = ',',
    labels,
    maxRows = MAX_TABLE_ROWS,
  }: {
    text: string;
    sep?: ',' | '\t';
    labels: CsvTableLabels;
    maxRows?: number;
  } = $props();

  let raw = $state(false);
  const parsed = $derived(parseDelimited(text, sep, maxRows));
  const head = $derived(parsed.rows[0] ?? []);
  const body = $derived(parsed.rows.slice(1));
  const width = $derived(parsed.rows.reduce((n, row) => Math.max(n, row.length), 0));
</script>

<div class="csv-table">
  <div class="csv-bar">
    <button type="button" aria-pressed={raw} use:tooltip={labels.hint} onclick={() => (raw = !raw)}
      >{raw ? labels.table : labels.raw}</button
    >
  </div>
  {#if raw}
    <CodeView {text} lang={sep === '\t' ? 'tsv' : 'csv'} label={labels.name} />
  {:else}
    <!-- A scrolling block is reached with the keyboard. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="scroll" tabindex="0" role="region" aria-label={labels.name}>
      <table>
        {#if head.length > 0}
          <thead>
            <tr>
              {#each Array.from({ length: width }, (_, k) => head[k] ?? '') as cell, k (k)}
                <th scope="col">{cell}</th>
              {/each}
            </tr>
          </thead>
        {/if}
        <tbody>
          {#each body as row, j (j)}
            <tr>
              {#each Array.from({ length: width }, (_, k) => row[k] ?? '') as cell, k (k)}
                <td class:num={isNumberCell(cell)}>{cell}</td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if parsed.truncated}
      <p class="csv-more">{fill(labels.moreRows, { n: Math.max(0, parsed.rows.length - 1) })}</p>
    {/if}
    {#if parsed.columnsTruncated}
      <p class="csv-more">{fill(labels.moreColumns, { n: width })}</p>
    {/if}
  {/if}
</div>

<style>
  .csv-bar {
    display: flex;
    justify-content: flex-end;
    margin: 0 0 0.4em;
  }
  .scroll {
    overflow: auto;
    max-height: 70vh;
    margin: 0 0 0.6em;
  }
  table {
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }
  th,
  td {
    border: 1px solid var(--line);
    padding: 0.2rem 0.5rem;
    text-align: left;
    white-space: pre-wrap;
    vertical-align: top;
  }
  th {
    position: sticky;
    top: 0;
    background: var(--surface-2);
  }
  td.num {
    text-align: right;
  }
  .csv-more {
    color: var(--muted);
    margin: 0;
  }
</style>
