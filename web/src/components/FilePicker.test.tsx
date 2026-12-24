// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FilePicker } from './FilePicker';
import { ToolActive } from './ToolPane';

afterEach(cleanup);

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
