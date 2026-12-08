import { describe, expect, it } from 'vitest';
import { fieldsWithoutHint } from './formHints';

describe('fieldsWithoutHint', () => {
  it('finds a field without one, and not one with a hint on its label', () => {
    const src = [
      '<label><span>Title</span><input type="text" /></label>',
      '<label data-hint="The name."><span>Name</span><input /></label>',
      '<label><span data-hint="On the span only">Prio</span><select></select></label>',
      '{#if x}<textarea data-hint="Body"></textarea>{/if}',
      '<input type="file" hidden /><input type="hidden" /><textarea readonly></textarea>',
      '<MultiSelect hint="Areas" /><MultiSelect />',
      '{#snippet row()}<input use:tooltip={"x"} /><input readonly={busy} />{/snippet}',
      '<Card data-hint="A prop, not an element"><input type="date" /></Card>',
    ].join('\n');
    expect(fieldsWithoutHint(src, 'T.svelte').map((m) => `${m.line}:${m.field}`)).toEqual([
      '1:input[type=text]',
      '3:select',
      '6:MultiSelect',
      '7:input',
      '8:input[type=date]',
    ]);
  });

  it('judges a field of a snippet where the snippet is written, not where it is drawn', () => {
    const src = [
      '{#snippet bare()}<input />{/snippet}',
      '{#snippet held()}<label data-hint="Due"><input type="date" /></label>{/snippet}',
      '<label data-hint="Drawn here">{@render bare()}{@render held()}</label>',
    ].join('\n');
    expect(fieldsWithoutHint(src, 'S.svelte').map((m) => `${m.line}:${m.field}`)).toEqual(['1:input']);
  });

  it('takes a hint on any element around the field, however far up', () => {
    const src = '<section data-hint="The whole form"><div><p><input /></p></div></section>';
    expect(fieldsWithoutHint(src, 'F.svelte')).toEqual([]);
  });

  it('knows the field components of the kit by their own hint prop', () => {
    const src = ['<PickField hint="Owner" />', '<PickField />', '<PickList />', '<label data-hint="x"><PickList /></label>'].join('\n');
    expect(fieldsWithoutHint(src, 'P.svelte').map((m) => `${m.line}:${m.field}`)).toEqual(['2:PickField', '3:PickList']);
  });

  it('counts a select and a textarea, names the file, and reads a readonly with a value as a field', () => {
    const src = '<select></select>\n<textarea readonly={locked}></textarea>';
    expect(fieldsWithoutHint(src, 'x/R.svelte')).toEqual([
      { file: 'x/R.svelte', line: 1, field: 'select' },
      { file: 'x/R.svelte', line: 2, field: 'textarea' },
    ]);
  });
});
