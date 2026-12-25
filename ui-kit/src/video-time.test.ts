import { describe, expect, it } from 'vitest';
import {
  chapterAfter,
  chapterAt,
  chapterBefore,
  playerAction,
  readChapters,
  recordingPlace,
  stampLink,
  stampSeconds,
  stampText,
} from './video-time';

describe('a place as text', () => {
  it('is minutes and seconds, and hours from one hour on', () => {
    expect(stampText(0)).toBe('00:00');
    expect(stampText(312)).toBe('05:12');
    expect(stampText(312.9)).toBe('05:12');
    expect(stampText(3599)).toBe('59:59');
    expect(stampText(3723)).toBe('1:02:03');
    expect(stampText(36000)).toBe('10:00:00');
  });
  it('reads what is no time as the start', () => {
    expect(stampText(-4)).toBe('00:00');
    expect(stampText(Number.NaN)).toBe('00:00');
    expect(stampText(Number.POSITIVE_INFINITY)).toBe('00:00');
  });
  it('is read back from what somebody typed', () => {
    expect(stampSeconds('05:12')).toBe(312);
    expect(stampSeconds(' 5:12 ')).toBe(312);
    expect(stampSeconds('1:02:03')).toBe(3723);
    expect(stampSeconds('5:12.5')).toBe(312.5);
    expect(stampSeconds('90:00')).toBe(5400);
  });
  it('takes nothing that could be something else', () => {
    for (const text of ['312', '5:1', '5:60', '1:60:00', 'a:12', '', '5:12:', '-5:12', '1:2:03:04']) {
      expect(stampSeconds(text), text).toBeNull();
    }
  });
  it('goes there and back', () => {
    for (const s of [0, 59, 60, 312, 3599, 3600, 86399]) expect(stampSeconds(stampText(s))).toBe(s);
  });
});

describe('a link as a place in a recording', () => {
  it('names the file and the second', () => {
    expect(recordingPlace('assets/videos/meeting.webm#t=312')).toEqual({ file: 'assets/videos/meeting.webm', start: 312 });
    expect(recordingPlace('assets/videos/meeting.webm')).toEqual({ file: 'assets/videos/meeting.webm', start: 0 });
    expect(recordingPlace('a.MP4#t=12.5')).toEqual({ file: 'a.MP4', start: 12.5 });
    expect(recordingPlace('talk.mp3#t=5:12')).toEqual({ file: 'talk.mp3', start: 312 });
    expect(recordingPlace('talk.mp3#t=npt:1:02:03')).toEqual({ file: 'talk.mp3', start: 3723 });
  });
  it('takes the start of a range, and the time among other parts of the fragment', () => {
    expect(recordingPlace('a.webm#t=10,20')?.start).toBe(10);
    expect(recordingPlace('a.webm#t=,20')?.start).toBe(0);
    expect(recordingPlace('a.webm#track=audio&t=7')?.start).toBe(7);
    expect(recordingPlace('a.webm#chapter-2')?.start).toBe(0);
  });
  it('keeps a query with the file', () => {
    expect(recordingPlace('a.webm?v=2#t=3')).toEqual({ file: 'a.webm?v=2', start: 3 });
  });
  it('is none for another kind of file or a time that cannot be read', () => {
    expect(recordingPlace('assets/shot.png#t=3')).toBeNull();
    expect(recordingPlace('notes.md')).toBeNull();
    expect(recordingPlace('webm')).toBeNull();
    expect(recordingPlace('a.webm#t=soon')).toBeNull();
    expect(recordingPlace('a.webm#t=-3')).toBeNull();
  });
  it('is none, and throws nothing, for a fragment that is not encoded as an address is', () => {
    for (const href of ['a.webm#t=%', 'a.webm#t=%E0%A4%A', 'a.webm#t=5%3', 'a.webm#x=%&t=%zz']) {
      expect(() => recordingPlace(href), href).not.toThrow();
      expect(recordingPlace(href), href).toBeNull();
    }
    // a broken part that is not the time does not take the time away
    expect(recordingPlace('a.webm#x=%&t=7')).toEqual({ file: 'a.webm', start: 7 });
    expect(recordingPlace('a.webm#t=5%3A12')).toEqual({ file: 'a.webm', start: 312 });
  });
  it('is written as a Markdown link with whole seconds', () => {
    expect(stampLink('assets/videos/meeting.webm', 312.7)).toBe('[05:12](assets/videos/meeting.webm#t=312)');
    expect(stampLink('a.webm', 3723)).toBe('[1:02:03](a.webm#t=3723)');
    const link = stampLink('a.webm', 75) ?? '';
    expect(recordingPlace(/\((.*)\)/.exec(link)?.[1] ?? '')).toEqual({ file: 'a.webm', start: 75 });
  });
});

