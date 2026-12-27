// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import { AudioWorkbench } from './AudioWorkbench';
import { CurrentEntry, entryFor } from './ToolPane';

const encodeCompressedAudio = vi.hoisted(() => vi.fn());
vi.mock('../lib/audio-encode', () => ({ encodeCompressedAudio }));

let duration: number;

const speed = vi.hoisted(() => ({ change: vi.fn(), reduceNoise: vi.fn(), reduceVocals: vi.fn(), changeTone: vi.fn(), addSpace: vi.fn() }));
vi.mock('../lib/audio-speed', async (original) => ({ ...await original<object>(), changeSound: speed.change, reduceNoise: speed.reduceNoise, reduceVocals: speed.reduceVocals, changeTone: speed.changeTone, addSpace: speed.addSpace }));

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
  const file = Object.assign(new File(['x'], 'talk.wav', { type: 'audio/wav' }), { arrayBuffer: async () => new ArrayBuffer(1) });
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });
  await screen.findByText('這個瀏覽器無法輸出 M4A、iPhone 鈴聲');
  return encodeWav;
}

it('exports the chosen format and names the file after it', async () => {
  const encodeWav = await openFile();
  encodeCompressedAudio.mockResolvedValue(new ArrayBuffer(2048));
  expect(screen.getByRole<HTMLOptionElement>('option', { name: /M4A/ }).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'opus' } });
  fireEvent.change(screen.getByLabelText('音質'), { target: { value: '64000' } });
  expect(screen.getByText('檔案約 15.6 KB，原本 1 B')).toBeTruthy();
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
  fireEvent.change(screen.getByLabelText(/^速度/), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('淡出'), { target: { value: '0.5' } });
  expect(screen.getByText('選取 2.0 秒，變速後 1.0 秒')).toBeTruthy();
  expect(screen.getByText('檔案約 23.4 KB，原本 1 B')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '產生 Opus' }));
  await screen.findByRole('link', { name: '下載 Opus' });
  expect(speed.change.mock.calls[0].slice(1, 4)).toEqual([0, 2, { speed: 2, semitones: 0 }]);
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
  fireEvent.change(screen.getByLabelText(/^速度/), { target: { value: '1.5' } });
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV' }));
  report(50);
  fireEvent.click(await screen.findByRole('button', { name: '取消' }));
  expect(() => report(60)).toThrow('已取消');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '產生 WAV' }).disabled).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('cuts out the middle, then changes the speed of what is left', async () => {
  vi.stubGlobal('AudioBuffer', class {
    length: number;
    duration: number;
    sampleRate = 100;
    numberOfChannels = 1;
    plane: Float32Array;
    constructor({ length }: AudioBufferOptions) {
      this.length = length;
      this.duration = length / 100;
      this.plane = new Float32Array(length);
    }
    getChannelData = () => this.plane;
  });
  const encodeWav = await openFile();
  const cutButton = screen.getByRole<HTMLButtonElement>('button', { name: /剪掉這段/ });
  expect(cutButton.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('開始秒數'), { target: { value: '0.5' } });
  fireEvent.change(screen.getByLabelText('結束秒數'), { target: { value: '1' } });
  fireEvent.click(cutButton);
  expect(screen.getByLabelText<HTMLInputElement>('結束秒數').value).toBe('2');
  expect(screen.getByText('留下 1.5 秒')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV' }));
  await screen.findByRole('link', { name: '下載 WAV' });
  // 1.5 秒、每秒 100 個取樣、每個 2 位元組。
  expect((encodeWav.mock.calls as unknown as [ArrayBuffer][])[0]![0].byteLength).toBe(300);

  speed.change.mockClear();
  speed.change.mockResolvedValue({ length: 75, sampleRate: 100, duration: 0.75, numberOfChannels: 1, getChannelData: () => new Float32Array(75) });
  fireEvent.change(screen.getByLabelText(/^速度/), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV' }));
  await screen.findByRole('link', { name: '下載 WAV' });
  expect(speed.change.mock.calls[0][0].length).toBe(150);
  expect(speed.change.mock.calls[0].slice(1, 4)).toEqual([0, 1.5, { speed: 2, semitones: 0 }]);

  fireEvent.change(screen.getByLabelText('開始秒數'), { target: { value: '0.5' } });
  fireEvent.change(screen.getByLabelText('結束秒數'), { target: { value: '1' } });
  expect(screen.getByRole('alert').textContent).toMatch(/^選取的範圍全部剪掉了/);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '產生 WAV' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '還原 0:00.5 – 0:01.0' }));
  expect(screen.getByText('選取 0.5 秒，變速後 0.3 秒')).toBeTruthy();
});

