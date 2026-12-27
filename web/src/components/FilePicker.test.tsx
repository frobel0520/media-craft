// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilePicker } from './FilePicker';
import { ToolActive } from './ToolPane';

const { openPsds, openRaws, openTiffs, unwrapStreams } = vi.hoisted(() => ({ openPsds: vi.fn(), openRaws: vi.fn(), openTiffs: vi.fn(), unwrapStreams: vi.fn() }));
vi.mock('../lib/transport-stream', () => ({ unwrapStreams }));
vi.mock('../lib/tiff-files', () => ({ openTiffs }));
vi.mock('../lib/raw-files', () => ({ openRaws }));
vi.mock('../lib/psd-files', () => ({ openPsds }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const png = (name = 'a.png') => new File(['x'], name, { type: 'image/png' });
const transfer = (...files: File[]) => ({ dataTransfer: { types: ['Files'], files } });

function setup(props: Partial<Parameters<typeof FilePicker>[0]> = {}, active = true) {
  const onFiles = vi.fn();
  render(
    <ToolActive value={active}>
      <FilePicker what="圖片" accept="image/png" formats="PNG" onFiles={onFiles} {...props} />
      <input aria-label="文字" />
      <p>頁面其他地方</p>
    </ToolActive>,
  );
  return onFiles;
}

it('accepts files dropped anywhere on the page and stops the browser from opening them', () => {
  const onFiles = setup();
  const elsewhere = screen.getByText('頁面其他地方');
  fireEvent.dragOver(elsewhere, transfer(png()));
  expect(screen.getByText('放開就會加入圖片')).toBeTruthy();
  const drop = createEvent.drop(elsewhere, transfer(png()));
  fireEvent(elsewhere, drop);
  expect(drop.defaultPrevented).toBe(true);
  expect(onFiles.mock.lastCall?.[0]).toHaveLength(1);
  expect(screen.queryByText('放開就會加入圖片')).toBeNull();
});

it('still blocks the browser from leaving while busy, and says why the file was not taken', () => {
  const onFiles = setup({ disabled: true });
  const drop = createEvent.drop(document.body, transfer(png()));
  fireEvent(document.body, drop);
  expect(drop.defaultPrevented).toBe(true);
  expect(onFiles).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toBe('正在處理目前的檔案，完成後再加入。');
});

it('keeps files dropped while the tool is loading and adds them once it is ready', () => {
  const onFiles = vi.fn();
  const picker = (loading: boolean) => (
    <ToolActive value>
      <FilePicker what="圖片" accept="image/png" formats="PNG" loading={loading} onFiles={onFiles} />
    </ToolActive>
  );
  const { rerender } = render(picker(true));
  fireEvent.drop(document.body, transfer(png('early.png')));
  expect(onFiles).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toBe('工具正在載入，好了就會自動加入。');
  rerender(picker(false));
  expect(onFiles.mock.calls.map(([files]) => files[0].name)).toEqual(['early.png']);
  expect(screen.queryByRole('status')).toBeNull();
  rerender(picker(true));
  rerender(picker(false));
  expect(onFiles).toHaveBeenCalledOnce();
});

it('does not tell phones to drag files', () => {
  setup();
  expect(screen.getByText(/拖到這裡，或點這裡選取/)).toBeTruthy();
  cleanup();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query !== '(any-pointer: fine)' }));
  setup();
  expect(screen.queryByText(/拖到這裡/)).toBeNull();
  expect(screen.getByText(/^點這裡選取/)).toBeTruthy();
  cleanup();
  vi.unstubAllGlobals();
  setup({ what: 'PDF 或圖片' });
  expect(screen.getByText('把 PDF 或圖片拖到這裡，或點這裡選取')).toBeTruthy();
});

it('ignores drags that start on the page and drags without files', () => {
  const onFiles = setup();
  fireEvent.dragStart(screen.getByText('頁面其他地方'));
  fireEvent.drop(document.body, transfer(png()));
  fireEvent.dragEnd(document.body);
  fireEvent.drop(document.body, { dataTransfer: { types: ['text/plain'], files: [] } });
  expect(onFiles).not.toHaveBeenCalled();
});

it('takes pasted files, but leaves text fields alone', () => {
  const onFiles = setup();
  fireEvent.paste(screen.getByLabelText('文字'), { clipboardData: { files: [png()] } });
  expect(onFiles).not.toHaveBeenCalled();
  fireEvent.paste(document.body, { clipboardData: { files: [png('image.png')] } });
  expect(onFiles.mock.lastCall?.[0][0].name).toBe('image.png');
});

it('explains a rejected file and clears the message after a usable one', () => {
  const onFiles = setup();
  const input = document.querySelector('input[type=file]')!;
  fireEvent.change(input, { target: { files: [new File(['x'], 'memo.docx')] } });
  expect(screen.getByRole('alert').textContent).toBe('無法加入「memo.docx」，這裡支援 PNG。');
  expect(onFiles).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { files: [png()] } });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(onFiles).toHaveBeenCalledTimes(1);
});

it('does nothing for a tool that is not on screen', () => {
  const onFiles = setup({}, false);
  fireEvent.drop(document.body, transfer(png()));
  fireEvent.paste(document.body, { clipboardData: { files: [png()] } });
  expect(onFiles).not.toHaveBeenCalled();
});

