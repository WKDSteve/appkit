import { describe, expect, it } from 'vitest';
import { clampSize, nextSurface, NO_PLACES, parsePlaces, placesOf, SHELL_SIZES, withView } from './shell-places';

describe('parsePlaces', () => {
  it('gives nothing for a text that is none', () => {
    for (const text of [null, '', '{', '[]', '7', 'null', '"x"']) expect(parsePlaces(text)).toEqual(NO_PLACES);
  });

  it('keeps what is a place and leaves the rest out', () => {
    const text = JSON.stringify({
      icons: true,
      views: {
        list: { side: false, aside: 'yes', sideSize: 200, asideSize: null, sections: { a: true, b: 1 }, more: 1 },
        broken: 3,
        empty: { sections: [] },
      },
    });
    expect(parsePlaces(text)).toEqual({
      icons: true,
      views: { list: { side: false, sideSize: 200, sections: { a: true } }, empty: {} },
    });
    expect(parsePlaces('{"icons":"true","views":[1]}')).toEqual(NO_PLACES);
  });

  it('brings a kept width inside the limits', () => {
    const read = parsePlaces('{"views":{"list":{"sideSize":-4,"asideSize":99999}}}');
    expect(read.views['list']).toEqual({ sideSize: SHELL_SIZES.side.min, asideSize: SHELL_SIZES.aside.max });
  });
});

describe('withView', () => {
  it('changes one view, forgets a field set to undefined, and leaves the other views', () => {
    let places = withView(NO_PLACES, 'list', { side: false, sideSize: 200 });
    places = withView(places, 'board', { aside: true });
    places = withView(places, 'list', { sideSize: undefined });
    expect(places).toStrictEqual({ icons: false, views: { list: { side: false }, board: { aside: true } } });
    expect(NO_PLACES.views).toEqual({});
  });

  it('takes any name for a view', () => {
    const places = parsePlaces(JSON.stringify(withView(NO_PLACES, '__proto__', { side: false })));
    expect(placesOf(places, '__proto__')).toEqual({ side: false });
    expect(placesOf(places, 'constructor')).toEqual({});
  });
});

it('clampSize rounds and stays inside the limits of the panel', () => {
  expect(clampSize('side', 200.4)).toBe(200);
  expect(clampSize('side', 1)).toBe(160);
  expect(clampSize('aside', 1)).toBe(240);
  expect(clampSize('side', 9999)).toBe(480);
});

it('nextSurface goes round in both ways, and starts at an end', () => {
  const order = ['a', 'b', 'c'];
  expect(nextSurface(order, 'a', false)).toBe('b');
  expect(nextSurface(order, 'c', false)).toBe('a');
  expect(nextSurface(order, 'a', true)).toBe('c');
  expect(nextSurface(order, undefined, false)).toBe('a');
  expect(nextSurface(order, undefined, true)).toBe('c');
  expect(nextSurface(order, 'gone', false)).toBe('a');
  expect(nextSurface([], 'a', false)).toBeUndefined();
});
