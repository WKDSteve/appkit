import { expect, it } from 'vitest';
import { StatusNews, type StatusField } from './statusField';

const field = (id: string, say?: string): StatusField => ({ id, label: id, text: 'x', ...(say === undefined ? {} : { say }) });

it('tells a thing once, again when it changes, and again when it comes back', () => {
  const news = new StatusNews();
  expect(news.fresh([field('hub'), field('save', 'Not saved')])).toEqual(['Not saved']);
  expect(news.fresh([field('hub'), field('save', 'Not saved')])).toEqual([]);
  expect(news.fresh([field('hub', 'Hub is gone'), field('save', 'Still not saved')])).toEqual(['Hub is gone', 'Still not saved']);
  expect(news.fresh([field('hub', 'Hub is gone'), field('save', '')])).toEqual([]);
  expect(news.fresh([field('hub', 'Hub is gone'), field('save', 'Still not saved')])).toEqual(['Still not saved']);
  expect(news.fresh([])).toEqual([]);
  expect(news.fresh([field('hub', 'Hub is gone')])).toEqual(['Hub is gone']);
});
