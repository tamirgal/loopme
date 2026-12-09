import { createContext, useContext, useId, useRef } from 'react';
export const DriveContext = createContext<{
  label: string;
  connected: boolean;
  attention: boolean;
  anchor: HTMLButtonElement | null;
  open(button: HTMLButtonElement): void;
} | null>(null);

export function CloudMark({ disconnected = false }: { disconnected?: boolean }) {
  const maskId = useId();
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
    >
      {disconnected && (
        <defs>
          <mask id={maskId}>
            <rect width="24" height="24" fill="white" stroke="none" />
            <path d="M3 3l18 18" stroke="black" strokeWidth="4" />
          </mask>
        </defs>
      )}
      <path
        mask={disconnected ? `url(#${maskId})` : undefined}
        d="M7 18h10a4.6 4.6 0 0 0 .2-9.2A6.3 6.3 0 0 0 5.4 8a5.1 5.1 0 0 0 1.6 10Z"
        strokeLinejoin="round"
      />
      {disconnected && <path d="M3 3l18 18" strokeLinecap="round" />}
    </svg>
  );
}
export function DriveControl({ backup = false }: { backup?: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const drive = useContext(DriveContext);
  if (!drive) return backup ? null : (
    <button disabled aria-label="Google Drive sync unavailable" className="drive-indicator" title="Google Drive sync is unavailable in this deployment">
      <CloudMark disconnected /><span className="drive-status-label">Sync off</span>
    </button>
  );
  return (
    <button
      ref={button}
      className={backup ? 'drive-entry' : 'drive-indicator'}
      data-connected={drive.connected}
      data-attention={drive.attention}
      aria-haspopup="dialog"
      aria-controls="drive-settings"
      aria-expanded={!!drive.anchor && drive.anchor === button.current}
      aria-label={backup ? 'Google Drive sync settings' : drive.label + ' · Google Drive settings'}
      onClick={(event) => drive.open(event.currentTarget)}
    >
      <CloudMark disconnected={!backup && !drive.connected} />
      {backup ? (
        <>
          <span>Google Drive sync</span>
          <span aria-hidden="true">⌄</span>
        </>
      ) : (
        <span className="drive-status-label">{drive.label}</span>
      )}
    </button>
  );
}
