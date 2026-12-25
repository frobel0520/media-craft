interface LaunchQueue {
  setConsumer: (consumer: (params: { files?: readonly { getFile: () => Promise<File> }[] }) => void) => void;
}

/**
 * 裝成 App 之後，在電腦的檔案上按右鍵選「開啟檔案」可以選這個網站（`site.webmanifest` 的 `file_handlers`）。
 * 檔案由瀏覽器直接交給網頁，不經過網路。只有電腦版的 Chrome 與 Edge 有。
 */
export function onFilesOpened(receive: (files: File[]) => void): void {
  const { launchQueue } = window as Window & { launchQueue?: LaunchQueue };
  launchQueue?.setConsumer(({ files = [] }) => {
    if (files.length === 0) return;
    // 檔案可能剛好被移走或刪掉，讀得到的照樣打開。
    void Promise.allSettled(files.map((file) => file.getFile())).then((results) => {
      const opened = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
      if (opened.length > 0) receive(opened);
    });
  });
}
