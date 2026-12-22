import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';

interface ModalProps {
  title: string;
  subtitle: string;
  closeLabel: string;
  onClose: () => void;
  /** 裡面有還沒套用的編輯時，點到外面不關閉。 */
  keepOpen?: boolean;
  children: ReactNode;
}

/** 對話框。瀏覽器內建的 dialog 會把鍵盤焦點留在裡面，關閉後還給原本的按鈕。 */
export function Modal({ title, subtitle, closeLabel, onClose, keepOpen = false, children }: ModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;
  const titleId = useId();

  // 用 layout effect：元素還在頁面上時就關閉，瀏覽器才會把焦點還給原本的按鈕。
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // 用上一頁切到別的工具時，對話框不能留在畫面上。
    const leave = () => close.current();
    window.addEventListener('hashchange', leave);
    return () => {
      window.removeEventListener('hashchange', leave);
      element.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="modal"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // 在裡面按下、拖到外面才放開（例如拉桿）不算點到外面。
      onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
      onClick={(event) => {
        if (!keepOpen && pressedOutside.current && event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal__body">
        <header className="modal__head">
          <div>
            <h2 id={titleId} className="modal__title">{title}</h2>
            <p className="modal__sub">{subtitle}</p>
          </div>
          <button type="button" className="btn btn--ghost modal__close" onClick={onClose} aria-label={closeLabel}>✕</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
