// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoWorkbench } from './VideoWorkbench';

const { inspectVideo, runVideoToGif } = vi.hoisted(() => ({ inspectVideo: vi.fn(), runVideoToGif: vi.fn() }));
vi.mock('../lib/video-fast', () => ({ inspectVideo }));
vi.mock('../lib/video-runner', async (original) => ({ ...(await original<object>()), runVideoToGif }));

const pickVideo = (container: HTMLElement, name: string) => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${name}`, revokeObjectURL: () => undefined }));
  fireEvent.change(container.querySelector('#video-file-picker')!, { target: { files: [new File(['x'], name, { type: 'video/mp4' })] } });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  inspectVideo.mockReset();
});

describe('VideoWorkbench', () => {
  it('renders FlexClip-style compression percentage controls and multi-format options', () => {
    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (mime: string) =>
        mime.startsWith('video/mp4') ||
        mime.startsWith('video/webm') ||
        mime.startsWith('video/x-matroska'),
    });

    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);

    expect(screen.getByLabelText(/目標檔案大小/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '40%（檔案較小）' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '40%（檔案較小）' }));
    expect(screen.getByLabelText<HTMLInputElement>(/目標檔案大小/).value).toBe('40');

    const formatSelect = screen.getByLabelText<HTMLSelectElement>('輸出格式');
    const optionValues = Array.from(formatSelect.options).map((opt) => opt.value);
    expect(optionValues).toEqual([
      'mp4-h264',
      'webm-vp9',
      'webm-vp8',
      'webm-av1',
      'mkv-h264',
      'mkv-vp9',
    ]);
  });

  it('switches between compression, video-to-GIF, WAV extract, and snapshot modes', () => {
    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);

    fireEvent.click(screen.getByRole('radio', { name: /影片轉 GIF/ }));
    expect(screen.getByLabelText('GIF 最大寬度')).toBeTruthy();
    expect(screen.getByLabelText('GIF 影格率')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /擷取畫面/ }));
    expect(screen.getByLabelText('輸出格式')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /壓縮與轉檔/ }));
    fireEvent.click(screen.getByRole('radio', { name: '指定位元率' }));
    expect(screen.getByLabelText('畫質位元率')).toBeTruthy();
  });

  it('takes snapshots as JPEG when the browser cannot write WebP', () => {
    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} unsupported={['image/webp', 'image/avif']} />);
    fireEvent.click(screen.getByRole('radio', { name: /擷取畫面/ }));

    const select = screen.getByLabelText<HTMLSelectElement>('輸出格式');
    expect(select.value).toBe('image/jpeg');
    expect(Array.from(select.options).filter((option) => option.disabled).map((option) => option.value)).toEqual(['image/webp']);
    expect(screen.getByText('這個瀏覽器無法輸出 WebP')).toBeTruthy();
  });

  const fold = (title: string) => screen.getByText(title, { selector: 'strong' }).closest('details')!;

  it('folds the less-used settings and shows their values next to the title', () => {
    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);
    const more = fold('更多設定');
    expect(more.open).toBe(false);
    expect(more.querySelector('summary')!.textContent).toBe('更多設定720p · 30 fps · 原速');

    fireEvent.change(screen.getByLabelText('解析度上限'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('播放速度'), { target: { value: '2' } });
    fireEvent.click(screen.getByLabelText('保留聲音'));
    expect(more.querySelector('summary')!.textContent).toBe('更多設定原解析度 · 30 fps · 2x · 靜音');
  });

  it('remembers compression and editing settings separately', () => {
    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);
    const summary = () => fold('更多設定').querySelector('summary')!.textContent;
    const pick = (name: string | RegExp) => fireEvent.click(screen.getByRole('radio', { name }));

    pick(/剪輯與變速/);
    expect(summary()).toBe('更多設定原畫質 · 原解析度 · 原影格率');
    fireEvent.change(screen.getByLabelText('解析度上限'), { target: { value: '1920' } });
    pick(/壓縮與轉檔/);
    expect(summary()).toBe('更多設定720p · 30 fps · 原速');
    pick(/剪輯與變速/);
    expect(summary()).toBe('更多設定原畫質 · 1080p · 原影格率');
  });

  it('keeps the resolution when original quality is chosen for converting, and restores it afterwards', () => {
    render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);
    const summary = () => fold('更多設定').querySelector('summary')!.textContent;

    fireEvent.click(screen.getByRole('radio', { name: '原畫質' }));
    expect(summary()).toBe('更多設定原解析度 · 原影格率 · 原速');
    fireEvent.click(screen.getByRole('radio', { name: '依原檔比例' }));
    expect(summary()).toBe('更多設定720p · 30 fps · 原速');

    fireEvent.click(screen.getByRole('radio', { name: '原畫質' }));
    fireEvent.change(screen.getByLabelText('解析度上限'), { target: { value: '1920' } });
    fireEvent.click(screen.getByRole('radio', { name: '指定位元率' }));
    expect(summary()).toBe('更多設定1080p · 原影格率 · 原速');
  });

  it('opens trimming only where it is usually needed, and shows the chosen range', () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: () => undefined }));
    const { container } = render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);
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

    fireEvent.click(screen.getByRole('radio', { name: /影片轉 GIF/ }));
    expect(fold('時間裁切').open).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /取出音訊/ }));
    expect(fold('時間裁切').open).toBe(true);
  });

  it('explains a video without a decodable picture and only leaves audio available', async () => {
    const { container } = render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);
    inspectVideo.mockResolvedValue({ codec: 'hevc', decodable: false, hasAudio: true, width: 1920, height: 1080, durationSec: 5 });
    pickVideo(container, 'iphone.mov');
    fireEvent.loadedMetadata(container.querySelector('video')!);

    expect((await screen.findByRole('alert')).textContent).toContain('HEVC');
    const start = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(壓縮到|輸出 |轉成 |擷取目前|取出音訊（)/ });
    for (const name of [/壓縮與轉檔/, /剪輯與變速/, /影片轉 GIF/, /擷取畫面/]) {
      fireEvent.click(screen.getByRole('radio', { name }));
      expect(start().disabled).toBe(true);
    }
    fireEvent.click(screen.getByRole('radio', { name: /取出音訊/ }));
    expect(start().disabled).toBe(false);
    expect(fold('時間裁切').querySelector('summary')!.textContent).toBe('時間裁切整部 5.0 秒');
  });

  it('ignores the explanation of a file that has already been replaced', async () => {
    const { container } = render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);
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
    Object.defineProperties(video, { duration: { value: duration }, videoWidth: { value: 640 }, videoHeight: { value: 360 } });
    fireEvent.loadedMetadata(video);
  };

  it('works out the length of recordings that do not state it', async () => {
    const { container } = render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);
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
    const { container } = render(<VideoWorkbench wasmReady={true} encodeWav={async () => new ArrayBuffer(0)} />);
    pickVideo(container, 'clip.mp4');
    loadMetadata(container, 5);
    fireEvent.click(screen.getByRole('radio', { name: /影片轉 GIF/ }));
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
});
