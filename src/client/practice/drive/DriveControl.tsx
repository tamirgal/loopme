import { createContext, useContext } from 'react';
export const DriveContext = createContext<{
  linked: boolean;
  label: string;
  attention: boolean;
  open(): void;
} | null>(null);

export function CloudMark() {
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
      <path
        d="M7 18h10a4.6 4.6 0 0 0 .2-9.2A6.3 6.3 0 0 0 5.4 8a5.1 5.1 0 0 0 1.6 10Z"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function DriveControl({ backup = false }: { backup?: boolean }) {
  const drive = useContext(DriveContext);
  if (!drive || (!backup && !drive.linked)) return null;
  return (
    <button
      className={backup ? 'drive-entry' : 'drive-indicator'}
      data-attention={drive.attention}
      aria-haspopup="dialog"
      aria-label={backup ? 'Google Drive sync settings' : drive.label + ' · Google Drive settings'}
      onClick={drive.open}
    >
      <CloudMark />
      {backup ? (
        <>
          <span>Google Drive sync</span>
          <span aria-hidden="true">›</span>
        </>
      ) : (
        drive.label
      )}
    </button>
  );
}