const VTT = `WEBVTT

NOTE made by hand

intro
00:00.000 --> 01:30.000
Welcome

01:30.000 --> 00:05:00.000 line:0
The plan
with a second line

01:00:00.000 --> 01:10:00.500
Questions
`;

describe('the chapters of a WebVTT file', () => {
  it('are its cues, the first line of text the title', () => {
    expect(readChapters(VTT)).toEqual({
      chapters: [
        { start: 0, end: 90, title: 'Welcome' },
        { start: 90, end: 300, title: 'The plan' },
        { start: 3600, end: 4200.5, title: 'Questions' },
      ],
      problems: [],
    });
  });
  it('are read with any line ending and a byte order mark', () => {
    const crlf = `\uFEFF${VTT.replaceAll('\n', '\r\n')}`;
    expect(readChapters(crlf).chapters).toHaveLength(3);
    expect(readChapters(crlf).problems).toEqual([]);
    expect(readChapters(VTT.replaceAll('\n', '\r')).chapters).toHaveLength(3);
  });
  it('come sorted by their start', () => {
    const vtt = 'WEBVTT\n\n00:10.000 --> 00:20.000\nB\n\n00:00.000 --> 00:10.000\nA\n';
    expect(readChapters(vtt).chapters.map((c) => c.title)).toEqual(['A', 'B']);
  });
  it('name what could not be taken and keep the rest', () => {
    const vtt = [
      'WEBVTT',
      '',
      '00:00.000 --> 00:10.000',
      'A',
      '',
      '00:05.000 --> 00:20.000',
      'over A',
      '',
      '00:20 --> 00:30.000',
      'short time',
      '',
      '00:30.000 --> 00:40.000',
      '',
      '00:50.000 --> 00:40.000',
      'backwards',
      '',
      '00:40.000 --> 00:50.000',
      'D',
    ].join('\n');
    expect(readChapters(vtt)).toEqual({
      chapters: [
        { start: 0, end: 10, title: 'A' },
        { start: 40, end: 50, title: 'D' },
      ],
      problems: [
        { line: 9, what: 'bad_time' },
        { line: 12, what: 'no_title' },
        { line: 14, what: 'bad_time' },
        { line: 6, what: 'overlap' },
      ],
    });
  });
  it('take one chapter per start: a second one that begins at the same second is named and left out', () => {
    const vtt = 'WEBVTT\n\n00:10.000 --> 00:10.000\nA\n\n00:10.000 --> 00:10.000\nB\n\n00:10.000 --> 00:20.000\nC\n';
    expect(readChapters(vtt)).toEqual({
      chapters: [{ start: 10, end: 10, title: 'A' }],
      problems: [
        { line: 6, what: 'same_start' },
        { line: 9, what: 'same_start' },
      ],
    });
  });
  it('say when the file does not begin as WebVTT, and still read it', () => {
    const read = readChapters('00:00.000 --> 00:10.000\nA\n');
    expect(read.problems).toEqual([{ line: 1, what: 'no_header' }]);
    expect(read.chapters).toEqual([]);
    expect(readChapters('').problems).toEqual([{ line: 1, what: 'no_header' }]);
    expect(readChapters('WEBVTT\n').chapters).toEqual([]);
  });
});

