<script lang="ts">
  // The text of a file as lines of coloured runs (`highlight`), each run set as text in a `<span class="tok-…">`: no
  // HTML string is made, a `<script>` in the text stays text. Hidden characters show as `⟦U+…⟧` (`markHidden`). The
  // numbers of the lines come from CSS (a counter), so a copy of the text does not take them along. `runs` gives runs
  // the app made itself (from another highlighter); without it the text is coloured by `lang`. The colours of the
  // classes are rules of `base.css` (`.tok-<class>`), shared with the code blocks of the markdown reader.
  import { highlight, type Run } from './highlight';
  import { markHidden } from './text';

  let {
    text,
    lang = 'plaintext',
    runs,
    lineNumbers = false,
    label,
  }: {
    text: string;
    lang?: string;
    runs?: Run[][];
    lineNumbers?: boolean;
    /** The name of the scrolling block for a screen reader (the name of the file). */
    label?: string;
  } = $props();

  // A final line break ends the last line; it opens no empty line of its own.
  const lines = $derived.by(() => {
    const all = runs ?? highlight(text, lang);
    const last = all[all.length - 1];
    return all.length > 1 && last !== undefined && last.length === 0 && /\n$/.test(text) ? all.slice(0, -1) : all;
  });
  const digits = $derived(String(lines.length).length);
</script>

<!-- A scrolling block is reached with the keyboard. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<pre
  class="code-view"
  class:numbered={lineNumbers}
  style:--digits={digits}
  tabindex="0"
  translate="no"
  aria-label={label}><code
    >{#each lines as line, i (i)}<span class="line"
        >{#each line as run, j (j)}{#if run.cls}<span class="tok-{run.cls}">{markHidden(run.text)}</span
            >{:else}{markHidden(run.text)}{/if}{/each}</span
      >{#if i < lines.length - 1}{'\n'}{/if}{/each}</code
  ></pre>

<style>
  .code-view {
    background: var(--surface-2);
    border-radius: var(--radius);
    padding: 0.6rem 0.8rem;
    margin: 0 0 0.6em;
    overflow: auto;
    font-family: var(--mono);
    tab-size: 4;
  }
  .code-view code {
    font: inherit;
  }
  .numbered code {
    counter-reset: line;
  }
  .numbered .line::before {
    counter-increment: line;
    content: counter(line);
    /* No name for a screen reader: the number is a mark of the place, not part of the text. */
    content: counter(line) / '';
    display: inline-block;
    min-width: calc(var(--digits, 2) * 1ch);
    margin-right: 1.5ch;
    text-align: right;
    color: var(--muted);
    -webkit-user-select: none;
    user-select: none;
  }
</style>