it('removes noise measured on the whole file, before changing the speed', async () => {
  const encodeWav = await openFile();
  const buffer = (length: number) => ({ length, sampleRate: 100, duration: length / 100, numberOfChannels: 1, getChannelData: () => new Float32Array(length) });
  const quiet = buffer(150);
  speed.reduceNoise.mockResolvedValue(quiet);
  speed.change.mockReset().mockResolvedValue(buffer(75));
  fireEvent.change(screen.getByLabelText('結束秒數'), { target: { value: '1.5' } });
  fireEvent.change(screen.getByLabelText(/^強度/), { target: { value: 'normal' } });
  fireEvent.change(screen.getByLabelText(/^速度/), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: /^產生/ }));
  await screen.findByRole('link', { name: /^下載/ });
  const [whole, source, start, end, level] = speed.reduceNoise.mock.calls[0];
  expect([whole.length, source.length, start, end, level]).toEqual([200, 200, 0, 1.5, 'normal']);
  expect(speed.change.mock.calls[0].slice(0, 4)).toEqual([quiet, 0, 1.5, { speed: 2, semitones: 0 }]);
  expect(encodeWav).toHaveBeenCalledOnce();
});

it('turns the singer down before changing the key', async () => {
  const planes = [new Float32Array(200).fill(0.5), new Float32Array(200).fill(0.2)];
  const stereo = { length: 200, sampleRate: 100, duration: 2, numberOfChannels: 2, getChannelData: (channel: number) => planes[channel]! };
  vi.stubGlobal('AudioContext', class { decodeAudioData = async () => stereo; close = async () => undefined; });
  await openFile();
  const vocals = () => screen.getByLabelText<HTMLSelectElement>(/^人聲/);
  expect(vocals().disabled).toBe(false);
  fireEvent.change(vocals(), { target: { value: 'remove' } });
  fireEvent.change(screen.getByLabelText(/^升降幾個半音/), { target: { value: '-3' } });
  const backing = { ...stereo };
  speed.reduceVocals.mockReset().mockResolvedValue(backing);
  speed.change.mockReset().mockResolvedValue(stereo);
  fireEvent.click(screen.getByRole('button', { name: /^產生/ }));
  await screen.findByRole('link', { name: /^下載/ });
  expect(speed.reduceVocals.mock.calls[0]!.slice(0, 4)).toEqual([stereo, 0, 2, 'remove']);
  expect(speed.change.mock.calls[0]![0]).toBe(backing);
});

it('adjusts the tone last, and keeps a mix made by hand while comparing', async () => {
  await openFile();
  const effect = () => screen.getByLabelText<HTMLSelectElement>('效果');
  const bass = () => screen.getByLabelText<HTMLInputElement>('低音（100 Hz）');
  expect(effect().value).toBe('flat');
  fireEvent.change(effect(), { target: { value: 'bass' } });
  expect(bass().value).toBe('6');
  fireEvent.change(bass(), { target: { value: '9' } });
  expect(effect().selectedOptions[0]!.text).toBe('自己調整');
  expect(screen.getByText('低音 +9，中低音 +2')).toBeTruthy();
  fireEvent.change(effect(), { target: { value: 'flat' } });
  expect(bass().value).toBe('0');
  fireEvent.change(effect(), { target: { value: 'own' } });
  expect(bass().value).toBe('9');

  const buffer = (length: number) => ({ length, sampleRate: 100, duration: length / 100, numberOfChannels: 1, getChannelData: () => new Float32Array(length) });
  const fast = buffer(100);
  speed.change.mockReset().mockResolvedValue(fast);
  speed.changeTone.mockReset().mockResolvedValue(buffer(100));
  fireEvent.change(screen.getByLabelText(/^速度/), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: /^產生/ }));
  await screen.findByRole('link', { name: /^下載/ });
  expect(speed.changeTone.mock.calls[0]!.slice(0, 4)).toEqual([fast, 0, 1, [9, 2, 0, 0, 0]]);
  // 改了音色，做好的檔案就不算數。
  fireEvent.change(bass(), { target: { value: '3' } });
  expect(screen.queryByRole('link', { name: /^下載/ })).toBeNull();
});

