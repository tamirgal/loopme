import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { namespace } from '../../shared/deployment';
import { ScoreIcon as EditorIcon } from './ScoreIconButton';

const views = ['Staff', 'Guitar tab', 'Fretboard', 'Piano'] as const;
const placements = ['Under', 'Beside', 'On video'] as const;
export type ScoreView = (typeof views)[number];
type Placement = (typeof placements)[number];
const storageKey = namespace + 'score-display';
const mobileMedia = '(max-width: 640px), (hover: none) and (pointer: coarse)';
const staffOnly: ScoreView[] = ['Staff'];
const guitarViews: ScoreView[] = ['Staff', 'Guitar tab', 'Fretboard'];

export function useScoreDisplay(videoId: string, loopId: string | undefined, hasScore: boolean, hasTab: boolean) {
  const [placement, setPlacement] = useState<Placement>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (saved && placements.includes(saved.placement)) return saved.placement;
    } catch {
      /* Storage may be unavailable. */
    }
    return 'Beside';
  });
  const [viewChoices, setViewChoices] = useState(() => new Map<string, ScoreView[]>());
  const viewKey = storageKey + ':views:' + JSON.stringify([videoId, loopId]);
  const savedViews = useMemo(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(viewKey) || 'null');
      const selected = Array.isArray(saved) ? views.filter(view => saved.includes(view)) : [];
      return selected.length ? selected : undefined;
    } catch {
      return undefined;
    }
  }, [viewKey]);

  const [visibility, setVisibility] = useState(() => new Map<string, boolean>());
  const visibilityKey = storageKey + ':visible:' + videoId;
  const savedVisibility = useMemo(() => {
    try {
      const saved = localStorage.getItem(visibilityKey);
      return saved === 'true' ? true : saved === 'false' ? false : undefined;
    } catch {
      return undefined;
    }
  }, [visibilityKey]);
  const [mobile, setMobile] = useState(() => window.matchMedia(mobileMedia).matches);
  useEffect(() => {
    const query = window.matchMedia(mobileMedia);
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const visible = visibility.get(videoId) ?? savedVisibility ?? (hasScore && !mobile);
  const display = {
    placement, views: viewChoices.get(viewKey) ?? savedViews ?? (hasTab ? guitarViews : staffOnly), visible,
  };

  function setScoreViews(next: ScoreView[]) {
    setViewChoices(current => new Map(current).set(viewKey, next));
    try {
      localStorage.setItem(viewKey, JSON.stringify(next));
    } catch {
      /* Keep the choice for this session. */
    }
  }

  function setScorePlacement(next: Placement) {
    setPlacement(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify({ placement: next }));
    } catch {
      /* Keep the choice for this session. */
    }
  }

  function setScoreVisible(next: boolean) {
    setVisibility(current => new Map(current).set(videoId, next));
    try {
      localStorage.setItem(visibilityKey, String(next));
    } catch {
      /* Keep the choice for this session. */
    }
  }

  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  return { display, setScoreViews, setScorePlacement, setScoreVisible, open, setOpen, id, trigger };
}
type Controls = ReturnType<typeof useScoreDisplay>;