describe('files the browser cannot open as they are', () => {
  const stream = (name: string) => new File(['x'], name, { type: '' });
  const video = { what: '影片', accept: 'video/mp4,.mp4,.mts', formats: 'MP4、MTS', multiple: true };

  it('turns them into MP4 first, holds other files back meanwhile, and says what it did', async () => {
    let finish!: (value: unknown) => void;
    unwrapStreams.mockImplementationOnce((_files, onConvert) => new Promise((resolve) => { onConvert(0); onConvert(35); finish = resolve; }));
    const onFiles = setup(video);
    fireEvent.drop(document.body, transfer(stream('trip.mts')));
    expect((await screen.findByRole('status')).textContent).toBe('正在換成 MP4，畫質不變… 35%');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '選取影片' }).disabled).toBe(true);
    await vi.waitFor(() => expect(unwrapStreams).toHaveBeenCalled());
    const ready = new File(['y'], 'trip.mp4', { type: 'video/mp4' });
    finish({ files: [ready], changed: ['trip.mts'], mute: ['trip.mts'], problems: [] });
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith([ready]));
    expect((await screen.findByRole('status')).textContent).toBe('已把「trip.mts」換成 MP4，畫質不變。「trip.mts」的聲音是這個瀏覽器讀不到的格式，處理後可能沒有聲音。');
  });

  it('looks into MKV files without a word when nothing has to change', async () => {
    const movie = stream('movie.mkv');
    unwrapStreams.mockResolvedValueOnce({ files: [movie], changed: [], mute: [], problems: [] });
    const onFiles = setup({ ...video, accept: 'video/mp4,.mkv' });
    fireEvent.drop(document.body, transfer(movie));
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith([movie]));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('names the ones that did not work, next to the ones it could not take at all', async () => {
    unwrapStreams.mockResolvedValueOnce({ files: [], changed: [], mute: [], problems: ['「old.mts」讀不到畫面。'] });
    const onFiles = setup(video);
    fireEvent.drop(document.body, transfer(stream('old.mts'), stream('a.txt')));
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toBe('無法加入「a.txt」，這裡支援 MP4、MTS。「old.mts」讀不到畫面。'));
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('turns the pages of a TIFF into pictures, and tells tools for one picture apart', async () => {
    let finish!: (value: unknown) => void;
    openTiffs.mockImplementationOnce((_files, _multiple, onProgress) => new Promise((resolve) => { onProgress(40); finish = resolve; }));
    const onFiles = setup({ accept: 'image/png,.tif' });
    const scan = new File(['x'], 'scan.tif');
    fireEvent.drop(document.body, transfer(scan));
    expect((await screen.findByRole('status')).textContent).toBe('正在讀取 TIFF… 40%');
    expect(openTiffs).toHaveBeenCalledWith([scan], false, expect.any(Function));
    const page = png('scan.png');
    finish({ files: [page], notes: ['「scan.tif」有 3 頁，這裡只用第 1 頁。'], problems: [] });
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith([page]));
    expect((await screen.findByRole('status')).textContent).toBe('「scan.tif」有 3 頁，這裡只用第 1 頁。');
    expect(unwrapStreams).not.toHaveBeenCalledWith([page], expect.anything());
  });

  it('turns Photoshop files into pictures, whatever else comes with them', async () => {
    let finish!: (value: unknown) => void;
    openPsds.mockImplementationOnce((_files, onProgress) => new Promise((resolve) => { onProgress(30); finish = resolve; }));
    const onFiles = setup({ accept: 'image/png,.psd', multiple: true });
    const [poster, other] = [new File(['x'], 'poster.psd'), png('b.png')];
    fireEvent.drop(document.body, transfer(poster, other));
    expect((await screen.findByRole('status')).textContent).toBe('正在讀取 PSD… 30%');
    expect(openPsds).toHaveBeenCalledWith([poster, other], expect.any(Function));
    const ready = [png('poster.png'), other];
    finish({ files: ready, notes: ['已把「poster.psd」換成圖片。'], problems: [] });
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith(ready));
    expect((await screen.findByRole('status')).textContent).toBe('已把「poster.psd」換成圖片。');
  });

  it('takes the photo out of a RAW file, next to pictures that need nothing', async () => {
    let finish!: (value: unknown) => void;
    openRaws.mockImplementationOnce((_files, onProgress) => new Promise((resolve) => { onProgress(50); finish = resolve; }));
    const onFiles = setup({ accept: 'image/png,.nef', multiple: true });
    const [raw, other] = [new File(['x'], 'a.nef'), png('b.png')];
    fireEvent.drop(document.body, transfer(raw, other));
    expect((await screen.findByRole('status')).textContent).toBe('正在取出 RAW 裡的照片… 50%');
    const ready = [new File(['y'], 'a.jpg', { type: 'image/jpeg' }), other];
    finish({ files: ready, notes: ['已取出「a.nef」裡相機存好的 JPEG。'], problems: ['「c.nef」打不開。'] });
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith(ready));
    expect((await screen.findByRole('status')).textContent).toBe('已取出「a.nef」裡相機存好的 JPEG。');
    expect(screen.getByRole('alert').textContent).toBe('「c.nef」打不開。');
  });

  it('passes the original on to tools that ask for it', () => {
    unwrapStreams.mockClear();
    const onFiles = setup({ ...video, asIs: true });
    const file = stream('trip.mts');
    fireEvent.drop(document.body, transfer(file));
    expect(onFiles).toHaveBeenCalledWith([file]);
    expect(unwrapStreams).not.toHaveBeenCalled();
  });
});
