interface DownloadListProps {
  label: string;
  disabled?: boolean;
  files: ReadonlyArray<{ name: string; detail: string; onDownload?: () => void }>;
}

/** 多個輸出檔的清單：左邊檔名與大小，右邊下載；還沒做好的先不給 `onDownload`。 */
export function DownloadList({ label, disabled, files }: DownloadListProps) {
  return (
    <ul className="download-list" aria-label={label}>
      {files.map(({ name, detail, onDownload }) => (
        <li key={name}>
          <span className="download-list__file">
            <strong>{name}</strong>
            <span className="muted">{detail}</span>
          </span>
          {onDownload && (
            <button type="button" className="btn btn--secondary" disabled={disabled} aria-label={`下載 ${name}`} onClick={onDownload}>
              下載
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
