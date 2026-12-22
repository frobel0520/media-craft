// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AudioWorkbench } from './AudioWorkbench';

const encodeCompressedAudio = vi.hoisted(() => vi.fn());
vi.mock('../lib/audio-encode', () => ({ encodeCompressedAudio }));

let duration: number;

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
  expect(screen.getByText('預估檔案大小：約 15.6 KB')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '產生 Opus 並試聽' }));
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: '下載 Opus' });
  expect(link.download).toBe('talk-clip.ogg');
  expect(screen.getByText('片段長度 2.000 秒 · 2.0 KB')).toBeTruthy();
  expect(encodeCompressedAudio.mock.calls[0].slice(1, 3)).toEqual(['opus', 64000]);
  expect(encodeWav).not.toHaveBeenCalled();
});

it('explains a failed export in plain words and still offers WAV', async () => {
  const encodeWav = await openFile();
  encodeCompressedAudio.mockRejectedValue(new Error('EncodingError: codec reclaimed'));
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'opus' } });
  fireEvent.click(screen.getByRole('button', { name: '產生 Opus 並試聽' }));
  expect((await screen.findByRole('alert')).textContent).toBe('無法輸出 Opus，請改用其他格式再試一次');
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'wav' } });
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV 並試聽' }));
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
  expect(screen.getByLabelText<HTMLInputElement>('結束秒數').value).toBe('2.0006');
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV 並試聽' }));
  await screen.findByRole('link', { name: '下載 WAV' });
  expect(encodeWav).toHaveBeenCalledOnce();
});
