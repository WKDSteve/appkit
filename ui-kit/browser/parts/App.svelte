<script lang="ts">
  import ClearSelect from '../../src/ClearSelect.svelte';

  const LONG = 'Changed in the last seven days';
  let range = $state('week');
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

<style>
  #words {
    position: absolute;
    visibility: hidden;
    font-size: max(1rem, var(--font-size));
    white-space: nowrap;
  }
</style>