it('explains why it cannot take the singer out of a mono recording', async () => {
  await openFile();
  expect(screen.getByLabelText<HTMLSelectElement>(/^人聲/).disabled).toBe(true);
  expect(screen.getByText('這段是單聲道，沒有左右的差別，分不出人聲')).toBeTruthy();
});

it('changes the pitch and uses the side that has sound', async () => {
  const planes = [new Float32Array(200).fill(0.5), new Float32Array(200)];
  const stereo = { length: 200, sampleRate: 100, duration: 2, numberOfChannels: 2, getChannelData: (channel: number) => planes[channel]! };
  vi.stubGlobal('AudioContext', class { decodeAudioData = async () => stereo; close = async () => undefined; });
  vi.stubGlobal('AudioBuffer', class {
    duration = 2;
    sampleRate = 100;
    plane = new Float32Array(200);
    length = 200;
    numberOfChannels: number;
    constructor({ numberOfChannels }: AudioBufferOptions) { this.numberOfChannels = numberOfChannels!; }
    getChannelData = () => this.plane;
  });
  await openFile();
  expect(screen.getByText('只有左邊有聲音，選「兩邊都用左聲道」就都聽得到')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/^左右聲道/), { target: { value: 'left' } });
  fireEvent.change(screen.getByLabelText(/^升降幾個半音/), { target: { value: '-3' } });
  expect(screen.getByText('1 個半音就是 1 個 key，長度不變')).toBeTruthy();
  speed.change.mockReset().mockImplementation(async (source) => source);
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV' }));
  await screen.findByRole('link', { name: '下載 WAV' });
  const [source, start, end, change] = speed.change.mock.calls[0];
  expect([source.numberOfChannels, source.getChannelData(0)[9], start, end, change]).toEqual([1, 0.5, 0, 2, { speed: 1, semitones: -3 }]);
});

it('cannot rearrange sound that has only one channel', async () => {
  await openFile();
  expect(screen.getByLabelText<HTMLSelectElement>(/^左右聲道/).disabled).toBe(true);
  expect(screen.getByText('這段是單聲道，兩邊本來就一樣')).toBeTruthy();
});

it('keeps a ringtone under 30 seconds and names it .m4r', async () => {
  duration = 200;
  vi.stubGlobal('AudioContext', class {
    decodeAudioData = async () => ({ length: 200, sampleRate: 1, duration, numberOfChannels: 1, getChannelData: () => new Float32Array(200) });
    close = async () => undefined;
  });
  vi.stubGlobal('AudioEncoder', { isConfigSupported: async () => ({ supported: true }) });
  const { container } = render(<AudioWorkbench wasmReady encodeWav={vi.fn()} />);
  const file = Object.assign(new File(['x'], 'song.mp3', { type: 'audio/mpeg' }), { arrayBuffer: async () => new ArrayBuffer(1) });
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });
  await vi.waitFor(() => expect(screen.getByRole<HTMLOptionElement>('option', { name: /iPhone 鈴聲/ }).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'm4r' } });
  fireEvent.change(screen.getByLabelText('開始秒數'), { target: { value: '60' } });
  expect(screen.getByRole('alert').textContent).toBe('iPhone 鈴聲要短於 30 秒，目前是 140.0 秒');
  const start = screen.getByRole<HTMLButtonElement>('button', { name: '產生 iPhone 鈴聲' });
  expect(start.disabled).toBe(true);

  // 變速 2 倍時，要留原本的 58 秒才會是 29 秒。
  fireEvent.change(screen.getByLabelText(/^速度/), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: '只留前 29 秒' }));
  expect(screen.getByLabelText<HTMLInputElement>('結束秒數').value).toBe('118');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: '只留前 29 秒' })).toBeNull();
  speed.change.mockResolvedValue({ length: 29, sampleRate: 1, duration: 29, numberOfChannels: 1, getChannelData: () => new Float32Array(29) });
  encodeCompressedAudio.mockResolvedValue(new ArrayBuffer(8));
  fireEvent.click(start);
  expect((await screen.findByRole<HTMLAnchorElement>('link', { name: '下載 iPhone 鈴聲' })).download).toBe('song-clip.m4r');
  expect(encodeCompressedAudio.mock.calls[0].slice(1, 3)).toEqual(['m4r', 64000]);
});

