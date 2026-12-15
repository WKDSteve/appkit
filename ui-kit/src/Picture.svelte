<script lang="ts">
  // A picture from a `blob:` address the app made. As `<img>` by default; with `background` (the app knows the bytes
  // are an SVG, or of no raster kind it knows) the background of an element with `role="img"` and the description.
  // Why: the browser offers an `<img>` to be opened on its own ("Open image in new tab", a middle click, a drag into the
  // address bar), and a `blob:` document opened there is in the origin of the app; it inherits neither the CSP of the
  // page nor the headers of the route the bytes came from, so an SVG runs its scripts there. No browser offers a
  // background to be opened or dragged. Its size is the picture's own, measured by an image that never enters the page,
  // as an `<img>` would take it (until then the element has no size); within the limits of its place it keeps its
  // proportions (`contain`).
  //
  // Both carry the class `picture`: a place styles it by that class, never by the tag.
  let {
    src,
    alt,
    background = false,
    size,
    cls = '',
    fit = 'contain',
    decoding,
    ...data
  }: {
    src: string;
    /** The description; empty for a picture that only decorates (hidden from screen readers). */
    alt: string;
    /** Draw it only as a background (an SVG): never an address the browser offers to open. */
    background?: boolean;
    /** A square of this many pixels; without it the picture keeps its own size. */
    size?: number;
    cls?: string;
    /** How a picture fills a box of other proportions (a small square thumbnail takes `cover`). */
    fit?: 'contain' | 'cover';
    decoding?: 'async' | 'sync' | 'auto';
    /** Data attributes the app and its tests find the picture by. */
    [key: `data-${string}`]: string | boolean | undefined;
  } = $props();

  let natural = $state<{ src: string; width: number; height: number } | null>(null);
  $effect(() => {
    if (!background || size !== undefined) return;
    const url = src;
    let live = true;
    const probe = new Image();
    probe.onload = () => {
      // An SVG without a size of its own is drawn at the size an `<img>` gives it.
      if (live) natural = { src: url, width: probe.naturalWidth || 300, height: probe.naturalHeight || 150 };
    };
    probe.src = url;
    return () => {
      live = false;
      probe.onload = null;
    };
  });
  const own = $derived(natural?.src === src ? natural : null);

  /** The address inside `url("…")`: a quote, a backslash or a line break cannot end it (they are percent-encoded). */
  function cssUrl(url: string): string {
    return url.replace(/["\\\n\r\f]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  }
</script>

{#if !background}
  <img
    class="picture {cls}"
    class:sized={size !== undefined}
    {src}
    {alt}
    width={size}
    height={size}
    {decoding}
    style:object-fit={size !== undefined || fit === 'cover' ? fit : undefined}
    {...data}
  />
{:else}
  <span
    class="picture background {cls}"
    role={alt ? 'img' : undefined}
    aria-label={alt || undefined}
    aria-hidden={alt ? undefined : 'true'}
    style:background-image={`url("${cssUrl(src)}")`}
    style:background-size={fit}
    style:--picture-width={size !== undefined ? `${size}px` : own ? `${own.width}px` : undefined}
    style:--picture-ratio={size !== undefined ? '1' : own ? `${own.width} / ${own.height}` : undefined}
    {...data}
  ></span>
{/if}

<style>
  img {
    max-width: 100%;
    max-height: 24rem;
    height: auto;
    vertical-align: middle;
  }
  img.sized {
    height: revert-layer;
  }
  /* The size through properties, so the place it stands in can still set it (a tile of a fixed size). */
  .background {
    display: inline-block;
    width: var(--picture-width, 0);
    aspect-ratio: var(--picture-ratio, 1);
    max-width: 100%;
    max-height: 24rem;
    vertical-align: middle;
    background-repeat: no-repeat;
    background-position: center;
    /* The picture is the content: forced colours keep it as it is. */
    forced-color-adjust: none;
  }
</style>
