<script lang="ts">
  import ClearSelect from '../../src/ClearSelect.svelte';
  import { floatingIn } from '../../src/floating';

  const LONG = 'Changed in the last seven days';
  let range = $state('week');
  let open = $state<HTMLDialogElement>();
  const floating = floatingIn('parts.floats');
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

<button type="button" id="open-float" onclick={() => open?.showModal()}>Open the float</button>

<!-- As the dialogs of the apps are written: `overflow: auto` of its own, in a rule that is as strong as one on
     `dialog.floating` and comes after it. One thing in it is wider than the float, and it is higher than the float. -->
<dialog bind:this={open} use:floating={{ kind: 'wide', moveLabel: 'Move', moveHint: 'Arrow keys' }} id="float" aria-labelledby="float-title">
  <h2 id="float-title">A float</h2>
  <div class="wide">wider than the float</div>
  <div class="high">higher than the float</div>
  <button type="button" id="last">Last</button>
</dialog>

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
  .wide {
    inline-size: 420px;
  }
  .high {
    block-size: 600px;
  }
</style>
