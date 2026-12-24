// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AudioWorkbench } from './AudioWorkbench';

const encodeCompressedAudio = vi.hoisted(() => vi.fn());
vi.mock('../lib/audio-encode', () => ({ encodeCompressedAudio }));

let duration: number;

const speed = vi.hoisted(() => ({ change: vi.fn() }));
vi.mock('../lib/audio-speed', async (original) => ({ ...await original<object>(), changeAudioSpeed: speed.change }));

beforeEach(() => {
  duration = 2;
  vi.stubGlobal('AudioContext', class {
    decodeAudioData = async () => ({
      length: 200, sampleRate: 100, duration, numberOfChannels: 1, getChannelData: () => new Float32Array(200),
    });
    close = async () => undefined;
  });
  vi.stubGlobal('AudioEncoder', { isConfigSupported: async ({ codec }: { codec: string }) => ({ supported: codec === 'opus' }) });
  URL.createObjectURL = () => 'blob:clip';
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  encodeCompressedAudio.mockReset();
});

async function openFile() {
  const encodeWav = vi.fn(async () => new ArrayBuffer(8));
  const { container } = render(<AudioWorkbench wasmReady encodeWav={encodeWav} />);
  const file = Object.assign(new File(['x'], 'talk.mp3', { type: 'audio/mpeg' }), { arrayBuffer: async () => new ArrayBuffer(1) });
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });
  await screen.findByText('這個瀏覽器無法輸出 M4A');
  return encodeWav;
}

it('exports the chosen format and names the file after it', async () => {
  const encodeWav = await openFile();
  encodeCompressedAudio.mockResolvedValue(new ArrayBuffer(2048));
  expect(screen.getByRole<HTMLOptionElement>('option', { name: /M4A/ }).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'opus' } });
  fireEvent.change(screen.getByLabelText('音質'), { target: { value: '64000' } });
  expect(screen.getByText('檔案約 15.6 KB')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '產生 Opus' }));
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: '下載 Opus' });
  expect(link.download).toBe('talk-clip.ogg');
  expect(screen.getByText('完成，2.0 KB')).toBeTruthy();
  expect(encodeCompressedAudio.mock.calls[0].slice(1, 3)).toEqual(['opus', 64000]);
  expect(encodeWav).not.toHaveBeenCalled();
});

it('explains a failed export in plain words and still offers WAV', async () => {
  const encodeWav = await openFile();
  encodeCompressedAudio.mockRejectedValue(new Error('EncodingError: codec reclaimed'));
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'opus' } });
  fireEvent.click(screen.getByRole('button', { name: '產生 Opus' }));
  expect((await screen.findByRole('alert')).textContent).toBe('無法輸出 Opus，請改用其他格式再試一次');
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'wav' } });
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV' }));
  await screen.findByRole('link', { name: '下載 WAV' });
  expect(encodeWav).toHaveBeenCalledOnce();
});

it('keeps a selection dragged close to the end valid', async () => {
  duration = 2.0006;
  const encodeWav = await openFile();
  // 波形寬 2000.6 px，1 px 等於 1 毫秒。
  Element.prototype.getBoundingClientRect = () => ({ left: 0, width: 2000.6 }) as DOMRect;
  Element.prototype.setPointerCapture = () => undefined;
  const area = document.querySelector('.waveform')!;
  for (const [type, clientX] of [['pointerdown', 500], ['pointermove', 2000.55]] as const) {
    const event = new MouseEvent(type, { bubbles: true, button: 0 });
    Object.defineProperty(event, 'clientX', { value: clientX });
    fireEvent(area, event);
  }
  expect(screen.getByLabelText<HTMLInputElement>('結束秒數').value).toBe('2.001');
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV' }));
  await screen.findByRole('link', { name: '下載 WAV' });
  expect(encodeWav).toHaveBeenCalledOnce();
});

it('changes the speed first, then applies the effects to the shorter sound', async () => {
  await openFile();
  speed.change.mockResolvedValue({ length: 100, sampleRate: 100, duration: 1, numberOfChannels: 1, getChannelData: () => new Float32Array(100).fill(0.5) });
  encodeCompressedAudio.mockResolvedValue(new ArrayBuffer(2048));
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'opus' } });
  fireEvent.change(screen.getByLabelText(/^播放速度/), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('淡出'), { target: { value: '0.5' } });
  expect(screen.getByText('選取 2.0 秒，變速後 1.0 秒')).toBeTruthy();
  expect(screen.getByText('檔案約 15.6 KB')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '產生 Opus' }));
  await screen.findByRole('link', { name: '下載 Opus' });
  expect(speed.change.mock.calls[0].slice(1, 4)).toEqual([0, 2, 2]);
  const clip = encodeCompressedAudio.mock.calls[0][0];
  expect(clip.frames).toBe(100);
  expect(clip.read(99, 1)[0]).toBe(0);
});

it('stops the work when cancelled and can start again', async () => {
  await openFile();
  let report = (_percent: number) => undefined as void;
  speed.change.mockImplementationOnce((_source, _start, _end, _speed, onProgress) => {
    report = onProgress;
    return new Promise(() => undefined);
  });
  fireEvent.change(screen.getByLabelText(/^播放速度/), { target: { value: '1.5' } });
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV' }));
  report(50);
  fireEvent.click(await screen.findByRole('button', { name: '取消' }));
  expect(() => report(60)).toThrow('已取消');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '產生 WAV' }).disabled).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});
