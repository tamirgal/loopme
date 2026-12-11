import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoutinePlayer, type Step } from './RoutinePlayer';
import type { LibraryEngine, PlayerAdapter, PlayerEvents } from './players';
import type { LibraryEntry } from '../../shared/practiceLibrary';
import type { Rule } from './routines';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
function setup(rule: Rule, speedFor?: (key: string) => number) {
  vi.useFakeTimers();
  let ev: PlayerEvents,
    time = 1000,
    state = 1,
    video = 'first';
  const adapter = {
    destroy: vi.fn(),
    getRates: () => [0.5, 0.75, 1, 1.5],
    getRate: () => 1,
    setRate: vi.fn(),
    getLoadedVideoId: () => video,
    getTimeMs: () => time,
    getState: () => state,
    playFrom: vi.fn((ms: number) => {
      time = ms;
    }),
  } as unknown as PlayerAdapter;
  const engine = {
    attach: (_: string, events: PlayerEvents) => {
      ev = events;
      return adapter;
    },
    audition: vi.fn((id: string, ms: number) => {
      video = id;
      time = ms;
    }),
    halt: vi.fn(),
  } as unknown as LibraryEngine;
  const steps: Step[] = ['first', 'second'].map((id) => ({
    rule,
    loop: { name: id, key: id, videoId: id, startMs: 1000, endMs: 3000 } as LibraryEntry,
  }));
  const onEnd = vi.fn();
  const player = (removed?: ReadonlySet<string>) =>
    <RoutinePlayer speedFor={speedFor} engine={engine} steps={steps} initial={0}
      removed={removed} onPosition={() => {}} onEnd={onEnd} />;
  const view = render(player());
  const remove = (key: string) => view.rerender(player(new Set([key])));
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  function play(active: boolean) {
    state = active ? 1 : 2;
    act(() => ev.onPlaying(active));
  }
  play(true);
  function pass() {
    wait(120);
    time = 3100;
    wait(120);
  }
  return { engine, adapter, pass, wait, play, remove, onEnd };
}
describe('routine playback', () => {
  it('advances on the first boundary for a single pass', () => {
    const t = setup({ mode: 'once' });
    t.pass();
    expect(t.engine.audition).toHaveBeenCalledWith('second', 1000, true);
  });
  it('applies an override and returns to list speed when the queue advances', () => {
    const t = setup({ mode: 'once' }, key => key === 'first' ? 0.5 : 0.75);
    expect(t.adapter.setRate).toHaveBeenLastCalledWith(0.5);
    t.pass();
    expect(t.adapter.setRate).toHaveBeenLastCalledWith(0.75);
  });
  it('counts passes before switching videos', () => {
    const t = setup({ mode: 'passes', count: 2 });
    t.pass();
    expect(t.adapter.playFrom).toHaveBeenCalledWith(1000);
    expect(t.engine.audition).not.toHaveBeenCalled();
    t.pass();
    expect(t.engine.audition).toHaveBeenCalledTimes(1);
  });
  it('preserves the current pass when removing a later loop and bypasses it on advance', () => {
    const t = setup({ mode: 'passes', count: 2 });
    t.pass();
    t.remove('second');
    expect(screen.getByText('Pass 2 of 2')).toBeTruthy();
    t.pass();
    expect(t.onEnd).toHaveBeenCalledWith(true);
    expect(t.engine.audition).not.toHaveBeenCalled();
  });
  it('continues with the next loop when the current loop is removed', () => {
    const t = setup({ mode: 'manual' });
    t.remove('first');
    expect(t.engine.audition).toHaveBeenCalledWith('second', 1000, true);
    expect(screen.getByRole('heading', { name: 'second' })).toBeTruthy();
  });
  it('repeats indefinitely until skipped in manual mode', () => {
    const t = setup({ mode: 'manual' });
    t.pass();
    t.pass();
    expect(t.engine.audition).not.toHaveBeenCalled();
    act(() => screen.getByRole('button', { name: 'Skip' }).click());
    expect(t.engine.audition).toHaveBeenCalledTimes(1);
  });
  it('excludes time spent paused from a timed step', () => {
    const t = setup({ mode: 'minutes', count: 1 });
    t.wait(30000);
    t.play(false);
    t.wait(75000);
    expect(t.engine.audition).not.toHaveBeenCalled();
    t.play(true);
    t.wait(30120);
    expect(t.engine.audition).toHaveBeenCalledTimes(1);
  });
});