/** 從首頁的某個功能進來。`rate` 是每秒幾個取樣，`channels` 是各聲道的聲音。 */
async function openFeature(title: string, { rate = 100, channels = [new Float32Array(200)], aac = true } = {}) {
  vi.stubGlobal('AudioContext', class {
    decodeAudioData = async () => ({
      length: channels[0].length, sampleRate: rate, duration: channels[0].length / rate, numberOfChannels: channels.length, getChannelData: (index: number) => channels[index],
    });
    close = async () => undefined;
  });
  vi.stubGlobal('AudioBuffer', class {
    data: Float32Array[];
    constructor({ length, sampleRate, numberOfChannels }: AudioBufferOptions & { numberOfChannels: number }) {
      Object.assign(this, { length, sampleRate, numberOfChannels, duration: length / sampleRate });
      this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    }
    getChannelData(index: number) { return this.data[index]; }
    copyToChannel(from: Float32Array, index: number) { this.data[index].set(from); }
  });
  vi.stubGlobal('AudioEncoder', { isConfigSupported: async ({ codec }: { codec: string }) => ({ supported: aac || codec === 'opus' }) });
  const entry = (name: string) => entryFor(FEATURES.find((each) => each.title === name)!);
  const page = (name: string) => <CurrentEntry value={entry(name)}><AudioWorkbench wasmReady encodeWav={vi.fn()} /></CurrentEntry>;
  const { container, rerender } = render(page(title));
  const file = Object.assign(new File(['x'], 'song.wav', { type: 'audio/wav' }), { arrayBuffer: async () => new ArrayBuffer(1) });
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });
  await screen.findByRole('button', { name: '▶ 播放選取的片段' });
  await vi.waitFor(() => expect(screen.getByRole<HTMLOptionElement>('option', { name: /Opus/ }).disabled).toBe(false));
  return { container, openNext: (name: string) => rerender(page(name)) };
}

const openTitles = (container: HTMLElement) => [...container.querySelectorAll<HTMLDetailsElement>('.fold-list > details')]
  .map((each) => `${each.open ? '＊' : ''}${each.querySelector('strong')!.textContent}`);

it.each([
  ['剪輯音訊', ['＊選取與剪掉', '其他調整', '輸出格式']],
  ['自動剪掉停頓', ['＊自動剪掉停頓', '其他調整', '輸出格式']],
  ['音訊變速', ['＊播放速度', '其他調整', '輸出格式']],
  ['音訊轉檔', ['＊輸出格式', '其他調整']],
])('%s puts its own setting first', async (title, expected) => {
  const { container } = await openFeature(title);
  expect(openTitles(container)).toEqual(expected);
});

it('prepares a ringtone of 29 seconds, and lets another part be chosen', async () => {
  await openFeature('做手機鈴聲', { rate: 1 });
  expect(screen.getByLabelText<HTMLSelectElement>('輸出格式').value).toBe('m4r');
  expect(screen.getByLabelText<HTMLInputElement>('結束秒數').value).toBe('29');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '產生 iPhone 鈴聲' }).disabled).toBe(false);
});

