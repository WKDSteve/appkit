// @vitest-environment jsdom
// A picture of the app: a raster image as `<img>`; with `background` (an SVG) only the background of a role=img, which
// the browser does not offer to open on its own, at its own size once measured, with an address that cannot end the
// `url("…")` it stands in. A picture without a description is hidden from screen readers.
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Picture from './Picture.svelte';

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function show(props: Record<string, unknown>): HTMLElement {
  app = mount(Picture, { target: document.body, props: props as never });
  flushSync();
  return document.body;
}

describe('Picture', () => {
  it('is an <img> by default, with its size as a square when one is given', () => {
    const body = show({ src: 'blob:http://localhost/1', alt: 'A dot', size: 16, 'data-asset': 'assets/dot.png' });
    const img = body.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:http://localhost/1');
    expect(img.getAttribute('alt')).toBe('A dot');
    expect(img.getAttribute('width')).toBe('16');
    expect(img.dataset.asset).toBe('assets/dot.png');
    expect(img.classList.contains('picture')).toBe(true);
  });

  it('as a background has no address to open: a role=img with the description and the address in its style', () => {
    const body = show({ src: 'blob:http://localhost/2', alt: 'A drawing', background: true, cls: 'md-img' });
    expect(body.querySelector('img, [src], [href]')).toBeNull();
    const picture = body.querySelector<HTMLElement>('.picture.md-img')!;
    expect(picture.tagName).toBe('SPAN');
    expect(picture.getAttribute('role')).toBe('img');
    expect(picture.getAttribute('aria-label')).toBe('A drawing');
    expect(picture.draggable).toBe(false);
    expect(picture.style.backgroundImage).toBe('url("blob:http://localhost/2")');
  });

  it('takes the size the picture has of its own, measured by an image outside the page', () => {
    const probes: { onload: (() => void) | null; src: string; naturalWidth: number; naturalHeight: number }[] = [];
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        src = '';
        naturalWidth = 40;
        naturalHeight = 20;
        constructor() {
          probes.push(this);
        }
      },
    );
    const body = show({ src: 'blob:http://localhost/3', alt: 'A drawing', background: true });
    const picture = body.querySelector<HTMLElement>('[role="img"]')!;
    expect(picture.style.getPropertyValue('--picture-width')).toBe('');
    expect(probes[0]?.src).toBe('blob:http://localhost/3');
    probes[0]!.onload!();
    flushSync();
    expect(picture.style.getPropertyValue('--picture-width')).toBe('40px');
    expect(picture.style.getPropertyValue('--picture-ratio')).toBe('40 / 20');
  });

  it('keeps a quote, a backslash or a line break of the address from ending its url("…")', () => {
    const body = show({ src: 'blob:http://localhost/4") , url("https://tracker.example/x', alt: 'x', background: true, size: 8 });
    const style = body.querySelector<HTMLElement>('[role="img"]')!.style.backgroundImage;
    // One address in one url("…"): only its own two quotes, the one of the address is encoded.
    expect(style.match(/"/g)).toHaveLength(2);
    expect(style).toBe('url("blob:http://localhost/4%22) , url(%22https://tracker.example/x")');
  });

  it('without a description only decorates: hidden from screen readers, no role', () => {
    const body = show({ src: 'blob:http://localhost/5', alt: '', background: true, size: 8 });
    const picture = body.querySelector<HTMLElement>('.picture')!;
    expect(picture.getAttribute('role')).toBeNull();
    expect(picture.getAttribute('aria-hidden')).toBe('true');
  });
});
