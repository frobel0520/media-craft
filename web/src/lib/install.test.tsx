// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { HomeHelp } from '../components/HomeHelp';
import { onFilesOpened } from './launch-files';

const card = () => screen.queryByRole('region', { name: '裝成 App' });

afterEach(() => {
  cleanup();
  act(() => void window.dispatchEvent(new Event('appinstalled')));
  delete (navigator as { standalone?: boolean }).standalone;
  vi.unstubAllGlobals();
});

function offerInstall() {
  const prompt = vi.fn(async () => ({ outcome: 'accepted' as const }));
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
  act(() => void window.dispatchEvent(event));
  return prompt;
}

it('offers to install only when the browser can, and hides once used', () => {
  render(<HomeHelp />);
  expect(card()).toBeNull();
  const prompt = offerInstall();
  fireEvent.click(screen.getByRole('button', { name: '安裝' }));
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(card()).toBeNull();
});

it('explains the steps on iPhone, and says nothing when opened from the home screen', () => {
  Object.assign(navigator, { standalone: false });
  const { unmount } = render(<HomeHelp />);
  expect(card()!.textContent).toContain('加入主畫面');
  expect(screen.queryByRole('button', { name: '安裝' })).toBeNull();
  unmount();
  Object.assign(navigator, { standalone: true });
  render(<HomeHelp />);
  expect(card()).toBeNull();
});

it('does not offer again inside the installed app', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)' }));
  render(<HomeHelp />);
  offerInstall();
  expect(card()).toBeNull();
});

it('receives the files opened from the computer and skips the ones that are gone', async () => {
  let consumer: ((params: { files?: { getFile: () => Promise<File> }[] }) => void) | undefined;
  vi.stubGlobal('launchQueue', { setConsumer: (next: typeof consumer) => { consumer = next; } });
  const receive = vi.fn();
  onFilesOpened(receive);
  consumer!({ files: [] });
  const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
  consumer!({ files: [{ getFile: async () => { throw new Error('gone'); } }, { getFile: async () => file }] });
  await vi.waitFor(() => expect(receive).toHaveBeenCalledWith([file]));
  expect(receive).toHaveBeenCalledTimes(1);
});
