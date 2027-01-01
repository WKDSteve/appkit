<script lang="ts">
  import ClearSelect from '../../src/ClearSelect.svelte';
  import { floatingIn } from '../../src/floating';
  import { fill } from '../../src/i18n';
  import MultiSelect from '../../src/MultiSelect.svelte';
  import OptionsFloat from '../../src/OptionsFloat.svelte';
  import { optionsTexts, type OptionsKey } from '../../src/options-words';
  import Toast from '../../src/Toast.svelte';

  const LONG = 'Changed in the last seven days';
  let range = $state('week');
  let open = $state<HTMLDialogElement>();
  const floating = floatingIn('parts.floats');
  const t = (key: OptionsKey, params?: Record<string, string>) => fill(optionsTexts.en[key], params);
  let chosen = $state<string[]>(['one']);
  let options = $state(false);
  let picker = $state<HTMLDialogElement>();
</script>

<h1>Parts</h1>

<!-- The chosen words are the longest: the select is just as wide as they and its padding need. -->
<label
  >Updated
  <ClearSelect value={range} clearLabel="Remove the selection Updated" onclear={() => (range = '')} onchange={(e) => (range = e.currentTarget.value)}>
    <option value="">Any time</option>
    <option value="week">{LONG}</option>
  </ClearSelect></label
>
<span id="words">{LONG}</span>

<MultiSelect
  label="Labels"
  options={[{ value: 'one', label: LONG }, { value: 'two', label: 'Two' }]}
  selected={chosen}
  onchange={(next) => (chosen = next)}
  resetLabel="Show all"
  searchLabel="Find"
/>

<button type="button" id="open-float" onclick={() => open?.showModal()}>Open the float</button>

<!-- As the dialogs of the apps are written: `overflow: auto` of its own, in a rule that is as strong as one on
     `dialog.floating` and comes after it. One thing in it is wider than the float, and it is higher than the float. -->
<dialog bind:this={open} use:floating={{ kind: 'wide', moveLabel: 'Move', moveHint: 'Arrow keys' }} id="float" aria-labelledby="float-title">
  <h2 id="float-title">A float</h2>
  <div class="wide">wider than the float</div>
  <div class="high">higher than the float</div>
  <button type="button" id="last">Last</button>
</dialog>

<!-- The options reach down to the corner where the message stands, and a page of them opens a dialog of its own. -->
<button type="button" id="open-options" onclick={() => (options = true)}>Options</button>
{#snippet page()}
  <button type="button" id="open-picker" onclick={() => picker?.showModal()}>Choose</button>
  <dialog bind:this={picker} id="picker" aria-label="Choose"><button type="button">One</button></dialog>
  <div class="high">higher than the window</div>
{/snippet}
<div class="low">
  <OptionsFloat open={options} title="Options" pages={[{ id: 'one', label: 'One', content: page }]} {t} onclose={() => (options = false)} />
</div>
<Toast
  toast={options ? { kind: 'ok', text: 'Saved. The options do not hide what a change did.' } : null}
  onundo={() => {}}
  ondismiss={() => {}}
  labels={{ undo: 'Undo', dismiss: 'Close' }}
/>

<style>
  #words {
    position: absolute;
    visibility: hidden;
    font-size: max(1rem, var(--font-size));
    white-space: nowrap;
  }
  dialog {
    inline-size: 320px;
    block-size: 240px;
    padding: 1rem;
    overflow: auto;
  }
  .low :global(dialog.options) {
    inset: auto auto 0 0;
  }
  .wide {
    inline-size: 420px;
  }
  .high {
    block-size: 600px;
  }
</style>
