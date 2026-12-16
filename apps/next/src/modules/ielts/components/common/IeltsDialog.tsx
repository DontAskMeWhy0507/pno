import { useEffect, useRef, type DragEventHandler, type FC, type ReactNode } from 'react';

interface IeltsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  role?: 'dialog' | 'alertdialog';
  closeOnBackdropClick?: boolean;
  className?: string;
  onDragOver?: DragEventHandler<HTMLDialogElement>;
  onDragEnter?: DragEventHandler<HTMLDialogElement>;
  onDragLeave?: DragEventHandler<HTMLDialogElement>;
  onDrop?: DragEventHandler<HTMLDialogElement>;
  children: ReactNode;
}

/**
 * Native top-layer modal dialog wrapper for IELTS overlays.
 * Uses showModal() for built-in inert background, focus trapping, and Escape dismissal.
 */
export const IeltsDialog: FC<IeltsDialogProps> = ({
  isOpen,
  onClose,
  ariaLabel,
  ariaLabelledBy,
  role,
  closeOnBackdropClick = true,
  className = '',
  onDragOver,
  onDragEnter,
  onDragLeave,
  onDrop,
  children,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    if (isOpen) {
      if (!el.open && el.isConnected) {
        el.showModal();
      }
      return () => {
        if (el.open) {
          el.close();
        }
      };
    } else if (el.open) {
      el.close();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      role={role}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (closeOnBackdropClick && e.target === dialogRef.current) {
          onClose();
        }
      }}
      onDragOver={onDragOver}
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`ielts-dialog ${className}`.trim()}
    >
      {children}
    </dialog>
  );
};
