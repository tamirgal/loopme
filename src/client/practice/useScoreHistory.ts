import type { ScoreUpdate } from '../../shared/scoreTransfer';
import { useMemo, useReducer } from 'react';
import type { ScoreChange, SelectionCommand, ScoreNote } from '../../shared/score';

type Edit = { id: string; before: ScoreNote | null; after: ScoreNote | null };
type Write = (changes: ScoreChange[] | SelectionCommand | ScoreUpdate) => Promise<Edit[]>;
type History = { edits: Edit[][]; cursor: number; queue: Promise<void> };

export function useScoreHistory(session: string | null, loopId: string, write: Write) {
  const histories = useMemo(() => new Map<string, History>(), [session]);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  let history = histories.get(loopId);
  if (!history) {
    history = { edits: [], cursor: 0, queue: Promise.resolve() };
    histories.set(loopId, history);
  }
  const current = history;
  function enqueue(action: () => Promise<void>) {
    const operation = current.queue.then(action);
    current.queue = operation.catch(() => {});
    return operation;
  }
  function batch(changes: ScoreChange[] | SelectionCommand | ScoreUpdate) {
    return enqueue(async () => {
      const edit = (await write(changes)).filter(e => JSON.stringify(e.before) !== JSON.stringify(e.after));
      if (!edit.length) return;
      current.edits.splice(current.cursor, Infinity, edit);
      current.cursor++;
      refresh();
    });
  }
  function replay(redo: boolean) {
    return enqueue(async () => {
      const edit = current.edits[current.cursor - (redo ? 0 : 1)];
      if (!edit) return;
      await write(edit.map(e => ({ id: e.id, change: redo ? e.after : e.before, expected: redo ? e.before : e.after })));
      current.cursor += redo ? 1 : -1;
      refresh();
    });
  }
  const save = (id: string, change: Partial<ScoreNote> | null) => batch([{ id, change }]);
  return { save, batch, replay, canUndo: current.cursor > 0, canRedo: current.cursor < current.edits.length };
}
