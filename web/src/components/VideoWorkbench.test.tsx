// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../lib/features';
import type { VideoMark } from '../lib/video-mark';
import { CurrentEntry, entryFor, OpenFeature, ToolPane } from './ToolPane';
import { VideoWorkbench } from './VideoWorkbench';

const { arrangeVideo, inspectVideo, runExtractAudio, runVideoToGif, transcodeVideo, transcodeWithSound } = vi.hoisted(() => ({
  arrangeVideo: vi.fn(), inspectVideo: vi.fn(), runExtractAudio: vi.fn(), runVideoToGif: vi.fn(), transcodeVideo: vi.fn(), transcodeWithSound: vi.fn(),
}));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
const playChanged = vi.hoisted(() => vi.fn());
vi.mock('../lib/voice-preview', () => ({ playChanged }));
vi.mock('../lib/video-arrange', () => ({ arrangeVideo }));
const followFrames = vi.hoisted(() => vi.fn());
vi.mock('../lib/follow-path', async (original) => ({ ...(await original<object>()), followFrames }));
vi.mock('../lib/video-sound', () => ({ transcodeWithSound }));
vi.mock('../lib/video-runner', async (original) => ({ ...(await original<object>()), runExtractAudio, runVideoToGif, transcodeVideo }));

/** 和網站上一樣：從首頁的功能進來，再用選單換成別的功能。 */
function Video({ start = '壓縮影片', ...props }: { start?: string; unsupported?: Parameters<typeof VideoWorkbench>[0]['unsupported'] }) {
  const [entry, setEntry] = useState(() => entryFor(FEATURES.find(({ title }) => title === start)!));
  return (
    <OpenFeature value={(feature) => setEntry(entryFor(feature))}>
      <CurrentEntry value={entry}><VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} {...props} /></CurrentEntry>
    </OpenFeature>
  );
}

const openFeature = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: '換成其他影片功能' }));
  fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name }));
};

