// @vitest-environment jsdom
// The sign-out button: it wears the rule of base.css, signs out through the app, and stays disabled while that runs, so
// a second press sends no second POST.
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import SignOutButton from './SignOutButton.svelte';

let app: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  if (app) await unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

function build(onsignout: () => unknown, hint = ''): HTMLButtonElement {
  app = mount(SignOutButton, { target: document.body, props: { label: 'Sign out', onsignout, hint } });
  flushSync();
  return document.querySelector<HTMLButtonElement>('button')!;
}

describe('the sign-out button', () => {
  it('is a button of the class sign-out, named by its words, with the hint of the app', () => {
    const button = build(() => undefined, 'Ends the session on this device.');
    expect(button.type).toBe('button');
    expect(button.classList.contains('sign-out')).toBe(true);
    expect(button.textContent?.trim()).toBe('Sign out');
    expect(button.getAttribute('data-hint')).toBe('Ends the session on this device.');
  });

  it('signs out once while the first sign-out still runs, and is usable again after it', async () => {
    let calls = 0;
    let finish: () => void = () => {};
    const button = build(() => {
      calls += 1;
      return new Promise<void>((resolve) => (finish = resolve));
    });
    button.click();
    flushSync();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    button.click();
    expect(calls).toBe(1);
    finish();
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
    expect(button.disabled).toBe(false);
    button.click();
    expect(calls).toBe(2);
  });
});
