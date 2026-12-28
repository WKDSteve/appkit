// A window of its own for a part of the page (Document Picture-in-Picture): small, above the other programs, and with
// the styles of the page. Only some browsers have it, and only for a press of the person; without it a caller offers
// no button (`canOwnWindow`).

interface PictureInPicture {
  requestWindow(options: { width: number; height: number }): Promise<Window>;
}

const pictureInPicture = (): PictureInPicture | undefined =>
  (window as unknown as { documentPictureInPicture?: PictureInPicture }).documentPictureInPicture;

/** Whether this browser can open one. */
export const canOwnWindow = (): boolean => typeof pictureInPicture()?.requestWindow === 'function';

/** What of the root element the styles look at: the theme, the language, the classes. */
const ROOT_ATTRIBUTES = /^(data-.*|lang|dir|class|translate)$/;

/**
 * Open a window with the styles, the theme and the language of the page, empty but for that; null when the browser
 * says no. A page has one at a time: a second one closes the first.
 */
export async function openOwnWindow(options: { width: number; height: number; title: string }): Promise<Window | null> {
  let opened: Window;
  try {
    const { width, height } = options;
    const asked = pictureInPicture()?.requestWindow({ width, height });
    if (!asked) return null;
    opened = await asked;
  } catch {
    return null;
  }
  opened.document.title = options.title;
  copyStyles(document, opened);
  const root = document.documentElement;
  const mirror = (): void => copyRoot(root, opened.document.documentElement);
  mirror();
  // The theme or the language changed in the page: the window follows.
  const watch = new MutationObserver(mirror);
  watch.observe(root, { attributes: true });
  opened.addEventListener('pagehide', () => watch.disconnect(), { once: true });
  return opened;
}

function copyRoot(from: Element, to: Element): void {
  for (const { name } of [...to.attributes]) if (ROOT_ATTRIBUTES.test(name) && !from.hasAttribute(name)) to.removeAttribute(name);
  for (const { name, value } of from.attributes) if (ROOT_ATTRIBUTES.test(name)) to.setAttribute(name, value);
}

/**
 * The style sheets of the page: a file is linked again, and what stands in the page itself goes over as a constructed
 * sheet, never as a `<style>` element, which a strict policy (`style-src 'self'`) refuses in the new window too.
 */
function copyStyles(from: Document, to: Window): void {
  const Sheet = (to as unknown as { CSSStyleSheet: typeof CSSStyleSheet }).CSSStyleSheet;
  const made: CSSStyleSheet[] = [];
  for (const sheet of [...from.styleSheets, ...(from.adoptedStyleSheets ?? [])]) {
    if (sheet.disabled) continue;
    if (sheet.href) {
      const link = to.document.createElement('link');
      link.rel = 'stylesheet';
      link.href = sheet.href;
      if (sheet.media.mediaText) link.media = sheet.media.mediaText;
      to.document.head.append(link);
      continue;
    }
    try {
      const text = [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
      const copy = new Sheet({ media: sheet.media.mediaText, baseURL: from.baseURI });
      copy.replaceSync(text);
      made.push(copy);
    } catch {
      // A sheet that cannot be read (another origin): the window does without it.
    }
  }
  if (made.length > 0) to.document.adoptedStyleSheets = made;
}