const pickVideo = (container: HTMLElement, name: string, size = 1) => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${name}`, revokeObjectURL: () => undefined }));
  const file = Object.defineProperty(new File(['x'], name, { type: 'video/mp4' }), 'size', { value: size });
  fireEvent.change(container.querySelector('#video-file-picker')!, { target: { files: [file] } });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  arrangeVideo.mockReset();
  inspectVideo.mockReset();
  transcodeVideo.mockReset();
  transcodeWithSound.mockReset();
});

describe('VideoWorkbench', () => {
  const fold = (title: string) => screen.getByText(title, { selector: 'strong' }).closest('details')!;
  const summary = (title: string) => fold(title).querySelector('summary')!.textContent!.replace(title, '');
  const openClip = (start: string, name = 'clip.mp4') => {
    vi.stubGlobal('OffscreenCanvas', class { getContext = () => new Proxy({}, { get: () => () => undefined, set: () => true }); });
    const { container } = render(<Video start={start} />);
    pickVideo(container, name);
    loadMetadata(container, 10);
    return container;
  };
  const checked = () => screen.getAllByRole('radio').find((radio) => radio.getAttribute('aria-checked') === 'true')!.textContent;

  it('only asks how small when compressing, and explains what the chosen size means', () => {
    openClip('壓縮影片');
    expect(checked()).toBe('依原檔比例');
    // 要壓縮的人不會選「原畫質」。
    expect(screen.queryByRole('radio', { name: '原畫質' })).toBeNull();
    const size = screen.getByLabelText<HTMLInputElement>(/目標檔案大小/);
    expect(screen.getByText(/目標檔案大小/).textContent).toBe('目標檔案大小：原檔的 60%（建議）');
    fireEvent.change(size, { target: { value: '20' } });
    expect(screen.getByText(/目標檔案大小/).textContent).toBe('目標檔案大小：原檔的 20%（檔案最小，畫質會變差）');
    fireEvent.click(screen.getByRole('radio', { name: '指定位元率' }));
    expect(screen.getByLabelText('畫質位元率')).toBeTruthy();
    expect(fold('其他調整').open).toBe(false);
    expect(summary('輸出格式與解析度')).toMatch(/ · 720p · 30 fps$/);
  });

  it('only asks for the format when converting, and keeps the quality', () => {
    openClip('影片轉檔');
    const format = screen.getByLabelText<HTMLSelectElement>('輸出格式');
    expect(format.closest('details')).toBeNull();
    expect([...format.options].map(({ value }) => value)).toEqual(['mp4-h264', 'webm-vp9', 'webm-vp8', 'webm-av1', 'mkv-h264', 'mkv-vp9']);
    expect(summary('畫質與大小')).toBe('原畫質 · 原解析度 · 原影格率');
    // 換成壓縮時改回壓縮的設定；自己調過的會留著。
    openFeature('壓縮影片');
    expect(checked()).toBe('依原檔比例');
    expect(summary('輸出格式與解析度')).toMatch(/ · 720p · 30 fps$/);
    fireEvent.click(screen.getByRole('radio', { name: '指定大小' }));
    openFeature('剪影片');
    openFeature('壓縮影片');
    expect(checked()).toBe('指定大小');
  });

  it('switches between video-to-GIF, sound and snapshot', () => {
    loadMetadata(openClip('影片轉 GIF'), 12);
    expect(fold('時間裁切').open).toBe(true);
    expect(summary('格式、尺寸與速度')).toBe('GIF · 480 px · 8 fps · 原速');
    expect(screen.queryByText(/一頓一頓/)).toBeNull();
    fireEvent.change(screen.getByLabelText('影格率'), { target: { value: '15' } });
    fireEvent.change(screen.getByLabelText('播放速度'), { target: { value: '0.5' } });
    // 12 秒慢動作要 360 格，放不下。
    expect(screen.getByText(/一頓一頓/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '只用前 10 秒' }));
    expect(summary('時間裁切')).toMatch(/共 10\.0 秒/);
    expect(screen.queryByText(/一頓一頓/)).toBeNull();

    openFeature('擷取影片畫面');
    expect(screen.getByLabelText('輸出格式')).toBeTruthy();
    expect(screen.queryByText('時間裁切', { selector: 'strong' })).toBeNull();
    openFeature('取出影片的聲音');
    expect(screen.getByLabelText('輸出格式').closest('details')).toBeNull();
    expect(summary('其他調整')).toBe('已改：時間裁切');
    fireEvent.change(screen.getByLabelText('音量'), { target: { value: 'peak' } });
    expect(summary('其他調整')).toBe('已改：時間裁切、音量');
  });

  it('takes snapshots as JPEG when the browser cannot write WebP', () => {
    const { container } = render(<Video start="擷取影片畫面" unsupported={['image/webp', 'image/avif']} />);
    pickVideo(container, 'clip.mp4');

    const select = screen.getByLabelText<HTMLSelectElement>('輸出格式');
    expect(select.value).toBe('image/jpeg');
    expect(Array.from(select.options).filter((option) => option.disabled).map((option) => option.value)).toEqual(['image/webp']);
    expect(screen.getByText('這個瀏覽器無法輸出 WebP')).toBeTruthy();
  });

  it('remembers compression and editing settings separately', () => {
    openClip('剪影片');
    expect(summary('輸出格式與畫質')).toMatch(/ · 原畫質 · 原解析度 · 原影格率$/);
    fireEvent.change(screen.getByLabelText('解析度上限'), { target: { value: '1920' } });
    openFeature('壓縮影片');
    expect(summary('輸出格式與解析度')).toMatch(/ · 720p · 30 fps$/);
    openFeature('剪影片');
    expect(summary('輸出格式與畫質')).toMatch(/ · 原畫質 · 1080p · 原影格率$/);
  });

  it('keeps the resolution when original quality is chosen, and restores it afterwards', () => {
    openClip('影片轉檔');
    fireEvent.click(screen.getByRole('radio', { name: '依原檔比例' }));
    expect(summary('畫質與大小')).toBe('原檔的 60% · 720p · 30 fps');
    fireEvent.click(screen.getByRole('radio', { name: '原畫質' }));
    expect(summary('畫質與大小')).toBe('原畫質 · 原解析度 · 原影格率');
    fireEvent.change(screen.getByLabelText('解析度上限'), { target: { value: '1920' } });
    fireEvent.click(screen.getByRole('radio', { name: '指定位元率' }));
    expect(summary('畫質與大小')).toMatch(/1080p · 原影格率$/);
  });

  it('opens trimming only where it is usually needed, and shows the chosen range', () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: () => undefined }));
    const { container } = render(<Video />);
    fireEvent.change(container.querySelector('#video-file-picker')!, { target: { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })] } });
    const video = container.querySelector('video')!;
    Object.defineProperties(video, { duration: { value: 10 }, videoWidth: { value: 640 }, videoHeight: { value: 360 } });
    fireEvent.loadedMetadata(video);

    expect(fold('時間裁切').open).toBe(false);
    expect(fold('時間裁切').querySelector('summary')!.textContent).toBe('時間裁切整部 10.0 秒');
    expect(screen.queryByRole('button', { name: '重設區間' })).toBeNull();

    fireEvent.change(screen.getByLabelText('開始秒數'), { target: { value: '4' } });
    expect(fold('時間裁切').querySelector('summary')!.textContent).toMatch(/共 6\.0 秒$/);
    fireEvent.click(screen.getByRole('button', { name: '重設區間' }));
    expect(fold('時間裁切').querySelector('summary')!.textContent).toBe('時間裁切整部 10.0 秒');

    openFeature('影片轉 GIF');
    expect(fold('時間裁切').open).toBe(true);
  });

  it('explains a video without a decodable picture and only leaves audio available', async () => {
    const { container } = render(<Video />);
    inspectVideo.mockResolvedValue({ codec: 'hevc', decodable: false, hasAudio: true, width: 1920, height: 1080, durationSec: 5 });
    pickVideo(container, 'iphone.mov');
    fireEvent.loadedMetadata(container.querySelector('video')!);

    expect((await screen.findByRole('alert')).textContent).toContain('HEVC');
    const start = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(壓縮到|輸出 |轉成 |擷取目前|取出音訊（)/ });
    for (const name of ['壓縮影片', '剪影片', '影片轉 GIF', '擷取影片畫面']) {
      openFeature(name);
      expect(start().disabled).toBe(true);
    }
    openFeature('取出影片的聲音');
    expect(start().disabled).toBe(false);
    expect(fold('時間裁切').querySelector('summary')!.textContent).toBe('時間裁切整部 5.0 秒');
  });

  it('ignores the explanation of a file that has already been replaced', async () => {
    const { container } = render(<Video />);
    let finish!: (info: unknown) => void;
    inspectVideo.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    pickVideo(container, 'broken.avi');
    fireEvent.error(container.querySelector('video')!);
    await vi.waitFor(() => expect(inspectVideo).toHaveBeenCalled());

    pickVideo(container, 'good.mp4');
    finish({ codec: 'hevc', decodable: false, hasAudio: true, width: 0, height: 0, durationSec: 5 });
    await Promise.resolve();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  const loadMetadata = (container: HTMLElement, duration: number) => {
    const video = container.querySelector('video')!;
    const size = { videoWidth: { value: 640, configurable: true }, videoHeight: { value: 360, configurable: true } };
    Object.defineProperties(video, { duration: { value: duration, configurable: true }, ...size });
    fireEvent.loadedMetadata(video);
  };

  it('does not call it a change when the length becomes known after the work has started', async () => {
    const { container } = render(<Video start="影片轉 MP3" />);
    pickVideo(container, 'clip.mp4');
    runExtractAudio.mockResolvedValue({ url: 'blob:out', fileName: 'clip-audio.mp3', byteLength: 1, mimeType: 'audio/mpeg', durationMs: 1 });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '取出音訊（MP3）' })));
    expect(runExtractAudio.mock.calls.at(-1)![0]).toMatchObject({ formatId: 'mp3', bitrate: 192_000 });
    loadMetadata(container, 12.0424);
    expect(screen.queryByText('設定已改，下載的是先前的結果')).toBeNull();
    expect(screen.getByRole('link', { name: '下載 MP3' })).toBeTruthy();
    fireEvent.change(container.querySelector('#video-trim-start')!, { target: { value: '2' } });
    expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
  });

  it('works out the length of recordings that do not state it', async () => {
    const { container } = render(<Video />);
    inspectVideo.mockResolvedValue({ codec: 'vp9', decodable: true, hasAudio: true, width: 640, height: 360, durationSec: 6 });
    pickVideo(container, 'recording.webm');
    loadMetadata(container, Infinity);

    const start = () => screen.getByRole<HTMLButtonElement>('button', { name: /^壓縮到/ });
    expect(start().disabled).toBe(true);
    await vi.waitFor(() => expect(start().disabled).toBe(false));
    expect(fold('時間裁切').querySelector('summary')!.textContent).toBe('時間裁切整部 6.0 秒');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores everything a stopped run reports afterwards', async () => {
    type Job = { onProgress: (percent: number) => void; registerAbort: (stop: () => void) => void };
    const jobs: Array<Job & { finish: (value: unknown) => void; fail: (error: Error) => void }> = [];
    runVideoToGif.mockImplementation((job: Job) => new Promise((finish, fail) => {
      jobs.push({ ...job, finish, fail });
      job.registerAbort(() => undefined);
    }));
    const { container } = render(<Video />);
    pickVideo(container, 'clip.mp4');
    loadMetadata(container, 5);
    openFeature('影片轉 GIF');
    const start = () => fireEvent.click(screen.getByRole('button', { name: '轉成 GIF' }));
    const stop = () => fireEvent.click(screen.getByRole('button', { name: '取消' }));
    start();
    stop();
    start();
    await act(async () => {
      jobs[0].onProgress(77);
      jobs[0].fail(new Error('無法讀取這部影片的部分畫面'));
    });
    expect(screen.queryByText('無法讀取這部影片的部分畫面')).toBeNull();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0');
    // 第二次仍在進行，還能取消。
    stop();
    expect(screen.queryByRole('progressbar')).toBeNull();
    await act(async () => jobs[1].finish({ url: 'blob:late', fileName: 'late.gif', byteLength: 1, mimeType: 'image/gif', durationMs: 1 }));
    expect(screen.queryByText(/late\.gif/)).toBeNull();
  });

  it('makes an animated WebP for those who came for one', async () => {
    runVideoToGif.mockReset().mockResolvedValue({ url: 'blob:moving', fileName: 'clip-craft.webp', byteLength: 900, mimeType: 'image/webp', durationMs: 1 });
    const { container } = render(<Video />);
    pickVideo(container, 'clip.mp4');
    loadMetadata(container, 5);
    openFeature('影片轉 WebP');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: '轉成 WebP' })));
    expect(runVideoToGif.mock.calls[0]![0]).toMatchObject({ target: 'webp', maxWidth: 480, fps: 8 });
    expect(screen.getByAltText('完成的圖片')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('格式'), { target: { value: 'gif' } });
    expect(screen.getByRole('button', { name: '轉成 GIF' })).toBeTruthy();
    expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
  });

  describe('cropping the picture', () => {
    const openClip = () => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      const { container } = render(<Video />);
      pickVideo(container, 'clip.mp4', 10_000_000);
      loadMetadata(container, 10);
      openFeature('剪影片');
      return container;
    };
    const summary = () => fold('裁切與比例').querySelector('summary')!.textContent;
    const frame = () => screen.getByRole('group', { name: /裁切範圍/ });

    it('keeps the chosen area, aims for a smaller file, and marks older results as outdated', async () => {
      const container = openClip();
      expect(summary()).toBe('裁切與比例整個畫面');
      expect(container.querySelector('video')!.controls).toBe(true);
      const estimate = () => Number(/預估約 ([\d.]+) MB/.exec(container.textContent!)![1]);
      const whole = estimate();

      fireEvent.click(screen.getByRole('radio', { name: '1:1 正方形' }));
      expect(summary()).toBe('裁切與比例1:1，留下 360 × 360');
      // 聲音不會跟著變小，所以比面積的比例多一點。
      expect(estimate() / whole).toBeGreaterThan(360 / 640);
      expect(estimate() / whole).toBeLessThan(0.6);
      // 內建的按鈕會被方框擋住，換成下面自己的。
      expect(container.querySelector('video')!.controls).toBe(false);
      expect(screen.getByRole('button', { name: '播放' })).toBeTruthy();
      fireEvent.keyDown(frame(), { key: 'ArrowLeft', shiftKey: true });

      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '輸出 MP4' })));
      expect(transcodeVideo.mock.calls[0][0]).toMatchObject({ crop: { x: 76, y: 0, width: 360, height: 360 }, rotation: 0 });
      fireEvent.keyDown(frame(), { key: 'ArrowLeft' });
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
    });

    it('keeps the whole picture and fills the sides instead', async () => {
      vi.stubGlobal('OffscreenCanvas', class { getContext = () => new Proxy({}, { get: () => () => undefined, set: () => true }); });
      const container = openClip();
      expect(screen.queryByLabelText('放不下的部分')).toBeNull();
      fireEvent.click(screen.getByRole('radio', { name: '9:16 直式' }));
      fireEvent.change(screen.getByLabelText('放不下的部分'), { target: { value: 'blur' } });
      expect(summary()).toBe('裁切與比例9:16，四周補模糊的畫面');
      // 沒有可以拖曳的範圍，影片縮在補滿後的畫面中間。
      expect(screen.queryByRole('group', { name: /裁切範圍/ })).toBeNull();
      expect(container.querySelector<HTMLElement>('.video-frame__picture')!.style.width).toBe('100%');
      expect(parseFloat(container.querySelector<HTMLElement>('.video-frame__picture')!.style.height)).toBeCloseTo((360 / 1138) * 100, 1);
      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '輸出 MP4' })));
      expect(transcodeVideo.mock.calls[0][0]).toMatchObject({ crop: { x: 0, y: -389, width: 640, height: 1138 }, backdrop: { kind: 'blur' } });
      fireEvent.change(screen.getByLabelText('放不下的部分'), { target: { value: 'color' } });
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
      expect(screen.getByLabelText('四周的顏色')).toBeTruthy();
      // 自由調整沒有固定的比例，只能裁切。
      fireEvent.click(screen.getByRole('radio', { name: '自由調整' }));
      expect(screen.queryByLabelText('放不下的部分')).toBeNull();
      expect(frame()).toBeTruthy();
    });

    it('turns the area together with the video, and is not used for sound', () => {
      openClip();
      fireEvent.click(screen.getByRole('radio', { name: '9:16 直式' }));
      expect(summary()).toBe('裁切與比例9:16，留下 202 × 360');
      fireEvent.click(screen.getByRole('button', { name: /右轉/ }));
      expect(summary()).toBe('裁切與比例整個畫面');
      openFeature('取出影片的聲音');
      expect(screen.queryByRole('group', { name: /裁切範圍/ })).toBeNull();
      expect(screen.queryByText('裁切與比例')).toBeNull();
      openFeature('擷取影片畫面');
      fireEvent.click(screen.getByRole('radio', { name: '不裁切' }));
      expect(screen.queryByRole('group', { name: /裁切範圍/ })).toBeNull();
    });
  });

  describe('covering part of the picture', () => {
    const openClip = () => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
      const { container } = render(<Video />);
      pickVideo(container, 'clip.mp4', 10_000_000);
      loadMetadata(container, 10);
      openFeature('剪影片');
      const redact = fold('打碼');
      redact.open = true;
      fireEvent(redact, new Event('toggle'));
      return container.querySelector('video')!;
    };
    const summary = () => fold('打碼').querySelector('summary')!.textContent;
    const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
    const boxes = () => screen.queryAllByRole('group', { name: /^第 \d+ 處/ }).map((box) => box.getAttribute('aria-label')!.slice(0, 5));
    const places = () => screen.getAllByRole('button', { name: /^第 \d+ 處/ }).map((button) => button.textContent);
    const seek = (video: HTMLVideoElement, at: number) => {
      video.currentTime = at;
      fireEvent(video, new Event('seeked'));
    };
    const send = async () => {
      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '輸出 MP4' })));
      return transcodeVideo.mock.lastCall![0].redactions;
    };

    it('sends the colours with the video, and only when something was adjusted', async () => {
      openClip();
      await send();
      expect(transcodeVideo.mock.lastCall![0].color).toBeNull();
      fireEvent.click(screen.getByRole('radio', { name: '黑白' }));
      expect(fold('調色').querySelector('summary')!.textContent).toBe('調色對比 +10 · 黑白');
      fireEvent.change(screen.getByLabelText(/^亮度/), { target: { value: '20' } });
      await send();
      expect(transcodeVideo.mock.lastCall![0].color).toEqual({ brightness: 20, contrast: 10, saturation: -100, warmth: 0 });
      // 換一部影片就從原色開始。
      pickVideo(document.body, 'other.mp4', 10_000_000);
      loadMetadata(document.body, 10);
      expect(fold('調色').querySelector('summary')!.textContent).toBe('調色原色');
    });

    it('keeps covering the same thing after the video is turned', async () => {
      openClip();
      expect(summary()).toBe('打碼沒有遮');
      click('加入方框');
      expect(summary()).toBe('打碼遮住 1 處');
      const box = screen.getByRole('group', { name: /^第 1 處/ });
      expect(document.activeElement).toBe(box);
      fireEvent.keyDown(box, { key: 'ArrowLeft', shiftKey: true });
      expect(await send()).toEqual([
        { id: 1, box: { x: 202, y: 126, width: 108, height: 108 }, fill: { kind: 'color', color: '#000000' }, startSec: 0, endSec: Infinity },
      ]);
      fireEvent.click(screen.getByRole('button', { name: /右轉/ }));
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
      expect((await send())[0].box).toEqual({ x: 202, y: 126, width: 108, height: 108 });
      // 轉成直的之後往右移，等於在原本的畫面往上移。
      fireEvent.keyDown(screen.getByRole('group', { name: /^第 1 處/ }), { key: 'ArrowRight', shiftKey: true });
      expect((await send())[0].box).toEqual({ x: 202, y: 62, width: 108, height: 108 });
    });

    it('changes the place from the current picture on, and takes it back in one step', async () => {
      const video = openClip();
      click('加入方框');
      click('從目前畫面起換位置');
      expect(screen.getByText(/請先停在東西移動之後的畫面/)).toBeTruthy();
      seek(video, 4);
      click('從目前畫面起換位置');
      expect(places()).toEqual(['第 1 處（0:00.0 – 0:04.0）', '第 2 處（0:04.0 – 最後）']);
      // 停在換位置的那一刻只看得到新的方框。
      expect(boxes()).toEqual(['第 2 處']);
      fireEvent.keyDown(screen.getByRole('group', { name: /^第 2 處/ }), { key: 'ArrowDown' });
      const sent = await send();
      expect(sent.map(({ startSec, endSec }: { startSec: number; endSec: number }) => [startSec, endSec])).toEqual([[0, 4], [4, Infinity]]);
      expect(sent[1].box.y - sent[0].box.y).toBe(6);

      click(/^第 1 處/);
      expect(video.currentTime).toBe(0);
      click('復原');
      click('復原');
      expect(places()).toEqual(['第 1 處（整部影片）']);
    });

    it('follows what is inside the box, and says where it lost it', async () => {
      const video = openClip();
      click('加入方框');
      seek(video, 1);
      let finish!: (result: object) => void;
      followFrames.mockImplementationOnce((_frames, _box, _size, { onFrame }) => {
        onFrame(4);
        return new Promise((resolve) => { finish = resolve; });
      });
      click('自動跟著移動');
      expect(screen.getByText('正在一格一格往後找… 33%')).toBeTruthy();
      // 還沒找完就輸出，會漏掉後面的位置。
      expect(screen.getByRole<HTMLButtonElement>('button', { name: /^輸出/ }).disabled).toBe(true);
      const box = { x: 100, y: 50, width: 60, height: 60 };
      const points = [{ atSec: 1, box }, { atSec: 2, box: { ...box, x: 200 } }, { atSec: 6, box: { ...box, x: 300 } }];
      await act(async () => finish({ points, unsure: [{ startSec: 3, endSec: 4 }], lostSec: 6 }));
      expect(places()).toEqual(['第 1 處（整部影片，會跟著移動）']);
      expect(video.currentTime).toBe(6);
      expect(screen.getByText(/^跟到 0:06.0。/)).toBeTruthy();
      click('0:03.0 – 0:04.0');
      expect(video.currentTime).toBe(3);

      // 在中途移動方框：前面不變，後面一起移。
      seek(video, 2);
      fireEvent.keyDown(screen.getByRole('group', { name: /^第 1 處/ }), { key: 'ArrowDown' });
      const [{ path }] = await send();
      const down = path.points[1].box.y - box.y;
      expect(down).toBeGreaterThan(0);
      expect(path.points.map(({ box: { x, y } }: { box: { x: number; y: number } }) => [x, y])).toEqual([[100, 50], [200, 50 + down], [300, 50 + down]]);

      click('遮到這裡就好');
      expect((await send())[0]).toMatchObject({ startSec: 0, endSec: 6.3 });
      click('復原');
      click('復原');
      click('復原');
      expect(places()).toEqual(['第 1 處（整部影片）']);
    });

    it('explains why it cannot follow, and forgets the work when the video changes', async () => {
      const video = openClip();
      click('加入方框');
      followFrames.mockRejectedValueOnce(new Error('這個瀏覽器不能一格一格讀這部影片'));
      click('自動跟著移動');
      await screen.findByText('這個瀏覽器不能一格一格讀這部影片');
      let signal!: AbortSignal;
      followFrames.mockImplementationOnce((_frames, _box, _size, options) => {
        signal = options.signal;
        return new Promise(() => undefined);
      });
      click('自動跟著移動');
      seek(video, 0);
      pickVideo(document.body, 'next.mp4');
      expect(signal.aborted).toBe(true);
      loadMetadata(document.body, 5);
      expect(summary()).toBe('打碼沒有遮');
      click('加入方框');
      expect(screen.getByRole<HTMLButtonElement>('button', { name: '自動跟著移動' }).disabled).toBe(false);
    });

    it('covers to the very end when the time reaches it, and starts again with a new video', async () => {
      const video = openClip();
      click('加入方框');
      seek(video, 2.5);
      fireEvent.change(screen.getByLabelText('遮住時間'), { target: { value: 'part' } });
      expect(places()).toEqual(['第 1 處（0:02.5 – 最後）']);
      fireEvent.change(screen.getByLabelText('遮到第幾秒'), { target: { value: '6' } });
      fireEvent.blur(screen.getByLabelText('遮到第幾秒'));
      expect((await send())[0]).toMatchObject({ startSec: 2.5, endSec: 6 });
      fireEvent.change(screen.getByLabelText('遮住時間'), { target: { value: 'whole' } });
      expect((await send())[0]).toMatchObject({ startSec: 0, endSec: Infinity });
      // 停在開頭時選「只在一段時間」，範圍剛好是整部影片，仍然要能改時間。
      seek(video, 0);
      fireEvent.change(screen.getByLabelText('遮住時間'), { target: { value: 'part' } });
      expect(screen.getByLabelText<HTMLSelectElement>('遮住時間').value).toBe('part');
      fireEvent.change(screen.getByLabelText('遮到第幾秒'), { target: { value: '3' } });
      fireEvent.blur(screen.getByLabelText('遮到第幾秒'));
      expect(places()).toEqual(['第 1 處（0:00.0 – 0:03.0）']);
      pickVideo(document.body, 'next.mp4');
      expect(screen.queryByRole('group', { name: /^第 1 處/ })).toBeNull();
      loadMetadata(document.body, 5);
      expect(summary()).toBe('打碼沒有遮');
    });
  });

  describe('adding text', () => {
    const openClip = () => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      const { container } = render(<Video />);
      pickVideo(container, 'clip.mp4', 10_000_000);
      loadMetadata(container, 10);
      openFeature('剪影片');
      return container;
    };
    const summary = () => fold('文字或商標').querySelector('summary')!.textContent;
    const start = () => screen.getByRole<HTMLButtonElement>('button', { name: '輸出 MP4' });
    const field = (name: string | RegExp) => within(fold('文字或商標')).getByLabelText<HTMLInputElement>(name);
    const type = (name: string, value: string) => {
      fireEvent.change(field(name), { target: { value } });
      fireEvent.blur(field(name));
    };

    it('asks for the text before starting, then passes it on with its time', async () => {
      const container = openClip();
      expect(summary()).toBe('文字或商標沒有加');
      fireEvent.click(screen.getByRole('radio', { name: '文字' }));
      expect(start().disabled).toBe(true);
      expect(screen.getByText('請輸入要加的文字，或選「不加」')).toBeTruthy();

      type('文字', ' 片頭 ');
      expect(summary()).toBe('文字或商標「片頭」，整部影片');
      expect(start().disabled).toBe(false);
      fireEvent.change(field(/出現時間/), { target: { value: 'part' } });
      expect(summary()).toBe('文字或商標「片頭」，0:00.0 – 0:05.0');
      type('消失秒數', '3');
      type('出現秒數', '1');
      expect(container.querySelector('video')!.currentTime).toBe(1);

      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.calls[0][0].marks).toMatchObject([{ startSec: 1, endSec: 3, options: { mark: { kind: 'text', text: ' 片頭 ' } } }]);
      expect(screen.getByText('完成')).toBeTruthy();
      fireEvent.change(field(/^不透明度/), { target: { value: '50' } });
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
    });

    it('holds several texts, each with its own place and time', async () => {
      const container = openClip();
      const inside = () => within(fold('文字或商標'));
      const press = (name: string) => fireEvent.click(inside().getByRole('button', { name }));
      const rows = () => inside().queryByRole('group', { name: '放上去的文字與圖片' })?.textContent;
      const position = () => field('位置').value;
      fireEvent.click(inside().getByRole('radio', { name: '文字' }));
      // 還沒寫好第一個之前，不能再放。
      expect(inside().getByRole<HTMLButtonElement>('button', { name: '再放一個' }).disabled).toBe(true);
      type('文字', '第一章');
      expect(rows()).toBeUndefined();
      fireEvent.change(field(/^文字大小/), { target: { value: '12' } });
      fireEvent.change(field(/出現時間/), { target: { value: 'part' } });

      // 前一個只出現一段時間，新的接在後面，樣子和位置一樣。
      press('再放一個');
      expect(screen.getByText('第 2 個還沒輸入文字，請補上或刪除')).toBeTruthy();
      expect(start().disabled).toBe(true);
      type('文字', '第二章的標題比較長一點');
      expect(rows()).toBe('「第一章」（0:00.0 – 0:05.0）「第二章的標題比…」（0:05.0 – 0:10.0）');
      expect([position(), field(/^文字大小/).value]).toEqual(['bottom-right', '12']);
      expect(container.querySelector('video')!.currentTime).toBe(5);

      // 整部都在的不要疊在一起。
      fireEvent.change(field(/出現時間/), { target: { value: 'whole' } });
      press('再放一個');
      type('文字', '來源');
      expect(position()).toBe('top');
      expect(summary()).toBe('文字或商標放了 3 個');
      expect(inside().queryByRole('radio', { name: '不加' })).toBeNull();

      press('刪除這個');
      expect(summary()).toBe('文字或商標放了 2 個');
      press('復原');
      expect(summary()).toBe('文字或商標放了 3 個');
      fireEvent.click(inside().getByRole('button', { name: /^「第一章」/ }));
      fireEvent.change(field('位置'), { target: { value: 'left' } });
      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.calls[0][0].marks.map(({ options, startSec, endSec }: VideoMark) => [options.mark.kind === 'text' && options.mark.text, options.position, startSec, endSec])).toEqual([
        ['第一章', 'left', 0, 5], ['第二章的標題比較長一點', 'bottom-right', 0, Infinity], ['來源', 'top', 0, Infinity],
      ]);

      pickVideo(container, 'other.mp4');
      loadMetadata(container, 8);
      expect(rows()).toBe('「第一章」（整部影片）「第二章的標題比…」（整部影片）「來源」（整部影片）');
    });

    it('moves the text on the preview', async () => {
      openClip();
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => new Proxy({}, {
        get: (_, name) => (name === 'measureText' ? () => ({ width: 100 }) : () => undefined), set: () => true,
      }) as never);
      const details = fold('文字或商標');
      details.open = true;
      fireEvent(details, new Event('toggle'));
      fireEvent.click(within(details).getByRole('radio', { name: '文字' }));
      type('文字', '片頭');
      const box = () => screen.getByRole('group', { name: '「片頭」，可用方向鍵移動，按 Delete 刪除' });
      const [left, top] = [parseFloat(box().style.left), parseFloat(box().style.top)];
      fireEvent.keyDown(box(), { key: 'ArrowLeft', shiftKey: true });
      fireEvent.keyDown(box(), { key: 'ArrowUp' });
      expect(parseFloat(box().style.left)).toBeCloseTo(left - 10, 1);
      expect(parseFloat(box().style.top)).toBeLessThan(top);
      expect(field('位置').value).toBe('dragged');
      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.calls[0][0].marks[0].options.offset.x).toBeCloseTo(-0.1, 2);
      fireEvent.change(field('位置'), { target: { value: 'top' } });
      expect(parseFloat(box().style.top)).toBeLessThan(20);
      expect(within(details).queryByRole('option', { name: '拖曳的位置' })).toBeNull();
      fireEvent.keyDown(box(), { key: 'Delete' });
      expect(summary()).toBe('文字或商標沒有加');
    });

    it('warns when the text would never be seen, and forgets the time with a new video', () => {
      const container = openClip();
      fireEvent.click(screen.getByRole('radio', { name: '文字' }));
      type('文字', '片頭');
      fireEvent.change(field(/出現時間/), { target: { value: 'part' } });
      expect(screen.queryByText(/輸出的影片不會出現/)).toBeNull();
      fireEvent.change(screen.getByLabelText('開始秒數'), { target: { value: '6' } });
      expect(screen.getByText(/輸出的影片不會出現/)).toBeTruthy();

      pickVideo(container, 'other.mp4');
      loadMetadata(container, 8);
      expect(summary()).toBe('文字或商標「片頭」，整部影片');
    });

    it('passes the subtitles on and marks older results as outdated when they change', async () => {
      openClip();
      const subtitleSummary = () => fold('字幕').querySelector('summary')!.textContent;
      expect(subtitleSummary()).toBe('字幕沒有加');
      fireEvent.click(screen.getByRole('button', { name: '在目前畫面加一句' }));
      expect(start().disabled).toBe(false);
      fireEvent.change(screen.getByLabelText('第 1／1 句的文字'), { target: { value: '你好' } });
      expect(subtitleSummary()).toBe('字幕1 句');
      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.calls[0][0].subtitles).toMatchObject({ cues: [{ startSec: 0, endSec: 3, text: '你好' }], style: { look: 'white' } });
      fireEvent.change(screen.getByLabelText('樣式'), { target: { value: 'box' } });
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
    });

    it('adds nothing when it is switched off or only sound is needed', async () => {
      openClip();
      fireEvent.click(screen.getByRole('radio', { name: '文字' }));
      openFeature('取出影片的聲音');
      expect(screen.queryByText('請輸入要加的文字，或選「不加」')).toBeNull();
      openFeature('剪影片');
      type('文字', '片頭');
      fireEvent.click(within(fold('文字或商標')).getByRole('radio', { name: '不加' }));
      expect(summary()).toBe('文字或商標沒有加');
      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.calls[0][0].marks).toEqual([]);
    });
  });

  describe('adding a timer', () => {
    const start = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(重新)?輸出 MP4/ });
    const inside = () => within(fold('倒數與進度條'));
    const choose = (label: string | RegExp, value: string) => fireEvent.change(inside().getByLabelText(label), { target: { value } });
    const done = { url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 };

    it('counts in the time of the finished video, whichever way it plays', async () => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      vi.stubGlobal('AudioEncoder', class {});
      vi.stubGlobal('VideoDecoder', class {});
      vi.stubGlobal('VideoEncoder', { isConfigSupported: async () => ({ supported: true }) });
      openClip('影片加倒數計時');
      await act(async () => undefined);
      choose('倒數多久', 'part');
      expect(summary('倒數與進度條')).toBe('倒數 5 秒');
      fireEvent.change(inside().getByLabelText('結束秒數'), { target: { value: '4' } });
      fireEvent.click(inside().getByRole('radio', { name: '上方' }));
      expect(summary('倒數與進度條')).toBe('倒數 4 秒，進度條在上方');
      expect(inside().queryByText(/變速之後/)).toBeNull();
      transcodeVideo.mockResolvedValue(done);
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.lastCall![0].gauge).toEqual({
        clock: { kind: 'down', style: 'clock', color: '#ffffff', scale: 9, position: 'top-right', backing: true, span: { startSec: 0, endSec: 4 } },
        bar: { edge: 'top', color: '#1a73e8', thickness: 1.5 },
      });
      choose('位置', 'center');
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();

      fireEvent.change(screen.getByLabelText('播放速度'), { target: { value: '2' } });
      fireEvent.change(screen.getByLabelText('播放順序'), { target: { value: 'backward' } });
      expect(inside().getByText(/變速之後.*倒著播/)).toBeTruthy();
      arrangeVideo.mockResolvedValue(done);
      await act(async () => fireEvent.click(start()));
      expect(arrangeVideo.mock.lastCall![0].gauge.clock).toMatchObject({ position: 'center', span: { startSec: 3, endSec: 5 } });
    });

    it('also works for GIF, and not for a single picture', async () => {
      openClip('影片加進度條');
      openFeature('影片轉 GIF');
      // 換功能時留著已經放上去的內容。
      expect(summary('倒數與進度條')).toBe('進度條在下方');
      fireEvent.click(inside().getByRole('radio', { name: '從 0 開始計時' }));
      runVideoToGif.mockResolvedValue({ ...done, mimeType: 'image/gif' });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '轉成 GIF' })));
      expect(runVideoToGif.mock.lastCall![0].gauge).toMatchObject({ clock: { kind: 'up', span: { startSec: 0, endSec: Infinity } }, bar: { edge: 'bottom' } });
      openFeature('擷取影片畫面');
      expect(screen.queryByText('倒數與進度條', { selector: 'strong' })).toBeNull();
    });
  });

  describe('adding music', () => {
    const decodeAudioData = vi.fn();
    const openClip = () => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      vi.stubGlobal('AudioEncoder', class {});
      vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = decodeAudioData; });
      decodeAudioData.mockResolvedValue({ duration: 90 });
      const { container } = render(<Video />);
      pickVideo(container, 'clip.mp4', 10_000_000);
      loadMetadata(container, 10);
      openFeature('剪影片');
      return container;
    };
    const pickSong = async (name = 'song.mp3') => {
      fireEvent.change(screen.getByLabelText('配樂檔案'), { target: { files: [Object.assign(new File(['x'], name), { arrayBuffer: async () => new ArrayBuffer(1) })] } });
      await act(async () => undefined);
    };
    const volume = () => screen.getByRole<HTMLInputElement>('slider', { name: /^音量/ });
    const value = (title: string) => fold(title).querySelector('summary span')!.textContent;

    it('mixes the song with the original sound at the chosen volumes', async () => {
      const container = openClip();
      expect([value('音量'), value('配樂')]).toEqual(['維持原本', '沒有加']);
      await pickSong();
      expect([value('音量'), value('配樂')]).toEqual(['維持原本', 'song.mp3，音量 30%']);
      expect(screen.getByText('song.mp3 · 1:30')).toBeTruthy();
      fireEvent.change(volume(), { target: { value: '40' } });
      // 播放預覽時聽到的就是這個音量。
      expect(container.querySelector('video')!.volume).toBe(0.4);

      transcodeWithSound.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '輸出 MP4' })));
      expect(transcodeWithSound.mock.calls[0][1]).toMatchObject({ originalVolume: 0.4, music: { volume: 0.3, startSec: 0, loop: true, fadeOut: true } });
      expect(transcodeVideo).not.toHaveBeenCalled();
      fireEvent.click(screen.getByLabelText('音樂比影片短時重複播放'));
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: '移除' }));
      expect([value('音量'), value('配樂')]).toEqual(['40%', '沒有加']);
      fireEvent.change(volume(), { target: { value: '100' } });
      expect(value('音量')).toBe('維持原本');
      expect(container.querySelector('video')!.volume).toBe(1);
    });

    it('changes only the volume of the original sound', async () => {
      const container = openClip();
      const boost = { gain: { value: 0 }, context: { resume: async () => undefined }, connect: vi.fn((next: unknown) => next) };
      const createMediaElementSource = vi.fn(() => ({ connect: (next: unknown) => next }));
      vi.stubGlobal('AudioContext', class { createGain = () => boost; createMediaElementSource = createMediaElementSource; close = async () => undefined; });
      vi.stubGlobal('DynamicsCompressorNode', class { connect = vi.fn(); });
      transcodeVideo.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      transcodeWithSound.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      const setVolume = (value: string) => fireEvent.change(volume(), { target: { value } });
      const start = () => act(async () => fireEvent.click(screen.getByRole('button', { name: '輸出 MP4' })));

      setVolume('200');
      expect(value('音量')).toBe('200%');
      await start();
      expect(transcodeWithSound.mock.calls[0][1]).toEqual({ originalVolume: 2, loudness: null, denoise: null, sides: 'keep', music: null });
      // 播放器最多只能放到原本的音量，調大要靠混音器；同一個播放器只能接一次。
      expect([boost.gain.value, container.querySelector('video')!.volume]).toEqual([2, 1]);
      setVolume('50');
      expect([boost.gain.value, container.querySelector('video')!.volume]).toEqual([0.5, 1]);
      expect(createMediaElementSource).toHaveBeenCalledTimes(1);

      // 0% 就是沒有聲音，不需要重新處理。
      setVolume('0');
      expect(value('音量')).toBe('靜音');
      await start();
      expect(transcodeVideo.mock.calls[0][0].keepAudio).toBe(false);
      expect(transcodeWithSound).toHaveBeenCalledTimes(1);

      // 統一音量時不看滑桿，預覽照原本的音量播。
      fireEvent.change(screen.getByLabelText(/^調整方式/), { target: { value: '-16' } });
      expect(value('音量')).toBe('統一音量（-16 LUFS）');
      expect(screen.queryByRole('slider', { name: /^音量/ })).toBeNull();
      await start();
      expect(transcodeWithSound.mock.calls[1][1]).toEqual({ originalVolume: 1, loudness: -16, denoise: null, sides: 'keep', music: null });
      expect(boost.gain.value).toBe(1);

      // 去除雜音可以和音量一起用，也可以單獨用。
      const noise = () => within(fold('去除雜音')).getByLabelText(/^強度/);
      fireEvent.change(noise(), { target: { value: 'normal' } });
      expect(value('去除雜音')).toBe('一般');
      fireEvent.change(screen.getByLabelText(/^調整方式/), { target: { value: 'original' } });
      setVolume('100');
      await start();
      expect(transcodeWithSound.mock.calls[2][1]).toEqual({ originalVolume: 1, loudness: null, denoise: 'normal', sides: 'keep', music: null });
      fireEvent.change(noise(), { target: { value: '' } });
      fireEvent.change(within(fold('聲道')).getByLabelText(/^左右聲道/), { target: { value: 'left' } });
      expect(value('聲道')).toBe('兩邊都用左聲道');
      await start();
      expect(transcodeWithSound.mock.calls[3][1]).toEqual({ originalVolume: 1, loudness: null, denoise: null, sides: 'left', music: null });
      // 關掉聲音之後，其他和聲音有關的設定都不能調，並說明原因。
      fireEvent.click(screen.getByLabelText('保留聲音'));
      expect([value('音量'), value('聲道')]).toEqual(['靜音', '維持原本']);
      expect(screen.queryByRole('slider', { name: /^音量/ })).toBeNull();
      expect(within(fold('去除雜音')).getByText('已經取消「保留聲音」')).toBeTruthy();
    });

    it('changes the voice, adds an echo and lets the preview play the changed sound', async () => {
      const container = openClip();
      const video = container.querySelector('video')!;
      const boost = { gain: { value: 1 }, connect: (next: unknown) => next, context: { resume: async () => undefined } };
      vi.stubGlobal('AudioContext', class { createGain = () => boost; createMediaElementSource = () => ({ connect: (next: unknown) => next }); resume = async () => undefined; close = async () => undefined; });
      vi.stubGlobal('DynamicsCompressorNode', class { connect = vi.fn(); });
      transcodeWithSound.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      const stop = vi.fn();
      playChanged.mockReturnValue(stop);
      fireEvent.change(within(fold('變聲')).getByLabelText('變成'), { target: { value: 'robot' } });
      expect(value('變聲')).toBe('機器人');
      fireEvent.change(within(fold('回音與殘響')).getByLabelText('像在哪裡'), { target: { value: 'hall' } });
      expect(value('回音與殘響')).toBe('音樂廳');
      // 原本的聲音關掉，改放處理過的；播放器的音量不動。
      expect([boost.gain.value, video.volume]).toEqual([0, 1]);
      fireEvent(video, new Event('playing'));
      await vi.waitFor(() => expect(playChanged).toHaveBeenCalledTimes(1));
      expect(playChanged.mock.calls[0][3]).toMatchObject({ voice: { style: 'robot' }, space: { id: 'hall', amount: 35 } });
      fireEvent.pause(video);
      expect(stop).toHaveBeenCalledTimes(1);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '輸出 MP4' })));
      expect(transcodeWithSound.mock.calls[0][1]).toMatchObject({ originalVolume: 1, voice: { style: 'robot' }, space: { id: 'hall' } });
      // 讀不到聲音時，改放原本的。
      act(() => playChanged.mock.calls[0][5]());
      expect(boost.gain.value).toBe(1);
    });

    it('uses only the song when the original sound is off or missing', async () => {
      openClip();
      inspectVideo.mockResolvedValue({ codec: 'avc', decodable: true, hasAudio: false, width: 640, height: 360, durationSec: 10 });
      await pickSong();
      expect([volume().disabled, volume().value]).toEqual([true, '0']);
      expect(within(fold('音量')).getByText('這部影片本來就沒有聲音')).toBeTruthy();
      // 沒有聲音可以保留，選配樂時就不問。
      expect(screen.queryByLabelText('保留影片原本的聲音')).toBeNull();
    });

    it('says so when there is no sound to make louder', async () => {
      openClip();
      inspectVideo.mockResolvedValue({ codec: 'avc', decodable: true, hasAudio: false, width: 640, height: 360, durationSec: 10 });
      vi.stubGlobal('AudioContext', undefined);
      fireEvent.change(volume(), { target: { value: '50' } });
      for (let round = 0; round < 3; round++) await act(async () => undefined);
      expect(volume().disabled).toBe(true);
      expect(value('音量')).toBe('這部影片沒有聲音');
      expect(inspectVideo).toHaveBeenCalledTimes(1);
    });

    it('replaces the original sound with the song in one place', async () => {
      openClip();
      await pickSong();
      fireEvent.click(within(fold('配樂')).getByLabelText('保留影片原本的聲音'));
      expect([value('音量'), value('配樂')]).toEqual(['靜音', 'song.mp3，音量 30%']);
      transcodeWithSound.mockResolvedValue({ url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1 });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '輸出 MP4' })));
      expect(transcodeWithSound.mock.calls[0][1]).toMatchObject({ originalVolume: 0, music: { volume: 0.3 } });
    });

    it('explains songs it cannot read and browsers that cannot mix', async () => {
      openClip();
      decodeAudioData.mockRejectedValue(new Error('EncodingError'));
      await pickSong('broken.mp3');
      expect(screen.getByRole('alert').textContent).toMatch(/^broken\.mp3：無法讀取/);
      cleanup();
      openClip();
      vi.stubGlobal('AudioEncoder', undefined);
      openFeature('壓縮影片');
      expect(within(fold('音量')).getByText(/這個瀏覽器無法調整影片的聲音/)).toBeTruthy();
      expect(screen.getByLabelText('保留聲音')).toBeTruthy();
      expect(screen.queryByRole('button', { name: '選取音樂' })).toBeNull();
    });
  });

  describe('cutting out the middle', () => {
    const done = { url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1, blob: new Blob(['x']) };
    const openClip = async (supported = true) => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      vi.stubGlobal('AudioEncoder', class {});
      vi.stubGlobal('VideoDecoder', class {});
      vi.stubGlobal('VideoEncoder', { isConfigSupported: async () => ({ supported }) });
      const { container } = render(<Video />);
      await act(async () => undefined);
      pickVideo(container, 'clip.mp4', 10_000_000);
      loadMetadata(container, 10);
      openFeature('剪影片');
    };
    const select = (from: string, to: string) => {
      fireEvent.change(screen.getByLabelText('開始秒數'), { target: { value: from } });
      fireEvent.change(screen.getByLabelText('結束秒數'), { target: { value: to } });
    };
    const cutButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /剪掉這段/ });
    const cut = (from: string, to: string) => {
      select(from, to);
      fireEvent.click(cutButton());
    };
    const summary = () => fold('時間裁切').querySelector('summary')!.textContent;
    const start = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(重新)?輸出 MP4/ });

    it('keeps everything else, and goes back to selecting the whole video', async () => {
      await openClip();
      expect(cutButton().disabled).toBe(true);
      cut('3', '5');
      cut('7', '8');
      expect(summary()).toBe('時間裁切剪掉 2 段，共 7.0 秒');
      expect(screen.getByLabelText<HTMLInputElement>('結束秒數').value).toBe('10');
      transcodeVideo.mockResolvedValue(done);
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.calls[0][0]).toMatchObject({
        trimStartSec: 0, trimEndSec: 10, kept: [{ startSec: 0, endSec: 3 }, { startSec: 5, endSec: 7 }, { startSec: 8, endSec: 10 }],
      });
      fireEvent.click(screen.getByRole('button', { name: '還原 0:07.0 – 0:08.0' }));
      expect(summary()).toBe('時間裁切剪掉 1 段，共 8.0 秒');
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
    });

    it('is an ordinary trim when only one part is left', async () => {
      await openClip();
      cut('0', '4');
      transcodeVideo.mockResolvedValue(done);
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.calls[0][0]).toMatchObject({ trimStartSec: 4, trimEndSec: 10 });
      expect(transcodeVideo.mock.calls[0][0]).not.toHaveProperty('kept');
    });

    it('explains why nothing would be left, and clears the cuts for the next video', async () => {
      await openClip();
      cut('3', '8');
      select('4', '6');
      expect(cutButton().disabled).toBe(true);
      expect(screen.getByText('選取的這段已經剪掉了。')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toMatch(/^選取的範圍全部剪掉了/);
      expect(start().disabled).toBe(true);
      pickVideo(document.body, 'next.mp4');
      loadMetadata(document.body, 6);
      expect(summary()).toBe('時間裁切整部 6.0 秒');
    });

    it('needs a browser that can encode the format directly', async () => {
      await openClip(false);
      expect(start().disabled).toBe(false);
      cut('3', '5');
      expect(screen.getByRole('alert').textContent).toMatch(/^這個瀏覽器用這個格式不能剪掉中間/);
      expect(start().disabled).toBe(true);
    });
  });

  describe('playing backwards and repeating', () => {
    const done = { url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 1, mimeType: 'video/mp4', durationMs: 1, blob: new Blob(['x']) };
    const openClip = async (duration = 10, supported = true) => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      vi.stubGlobal('AudioEncoder', class {});
      vi.stubGlobal('VideoDecoder', class {});
      vi.stubGlobal('VideoEncoder', { isConfigSupported: async () => ({ supported }) });
      const { container } = render(<Video />);
      await act(async () => undefined);
      pickVideo(container, 'clip.mp4', 10_000_000);
      loadMetadata(container, duration);
      openFeature('剪影片');
    };
    const summary = () => fold('倒轉與重複').querySelector('summary')!.textContent;
    const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const start = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(重新)?輸出 MP4/ });

    it('fades the picture and the sound, and only shows it while playing', async () => {
      await openClip();
      const cover = () => document.querySelector<HTMLElement>('.video-mark[style*="box-shadow"]');
      expect(fold('淡入淡出').querySelector('summary')!.textContent).toBe('淡入淡出無');
      expect(cover()).toBeNull();
      choose('開頭淡入', '1');
      choose('結尾淡出', '2');
      expect(fold('淡入淡出').querySelector('summary')!.textContent).toBe('淡入淡出淡入 1 秒，淡出 2 秒');
      expect(screen.getByText('按「播放」可以看到效果，聲音會一起淡入淡出。')).toBeTruthy();
      expect(cover()!.style.opacity).toBe('0');
      transcodeVideo.mockResolvedValue(done);
      await act(async () => fireEvent.click(start()));
      const fade = { inSec: 1, outSec: 2, color: '#000000' };
      expect(transcodeVideo.mock.lastCall![0]).toMatchObject({ fade, soundFade: fade });
      choose('播放順序', 'backward');
      expect(cover()).toBeNull();
      expect(screen.getByText(/^完成後才看得到效果/)).toBeTruthy();
    });

    it('passes the order on and marks older results as outdated when it changes', async () => {
      await openClip();
      expect(summary()).toBe('倒轉與重複照原本的順序播一次');
      choose('播放順序', 'both');
      choose('重複播放', '3');
      expect(summary()).toBe('倒轉與重複播完再倒回來，播 3 次，共約 60.0 秒');
      expect(screen.getByText(/聲音也會倒著播/)).toBeTruthy();
      arrangeVideo.mockResolvedValue(done);
      await act(async () => fireEvent.click(start()));
      expect(arrangeVideo.mock.calls[0][1]).toEqual({ order: 'both', times: 3 });
      expect(transcodeVideo).not.toHaveBeenCalled();
      choose('播放順序', 'forward');
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
    });

    it('leaves the usual way alone when nothing is rearranged', async () => {
      await openClip();
      transcodeVideo.mockResolvedValue(done);
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo).toHaveBeenCalledOnce();
      expect(arrangeVideo).not.toHaveBeenCalled();
    });

    it('explains what to change when it cannot be done', async () => {
      await openClip(400);
      choose('播放順序', 'backward');
      expect(screen.getByRole('alert').textContent).toMatch(/片段最長 5 分鐘/);
      expect(start().disabled).toBe(true);
      choose('播放速度', '2');
      expect(start().disabled).toBe(false);
      cleanup();
      await openClip(10, false);
      choose('重複播放', '2');
      expect(screen.getByRole('alert').textContent).toMatch(/請改選其他輸出格式/);
      cleanup();
      await openClip();
      vi.stubGlobal('AudioEncoder', undefined);
      choose('重複播放', '2');
      expect(screen.getByRole('alert').textContent).toMatch(/不能把聲音倒著播或重複播放/);
      fireEvent.click(screen.getByLabelText('保留聲音'));
      expect(start().disabled).toBe(false);
    });
  });

  it('drops the original sound of a timelapse and says how long it will be', async () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('VideoEncoder', { isConfigSupported: async (config: object) => ({ supported: true, config }) });
    vi.stubGlobal('VideoDecoder', class {});
    const { container } = render(<ToolPane active entry={{ mode: 'edit' }}><VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} /></ToolPane>);
    pickVideo(container, 'clip.mp4');
    loadMetadata(container, 1200);
    await act(async () => undefined);
    transcodeVideo.mockResolvedValue(null);
    fireEvent.change(screen.getByLabelText('播放速度'), { target: { value: '15' } });
    expect(screen.getByText('完成後約 1:20。不保留原本的聲音。')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('保留聲音').disabled).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^輸出 MP4/ })));
    expect(transcodeVideo.mock.calls[0][0]).toMatchObject({ speed: 15, keepAudio: false });
  });

  it('slows down or speeds up only the parts that were picked', async () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('VideoEncoder', { isConfigSupported: async (config: object) => ({ supported: true, config }) });
    vi.stubGlobal('VideoDecoder', class {});
    vi.stubGlobal('AudioEncoder', class {});
    const container = openClip('影片變速');
    loadMetadata(container, 20);
    await act(async () => undefined);
    transcodeVideo.mockResolvedValue(null);
    const video = container.querySelector('video')!;
    video.currentTime = 5;
    fireEvent.click(screen.getByRole('button', { name: '只有一段變慢或加快' }));
    expect(screen.getByLabelText('其他部分的速度')).toBeTruthy();
    expect(summary('播放速度')).toBe('有一段 0.5x，其他原速');
    expect(screen.getByText('完成後約 22.0 秒。按播放可以直接看效果。')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^輸出 MP4/ })));
    const kept = [{ startSec: 0, endSec: 5, speed: 1 }, { startSec: 5, endSec: 7, speed: 0.5 }, { startSec: 7, endSec: 20, speed: 1 }];
    expect(transcodeVideo.mock.calls[0][0]).toMatchObject({ speed: 1, trimStartSec: 0, trimEndSec: 20, kept });

    // 畫面還在第一段裡時，新的一段接在它後面。
    video.currentTime = 6;
    fireEvent.click(screen.getByRole('button', { name: '再加一段' }));
    const second = within(screen.getByRole('group', { name: '第 2 段' }));
    expect(second.getByLabelText<HTMLInputElement>('開始秒數').value).toBe('7');
    fireEvent.change(second.getByLabelText('這段的速度'), { target: { value: '4' } });
    fireEvent.change(second.getByLabelText('開始秒數'), { target: { value: '6' } });
    fireEvent.blur(second.getByLabelText('開始秒數'));
    expect(screen.getByText('完成後約 18.8 秒。超過 2x 的部分沒有聲音。第 1 段和第 2 段重疊，重疊的部分用第 2 段的速度。按播放可以直接看效果。')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '刪除第 2 段' }));
    fireEvent.click(screen.getByRole('button', { name: '刪除第 1 段' }));
    expect(summary('播放速度')).toBe('原速');
    transcodeVideo.mockClear();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^輸出 MP4/ })));
    expect(transcodeVideo.mock.calls[0][0].kept).toBeUndefined();
  });

  it('puts the setting that was asked for first and keeps the others closed', () => {
    const { container } = render(<Video start="影片加文字或商標" />);
    // 還沒有影片時只要選檔，不先列一堆設定。
    expect(container.querySelector('details')).toBeNull();
    pickVideo(container, 'clip.mp4');
    loadMetadata(container, 10);
    const titles = () => [...container.querySelectorAll('details')].map((each) => `${each.open ? '＊' : ''}${each.querySelector('strong')!.textContent}`);
    expect(titles()).toEqual(['＊文字或商標', '其他調整', '時間裁切', '自動剪掉停頓', '播放速度', '裁切與比例', '旋轉與翻轉', '調色', '打碼', '字幕', '倒數與進度條', '倒轉與重複', '淡入淡出', '音量', '去除雜音', '聲道', '變聲', '回音與殘響', '配樂', '輸出格式與畫質']);
    openFeature('影片轉 GIF');
    expect(titles().filter((title) => title.startsWith('＊'))).toEqual(['＊時間裁切']);
    // GIF 沒有聲音。
    expect(screen.queryByText('配樂', { selector: 'strong' })).toBeNull();
  });

  describe('choosing the option for the user', () => {
    it.each([
      ['縮時影片', '播放速度', '8x'],
      ['影片倒轉', '倒轉與重複', '倒著播，共約 10.0 秒'],
      ['影片重複播放', '倒轉與重複', '播 2 次，共約 20.0 秒'],
      ['影片淡入淡出', '淡入淡出', '淡入 1 秒，淡出 1 秒'],
      ['影片靜音', '音量', '靜音'],
      ['影片加倒數計時', '倒數與進度條', '倒數'],
      ['影片加進度條', '倒數與進度條', '進度條在下方'],
      ['影片去除雜音', '去除雜音', '一般'],
      ['影片補成直式或方形', '裁切與比例', '9:16，四周補模糊的畫面'],
    ])('%s', (feature, title, expected) => {
      openClip(feature);
      expect(fold(title).open).toBe(true);
      expect(summary(title)).toBe(expected);
    });

    it('keeps it while working on the same video, and starts over for the next one', () => {
      const container = openClip('影片靜音');
      openFeature('影片淡入淡出');
      expect([summary('音量'), summary('淡入淡出')]).toEqual(['靜音', '淡入 1 秒，淡出 1 秒']);
      expect(container.querySelector('details strong')!.textContent).toBe('淡入淡出');
      expect(summary('其他調整')).toBe('已改：音量');
      cleanup();

      render(<Video start="影片靜音" />);
      openFeature('影片調色');
      pickVideo(document.body, 'next.mp4');
      loadMetadata(document.body, 10);
      expect(summary('音量')).toBe('維持原本');
    });

    it('starts over when another video is brought in from the home page', () => {
      const at = (title: string, files?: File[]) => ({ ...entryFor(FEATURES.find((each) => each.title === title)!), files });
      const pane = (entry: ReturnType<typeof at>) => <ToolPane active entry={entry}><VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} /></ToolPane>;
      const { container, rerender } = render(pane(at('影片靜音')));
      pickVideo(container, 'clip.mp4');
      loadMetadata(container, 10);
      rerender(pane(at('影片淡入淡出')));
      expect([summary('音量'), summary('淡入淡出')]).toEqual(['靜音', '淡入 1 秒，淡出 1 秒']);
      rerender(pane(at('影片調色', [new File(['next'], 'next.mp4', { type: 'video/mp4' })])));
      loadMetadata(container, 10);
      expect(screen.getAllByText('next.mp4').length).toBeGreaterThan(0);
      expect([summary('音量'), summary('淡入淡出')]).toEqual(['維持原本', '無']);
    });
  });

  describe('limiting the file size', () => {
    const openClip = async (size: number, hasAudio = true) => {
      vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
      inspectVideo.mockResolvedValue({ codec: 'avc', decodable: true, hasAudio, width: 640, height: 360, durationSec: 60 });
      const { container } = render(<Video />);
      pickVideo(container, 'clip.mp4', size);
      loadMetadata(container, 60);
      fireEvent.click(screen.getByRole('radio', { name: '指定大小' }));
      await act(async () => undefined);
    };
    const setLimit = (value: string) => {
      const field = screen.getByLabelText('檔案大小上限（MB）');
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    };
    const start = () => screen.getByRole<HTMLButtonElement>('button', { name: /^壓縮到/ });

    it('aims below the limit and shows what came out', async () => {
      await openClip(60_000_000);
      expect(start().textContent).toBe('壓縮到 25 MB 以內（MP4）');
      fireEvent.click(screen.getByRole('button', { name: '10 MB' }));
      expect(screen.getByText(/預計輸出 640 × 360/)).toBeTruthy();
      transcodeVideo.mockImplementation(async (job: { registerAbort: (stop: () => void) => void }) => {
        job.registerAbort(() => undefined);
        return { url: 'blob:out', fileName: 'clip-craft.mp4', byteLength: 9_500_000, mimeType: 'video/mp4', durationMs: 1 };
      });
      await act(async () => fireEvent.click(start()));
      expect(transcodeVideo.mock.calls[0][0]).toMatchObject({ audioBitsPerSecond: 128_000, keepAudio: true, fps: 30 });
      expect(transcodeVideo.mock.calls[0][0].videoBitsPerSecond).toBeCloseTo(1_165_333, -1);
      expect(screen.getByText('完成')).toBeTruthy();
      // 改了上限，畫面上的結果就是舊的。
      setLimit('8');
      expect(screen.getByText('設定已改，下載的是先前的結果')).toBeTruthy();
    });

    it('explains limits that are too small, and does not mention sound the video does not have', async () => {
      await openClip(60_000_000);
      setLimit('1');
      expect(screen.getByRole('alert').textContent).toMatch(/至少要 2\.0 MB 才看得清楚.*取消「保留聲音」/);
      expect(start().disabled).toBe(true);
      cleanup();
      await openClip(60_000_000, false);
      setLimit('1');
      expect(screen.getByRole('alert').textContent).not.toContain('聲音');
    });

    it('says when the file is already small enough', async () => {
      await openClip(9_000_000);
      expect(screen.getByText(/已經在上限內，不必再壓縮/)).toBeTruthy();
      expect(start().disabled).toBe(false);
    });
  });
});