it('falls back to a format the browser can write', async () => {
  await openFeature('壓縮音訊', { aac: false });
  expect(screen.getByLabelText<HTMLSelectElement>('輸出格式').value).toBe('mp3');
  expect(screen.getByLabelText<HTMLSelectElement>('音質').value).toBe('64000');
  cleanup();
  await openFeature('做手機鈴聲', { aac: false });
  expect(screen.getByLabelText<HTMLSelectElement>('輸出格式').value).toBe('mp3');
});

it('offers 320 kbps only for MP3, and picks the closest quality for the others', async () => {
  await openFeature('剪輯音訊');
  const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  pick('輸出格式', 'mp3');
  pick('音質', '320000');
  expect(screen.getByLabelText<HTMLSelectElement>('音質').value).toBe('320000');
  pick('輸出格式', 'm4a');
  expect(screen.getByLabelText<HTMLSelectElement>('音質').value).toBe('192000');
  expect(screen.queryByRole('option', { name: /320 kbps/ })).toBeNull();
});

it('turns on noise removal and both sides, and keeps them for the same file', async () => {
  const left = Float32Array.from({ length: 200 }, (_, index) => Math.sin(index));
  const { container, openNext } = await openFeature('單聲道與左右聲道', { channels: [left, new Float32Array(200)] });
  expect(screen.getByLabelText<HTMLSelectElement>(/^左右聲道/).value).toBe('left');
  openNext('去除雜音');
  expect(screen.getByLabelText<HTMLSelectElement>(/^強度/).value).toBe('normal');
  openNext('音訊變速');
  expect(container.querySelectorAll('.fold-list > details')[1].querySelector('summary')!.textContent).toBe('其他調整已改：去除雜音、聲道');
  });

it('changes the voice, then adds the echo last and counts the time it keeps ringing', async () => {
  await openFile();
  fireEvent.change(screen.getByLabelText('變成'), { target: { value: 'monster' } });
  expect(screen.getByLabelText<HTMLInputElement>(/^聲音高低/).value).toBe('-10');
  // 自己調過以後，換成別的再換回來還在。
  fireEvent.change(screen.getByLabelText(/^嗓音粗細/), { target: { value: '-4' } });
  expect(screen.getByText('高低 −10，粗細 −4')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('變成'), { target: { value: 'robot' } });
  expect(screen.queryByLabelText(/^聲音高低/)).toBeNull();
  fireEvent.change(screen.getByLabelText('變成'), { target: { value: 'own' } });
  fireEvent.change(screen.getByLabelText('像在哪裡'), { target: { value: 'echo' } });
  fireEvent.change(screen.getByLabelText(/^大小聲/), { target: { value: '50' } });
  fireEvent.change(screen.getByLabelText(/^間隔/), { target: { value: '0.5' } });
  expect(screen.getByText('選取 2.0 秒，加上餘音共 7.0 秒')).toBeTruthy();
  speed.change.mockReset().mockImplementation(async (source) => source);
  speed.addSpace.mockReset().mockImplementation(async (source) => source);
  fireEvent.click(screen.getByRole('button', { name: '產生 WAV' }));
  await screen.findByRole('link', { name: '下載 WAV' });
  expect(speed.change.mock.calls[0][3]).toEqual({ speed: 1, semitones: 0, voice: { style: 'plain', pitch: -10, throat: -4 } });
  expect(speed.addSpace.mock.calls[0][3]).toEqual({ id: 'echo', amount: 50, gapSec: 0.5 });
  expect(speed.change.mock.invocationCallOrder[0]).toBeLessThan(speed.addSpace.mock.invocationCallOrder[0]!);
});

it('starts with an echo when that is what was asked for', async () => {
  const encodeWav = vi.fn(async () => new ArrayBuffer(8));
  render(<CurrentEntry value={entryFor(FEATURES.find(({ slug }) => slug === 'add-echo')!)}><AudioWorkbench wasmReady encodeWav={encodeWav} /></CurrentEntry>);
  const file = Object.assign(new File(['x'], 'talk.wav', { type: 'audio/wav' }), { arrayBuffer: async () => new ArrayBuffer(1) });
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
  expect((await screen.findByLabelText<HTMLSelectElement>('像在哪裡')).value).toBe('echo');
});