function Preview({ choice }: { choice: ScoreView | Placement | 'Settings' }) {
  const shapes = {
    Staff: (
      <>
        <path d="M2 5h44M2 9h44M2 13h44M2 17h44M2 21h44" opacity=".45" />
        <path d="M15 16V5m11 8V2m11 8V1" />
        {[
          [12, 17],
          [23, 14],
          [34, 11],
        ].map(([x, y]) => (
          <ellipse key={x} cx={x} cy={y} rx="3" ry="2" fill="currentColor" />
        ))}
      </>
    ),
    'Guitar tab': (
      <>
        <path d="M2 6h44M2 12h44M2 18h44" opacity=".45" />
        <g fontSize="11" fontWeight="bold" fill="currentColor" stroke="none">
          <text x="6" y="21">
            7
          </text>
          <text x="18" y="15">
            8
          </text>
          <text x="30" y="9">
            10
          </text>
        </g>
      </>
    ),
    Fretboard: (
      <>
        <path d="M2 4h44M2 9h44M2 14h44M2 19h44M5 3v17m12-17v17m12-17v17m12-17v17" opacity=".6" />
        <circle cx="23" cy="9" r="3" fill="currentColor" />
      </>
    ),
    Piano: (
      <>
        <rect x="4" y="2" width="40" height="20" rx="1" />
        <path d="M10 2v20m6-20v20m6-20v20m6-20v20m6-20v20m6-20v20" />
        <path d="M10 3v10m6-10v10m12-10v10m6-10v10m6-10v10" strokeWidth="4" />
      </>
    ),
    Under: (
      <>
        <rect x="8" y="2" width="32" height="13" rx="2" />
        <rect x="8" y="18" width="32" height="4" rx="1" fill="currentColor" />
      </>
    ),
    Beside: (
      <>
        <rect x="4" y="3" width="25" height="18" rx="2" />
        <rect x="32" y="3" width="12" height="18" rx="2" fill="currentColor" />
      </>
    ),
    'On video': (
      <>
        <rect x="7" y="2" width="34" height="20" rx="2" />
        <rect x="10" y="15" width="28" height="4" fill="currentColor" />
      </>
    ),
    Settings: (
      <>
        <path d="M3 7h8m4 0h6M3 16h3m4 0h11" />
        <circle cx="13" cy="7" r="2" />
        <circle cx="8" cy="16" r="2" />
      </>
    ),
  };
  return (
    <svg
      aria-hidden="true"
      viewBox={choice === 'Settings' ? '0 0 24 24' : '0 0 48 24'}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
    >
      {shapes[choice]}
    </svg>
  );
}
export function ScoreIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2 6h20M2 10h20M2 14h20" opacity=".6" />
      <path d="M15 15V3" />
      <ellipse cx="12" cy="16" rx="3" ry="2" fill="currentColor" />
    </svg>
  );
}
export function ScoreButtons({ controls: c, edit, canEdit, editing, hasScore, stackedBeside }: {
  controls: Controls; edit?: () => void; canEdit: boolean; editing: boolean; hasScore: boolean; stackedBeside: boolean;
}) {
  const label = c.display.visible ? 'Hide score' : 'Show score';
  const hiddenScore = hasScore && !c.display.visible;
  const editLabel = editing ? 'Done editing' : 'Edit score';
  const anchor = useRef<number | undefined>(undefined);
  return (
    <div className="score-buttons" role="group" aria-label="Score controls">
      <button
        type="button"
        aria-label={label}
        title={hiddenScore ? 'Show score (score available)' : label}
        aria-description={hiddenScore ? 'Score available for this video' : undefined}
        aria-expanded={c.display.visible}
        data-score-available={hiddenScore || undefined}
        onClick={() => c.setScoreVisible(!c.display.visible)}
      >
        <ScoreIcon />
      </button>
      <button
        type="button"
        ref={c.trigger}
        aria-label="Score display settings"
        title="Score display settings"
        aria-expanded={c.open}
        aria-controls={c.open ? c.id : undefined}
        onKeyDown={event => {
          if (event.key === 'Escape' && c.open) {
            event.stopPropagation();
            c.setOpen(false);
          }
        }}
        onClick={event => {
          anchor.current = event.detail > 0 ? event.clientX - event.currentTarget.getBoundingClientRect().left : undefined;
          c.setOpen(!c.open);
        }}
      >
        <Preview choice="Settings" />
      </button>
      {edit && <button type="button" data-score-entry aria-label={editLabel} aria-expanded={editing}
        title={canEdit ? editLabel : 'Select a saved loop to edit its score'} disabled={!canEdit} onClick={edit}>
        {editing ? <EditorIcon icon="check" /> : <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="m14.8 5.2 4 4M4 20l4.8-1.1L20 7.7a1.4 1.4 0 0 0 0-2l-1.7-1.7a1.4 1.4 0 0 0-2 0L5.1 15.2 4 20Z" />
        </svg>}
      </button>}
      {c.open && <ScorePicker controls={c} anchorOffset={anchor.current} stackedBeside={stackedBeside} />}
    </div>
  );
}
function ScorePicker({ controls: c, anchorOffset, stackedBeside }: {
  controls: Controls; anchorOffset?: number; stackedBeside: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const { setOpen, trigger } = c;
  useLayoutEffect(() => {
    const element = panel.current;
    const button = trigger.current;
    if (!element || !button) return;
    const place = () => {
      const anchor = button.getBoundingClientRect();
      const x = anchor.left + (anchorOffset ?? 0);
      const y = anchor.bottom + 6;
      const width = element.offsetWidth, height = element.offsetHeight;
      element.style.left = Math.max(8, Math.min(x, window.innerWidth - width - 8)) + 'px';
      element.style.top = Math.max(8, y + height <= window.innerHeight - 8
        ? y : Math.min(anchor.top - height - 6, window.innerHeight - height - 8)) + 'px';
    };
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!element.contains(target) && !button.contains(target)) setOpen(false);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    if (anchorOffset === undefined) element.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', dismiss);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, [anchorOffset, setOpen, trigger]);
  return (
    <div
      className="score-picker"
      id={c.id}
      ref={panel}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          c.setOpen(false);
          c.trigger.current?.focus();
        }
        e.stopPropagation();
      }}
    >
      <fieldset>
        <legend>View</legend>
        <div className="score-options">
          {views.map((view) => (
            <button
              type="button"
              key={view}
              aria-pressed={c.display.views.includes(view)}
              aria-disabled={c.display.visible && c.display.views.length === 1 && c.display.views[0] === view || undefined}
              onClick={() => {
                const selected = c.display.views.includes(view);
                if (selected && c.display.visible && c.display.views.length === 1) return;
                if (!selected || c.display.visible) {
                  c.setScoreViews(views.filter(item => item === view ? !selected : c.display.views.includes(item)));
                }
                if (!c.display.visible) c.setScoreVisible(true);
              }}
            >
              <Preview choice={view} />
              {view}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Placement</legend>
        <div className="score-options">
          {placements.map((placement) => (
            <button
              type="button"
              key={placement}
              aria-pressed={placement === c.display.placement}
              onClick={() => c.setScorePlacement(placement)}
            >
              <Preview choice={placement} />
              {placement}
            </button>
          ))}
        </div>
      </fieldset>
      {stackedBeside && c.display.placement === 'Beside' &&
        <small className="score-placement-hint">Beside stacks below the video at this width.</small>}
    </div>
  );
}
