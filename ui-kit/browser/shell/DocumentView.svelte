<script lang="ts">
  import { shellOf } from '../../src/shellState.svelte';

  const shell = shellOf();
  $effect(() =>
    shell?.show({
      id: 'document',
      label: 'Document',
      aside: { label: 'Outline', content: outline },
      start: { aside: true },
    }),
  );
</script>

{#snippet outline()}<ul><li><a href="#one">One</a></li></ul>{/snippet}

<h1 id="one">A document</h1>
<p>A text with <a href="#one">a link</a>.</p>
