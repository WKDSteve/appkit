<script lang="ts">
  // A row of formatting buttons over a Markdown text field (a textarea): bold, italic, heading, the lists, code, a
  // block of code, a link and a quote. Each puts Markdown into the field (`markdownEdit.ts`); the field stays text.
  // The keys Ctrl/Cmd+B, I and K do the same in the field. One tab stop: the arrow keys, Home and End walk the buttons
  // (the toolbar pattern); a button gives the focus back to the field, with the change selected.
  import { applyToField, formatMarkdown, formatOfKey, MD_FORMATS, type MdFormat } from './markdownEdit';

  let {
    target,
    labels,
    disabled = false,
    keys = true,
  }: {
    /** The field the buttons act on; nothing happens while it is not there. */
    target: HTMLTextAreaElement | undefined;
    /** The name of the toolbar (`toolbar`) and of each button, in the language of the page. */
    labels: Record<MdFormat | 'toolbar', string>;
    /** The field cannot be changed: the buttons say so and do nothing. */
    disabled?: boolean;
    /** The keys Ctrl/Cmd+B, I, K in the field. */
    keys?: boolean;
  } = $props();

  /** What each button shows; the name is in `labels` (aria-label and title). */
  const GLYPHS: Record<MdFormat, string> = {
    bold: 'B',
    italic: 'I',
    heading: 'H',
    bullet: '•',
    numbered: '1.',
    task: '☐',
    code: '</>',
    codeblock: '{ }',
    link: '↗',
    quote: '❝',
  };
  /** The keys of the formats that have one (`formatOfKey`), for `aria-keyshortcuts`. */
  const SHORTCUTS: Partial<Record<MdFormat, string>> = {
    bold: 'Control+B Meta+B',
    italic: 'Control+I Meta+I',
    link: 'Control+K Meta+K',
  };
  /** The groups of the row: the text, the lines, the code, the rest. */
  const GROUPS: MdFormat[][] = [
    ['bold', 'italic', 'heading'],
    ['bullet', 'numbered', 'task'],
    ['code', 'codeblock'],
    ['link', 'quote'],
  ];

  let active = $state(0);
  const buttons: (HTMLButtonElement | undefined)[] = [];

  function apply(format: MdFormat): void {
    const field = target;
    if (!field || disabled || field.disabled || field.readOnly) return;
    applyToField(field, formatMarkdown(field.value, field.selectionStart ?? 0, field.selectionEnd ?? 0, format));
  }

  $effect(() => {
    const field = target;
    if (!field || !keys) return;
    const onkey = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      const format = formatOfKey(event);
      if (format === null) return;
      event.preventDefault();
      // The key is the field's now: a shortcut of the page on window (Ctrl+K opens a palette) must not fire too.
      event.stopPropagation();
      apply(format);
    };
    field.addEventListener('keydown', onkey);
    return () => field.removeEventListener('keydown', onkey);
  });

  function walk(event: KeyboardEvent): void {
    const last = MD_FORMATS.length - 1;
    const to =
      event.key === 'ArrowRight'
        ? (active + 1) % MD_FORMATS.length
        : event.key === 'ArrowLeft'
          ? (active + last) % MD_FORMATS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : -1;
    if (to < 0) return;
    event.preventDefault();
    active = to;
    buttons[to]?.focus();
  }
</script>

<div class="md-toolbar" role="toolbar" aria-label={labels.toolbar} tabindex="-1" onkeydown={walk}>
  {#each GROUPS as group, g (g)}
    {#if g > 0}<span class="sep" role="separator" aria-orientation="vertical"></span>{/if}
    <div class="group">
      {#each group as format (format)}
        {@const index = MD_FORMATS.indexOf(format)}
        <button
          bind:this={buttons[index]}
          type="button"
          class={format}
          aria-label={labels[format]}
          title={labels[format]}
          aria-disabled={disabled || !target ? 'true' : undefined}
          tabindex={index === active ? 0 : -1}
          data-md-format={format}
          onfocus={() => (active = index)}
          aria-keyshortcuts={keys ? SHORTCUTS[format] : undefined}
          onmousedown={(e) => {
            // The field keeps its selection and the focus: a click acts on what was selected there. Only the default
            // of `mousedown` stops the focus from moving (that of `pointerdown` does not, in Chrome); a tap still gets
            // its `click`, and the field keeps the on-screen keyboard.
            e.preventDefault();
          }}
          onclick={() => apply(format)}><span aria-hidden="true">{GLYPHS[format]}</span></button
        >
      {/each}
    </div>
  {/each}
</div>

<style>
  .md-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem;
  }
  .md-toolbar:focus {
    outline: none;
  }
  .group {
    display: flex;
    gap: 0.125rem;
  }
  .sep {
    inline-size: 0;
    align-self: stretch;
    border-inline-start: 1px solid var(--line);
    margin-inline: 0.125rem;
  }
  button {
    min-inline-size: 28px;
    min-block-size: 28px;
    padding: 0 0.35rem;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    cursor: pointer;
    font: inherit;
    line-height: 1;
  }
  @media (hover: hover) {
    button:hover {
      background: var(--surface-2);
    }
  }
  button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  button[aria-disabled='true'] {
    cursor: default;
    opacity: 0.55;
  }
  .bold span {
    font-weight: 700;
  }
  .italic span {
    font-style: italic;
    font-family: Georgia, 'Times New Roman', serif;
  }
  .code span,
  .codeblock span {
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    font-size: 0.85em;
  }
  @media (pointer: coarse) {
    button {
      min-inline-size: 44px;
      min-block-size: 44px;
    }
  }
</style>
