// The example page of the player over the page, built and checked by `../videofloat.browser.cjs`: a text with two
// places in a recording, and the player they open. The recording is made here: ten minutes of a quiet tone as a WAV
// file, which every browser plays, held as a blob the way an app holds a recording it read with its session.

import '../../src/tokens.css';
import '../../src/base.css';
import './example.css';
import { mount } from 'svelte';
import VideoFloat from '../../src/VideoFloat.svelte';
import { floatingIn } from '../../src/floating';
import { sourceHolder } from '../../src/video-source';
import { stampLink } from '../../src/video-time';
import { live } from './live.svelte';

const SECONDS = 600;
const RATE = 8000;

/** A WAV file of `SECONDS` (8 bit, one channel): a tone so quiet that nobody hears the test. */
function recording(): Blob {
  const samples = SECONDS * RATE;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, 'data');
  view.setUint32(40, samples, true);
  for (let i = 0; i < samples; i += 1) bytes[44 + i] = 128 + (i % 40 < 20 ? 1 : -1);
  return new Blob([bytes], { type: 'audio/wav' });
}

const holder = sourceHolder();
const said = document.querySelector('#said');

/** The keys the page itself saw: none of those typed in the player may be among them. */
const pageKeys: string[] = [];
window.addEventListener('keydown', (event) => pageKeys.push(event.key));

const props = live({
  open: false,
  src: null as string | null,
  title: 'Weekly, 12 December',
  start: 0,
  sound: true,
  chapters: [
    { start: 0, end: 90, title: 'Welcome' },
    { start: 90, end: 300, title: 'The plan' },
    { start: 300, end: 600, title: 'Open questions' },
  ],
  progress: null as number | null,
  problem: null as string | null,
  onclose: () => {
    props.open = false;
    props.src = null;
    holder.close();
  },
  oninsertstamp: (seconds: number) => {
    if (said) said.textContent = stampLink('assets/videos/weekly.webm', seconds) ?? '';
  },
  onchapterhere: (seconds: number) => {
    if (said) said.textContent = `chapter at ${seconds}`;
  },
  labels: {
    close: 'Close the player',
    chapters: 'Chapters',
    noChapters: 'No chapters yet',
    insertStamp: 'Insert time',
    insertStampHint: 'Writes a link to this second where you were typing',
    chapterHere: 'Chapter here',
    chapterHereHint: 'A new chapter begins at this second',
    loading: 'Reading the recording',
    loadingPercent: 'Reading the recording: {percent} %',
    position: 'Position',
    nowChapter: 'Chapter: {title}',
    ownWindow: 'Own window',
    ownWindowHint: 'A small window that stays above the other programs',
    inOwnWindow: 'The recording plays in its own window.',
    backToPage: 'Back into the page',
  },
  float: floatingIn('appkit.example.floats'),
  floatParams: { kind: 'videofloat', moveLabel: 'Move the player', moveHint: 'Arrow keys move it, Shift with the arrow keys changes its size', handle: true },
});

const target = document.querySelector('#player');
const player = target ? (mount(VideoFloat, { target, props }) as { leadTo(seconds: number): void }) : null;

async function openAt(seconds: number): Promise<void> {
  // The same place asked again while the player is open: the second it names has not changed, so the player is led.
  const again = props.open && props.src !== null && props.start === seconds;
  props.start = seconds;
  props.open = true;
  if (again) player?.leadTo(seconds);
  if (props.src !== null) return;
  const answer = await holder.open(async () => recording());
  if (typeof answer === 'object' && 'url' in answer) props.src = answer.url;
}

for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-at]')) {
  button.addEventListener('click', () => void openAt(Number(button.dataset.at)));
}

Object.assign(window, { pageKeys, holder });