describe('where a recording is among its chapters', () => {
  const chapters = [
    { start: 0, end: 90, title: 'A' },
    { start: 90, end: 300, title: 'B' },
    { start: 400, end: 500, title: 'C' },
  ];
  it('is the chapter that has begun and not ended', () => {
    expect(chapterAt(chapters, 0)).toBe(0);
    expect(chapterAt(chapters, 89.9)).toBe(0);
    expect(chapterAt(chapters, 90)).toBe(1);
    expect(chapterAt(chapters, 350)).toBe(-1);
    expect(chapterAt(chapters, 499)).toBe(2);
    expect(chapterAt(chapters, 500)).toBe(-1);
    expect(chapterAt([], 5)).toBe(-1);
  });
  it('goes back to the start of the running chapter, and from its first seconds to the one before', () => {
    expect(chapterBefore(chapters, 200)).toBe(90);
    expect(chapterBefore(chapters, 92)).toBe(0);
    expect(chapterBefore(chapters, 2)).toBe(0);
    expect(chapterBefore(chapters, 350)).toBe(90);
    expect(chapterBefore([], 50)).toBe(0);
  });
  it('goes on to the next chapter, or nowhere after the last', () => {
    expect(chapterAfter(chapters, 0)).toBe(90);
    expect(chapterAfter(chapters, 90)).toBe(400);
    expect(chapterAfter(chapters, 400)).toBeNull();
    expect(chapterAfter([], 0)).toBeNull();
  });
});

describe('the keys of the player', () => {
  const video = { tag: 'VIDEO' };
  it('play, seek, leap and jump', () => {
    expect(playerAction({ key: ' ' }, video)).toEqual({ do: 'toggle' });
    expect(playerAction({ key: 'k' }, video)).toEqual({ do: 'toggle' });
    expect(playerAction({ key: 'ArrowLeft' }, video)).toEqual({ do: 'seek', by: -5 });
    expect(playerAction({ key: 'ArrowRight' }, video)).toEqual({ do: 'seek', by: 5 });
    expect(playerAction({ key: 'ArrowRight', shiftKey: true }, video)).toEqual({ do: 'seek', by: 30 });
    expect(playerAction({ key: 'ArrowLeft', shiftKey: true }, video)).toEqual({ do: 'seek', by: -30 });
    expect(playerAction({ key: 'Home' }, video)).toEqual({ do: 'to', where: 'start' });
    expect(playerAction({ key: 'End' }, video)).toEqual({ do: 'to', where: 'end' });
    expect(playerAction({ key: 'PageUp' }, video)).toEqual({ do: 'chapter', dir: -1 });
    expect(playerAction({ key: 'PageDown' }, video)).toEqual({ do: 'chapter', dir: 1 });
  });
  it('leave a button its Space and a field its text, and close from anywhere', () => {
    expect(playerAction({ key: ' ' }, { tag: 'button' })).toBeNull();
    expect(playerAction({ key: 'ArrowLeft' }, { tag: 'BUTTON' })).toEqual({ do: 'seek', by: -5 });
    expect(playerAction({ key: 'ArrowLeft' }, { tag: 'INPUT' })).toBeNull();
    expect(playerAction({ key: 'k' }, { tag: 'TEXTAREA' })).toBeNull();
    expect(playerAction({ key: 'Home' }, { tag: 'DIV', editable: true })).toBeNull();
    expect(playerAction({ key: 'Escape' }, { tag: 'INPUT' })).toEqual({ do: 'close' });
  });
  it('are not the chords of the page or the browser', () => {
    expect(playerAction({ key: 'ArrowLeft', altKey: true }, video)).toBeNull();
    expect(playerAction({ key: 'k', ctrlKey: true }, video)).toBeNull();
    expect(playerAction({ key: 'End', metaKey: true }, video)).toBeNull();
    expect(playerAction({ key: 'x' }, video)).toBeNull();
  });
});
