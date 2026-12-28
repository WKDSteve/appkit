import { describe, expect, it } from 'vitest';
import { folderLabel, pageTitle } from './title';

describe('pageTitle', () => {
  it('names the vault after the app', () => {
    expect(pageTitle('Tasks', 'tasks-vault')).toBe('Tasks - tasks-vault');
    expect(pageTitle('Tasks', 'tricentis-vault')).toBe('Tasks - tricentis-vault');
  });

  it('is the app alone while no vault is open', () => {
    for (const none of [undefined, null, '', '  ', '/', '\\']) expect(pageTitle('Tasks', none)).toBe('Tasks');
  });

  it('takes the last part of a path, never the path', () => {
    expect(pageTitle('Rules', 'E:\\repos\\rules-vault')).toBe('Rules - rules-vault');
    expect(pageTitle('Rules', '/home/me/rules-vault/')).toBe('Rules - rules-vault');
  });
});

describe('folderLabel', () => {
  it('shows characters that hide or reorder the name', () => {
    expect(folderLabel(`a${String.fromCodePoint(0x202e)}b`)).toBe('a⟦U+202E⟧b');
  });

  it('cuts a long name between characters', () => {
    const long = folderLabel('😀'.repeat(100));
    expect([...long]).toHaveLength(80);
    expect(long.endsWith('😀…')).toBe(true);
    expect(folderLabel('x'.repeat(80))).toBe('x'.repeat(80));
  });
});
