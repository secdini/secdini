import type { ReactNode } from 'react';
import { useToasts } from '../store/toasts';

export function Modal(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose(); }}
    >
      <div className={props.wide ? 'modal wide' : 'modal'} role="dialog" aria-label={props.title}>
        <div className="modal-head">
          <h2>{props.title}</h2>
          <button type="button" className="btn ghost icon" onClick={props.onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer ? <div className="modal-foot">{props.footer}</div> : null}
      </div>
    </div>
  );
}

export function Field(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label>{props.label}</label>
      {props.children}
      {props.hint ? <span className="hint">{props.hint}</span> : null}
    </div>
  );
}

export function Empty(props: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{props.title}</h3>
      {props.children}
    </div>
  );
}

export function StateDot({ state }: { state: string }) {
  return <span className={`state-dot ${state}`} title={state} />;
}

export function SeverityBadge({ severity }: { severity: string }) {
  return <span className={`badge ${severity}`}>{severity}</span>;
}

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  if (toasts.length === 0) return null;
  return (
    <div className="toasts">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.kind}`}>
          <div>
            <strong>{toast.title}</strong>
            {toast.body ? <p>{toast.body}</p> : null}
          </div>
          <button type="button" className="btn ghost sm close" onClick={() => dismiss(toast.id)}>✕</button>
        </div>
      ))}
    </div>
  );
}

export function Confirm(props: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title={props.title}
      onClose={props.onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={props.onClose}>Cancel</button>
          <button
            type="button"
            className={props.danger ? 'btn danger' : 'btn primary'}
            onClick={() => { props.onConfirm(); props.onClose(); }}
          >
            {props.confirmLabel ?? 'Confirm'}
          </button>
        </>
      )}
    >
      <p style={{ margin: 0, color: 'var(--text-dim)' }}>{props.message}</p>
    </Modal>
  );
}
