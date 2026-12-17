import { useCallback, useEffect, useRef, useState } from 'react';
import { isPitched, timedEvents, type ScoreNote } from '../../shared/score';

function voice(context: AudioContext, output: AudioNode, midi: number, start: number, duration: number) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const finish = start + duration;
  oscillator.type = 'triangle';
  oscillator.frequency.value = 440 * 2 ** ((midi - 69) / 12);
  gain.gain.setValueAtTime(0.001, start);
  gain.gain.exponentialRampToValueAtTime(0.1, start + Math.min(0.008, duration / 3));
  gain.gain.setValueAtTime(0.1, Math.max(start + duration / 3, finish - 0.04));
  gain.gain.exponentialRampToValueAtTime(0.001, finish);
  oscillator.connect(gain).connect(output);
  oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
  oscillator.start(start);
  oscillator.stop(finish);
  return oscillator;
}

export function useScoreAudio() {
  const context = useRef<AudioContext | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const auditions = useRef(new Set<OscillatorNode>());
  const stopAuditions = useCallback(() => {
    for (const voice of auditions.current) voice.stop();
    auditions.current.clear();
  }, []);
  const [time, setTime] = useState<number | null>(null);
  const stop = useCallback(() => {
    stopAuditions();
    cancel.current?.();
    cancel.current = null;
    setTime(null);
  }, [stopAuditions]);
  useEffect(() => () => {
    cancel.current?.();
    stopAuditions();
    void context.current?.close().catch(() => {});
  }, [stopAuditions]);
  function audio() {
    const ctx = context.current ??= new AudioContext();
    void ctx.resume().catch(() => {});
    return ctx;
  }
  function audition(midi: number, solo = false) {
    if (typeof AudioContext === 'undefined') return;
    const ctx = audio();
    if (solo) stopAuditions();
    const oscillator = voice(ctx, ctx.destination, midi, ctx.currentTime, 0.30);
    auditions.current.add(oscillator);
    oscillator.addEventListener('ended', () => auditions.current.delete(oscillator), { once: true });
  }
  function play(notes: ScoreNote[], loopStart: number, loopEnd: number, speed: number) {
    stop();
    const ctx = audio();
    const events = timedEvents(notes, loopEnd);
    const first = loopStart;
    const start = ctx.currentTime + 0.02;
    const voices = new Set<OscillatorNode>();
    const output = ctx.createGain();
    output.connect(ctx.destination);
    let index = 0;
    function tick() {
      const now = Math.max(first, first + (ctx.currentTime - start) * speed * 1000);
      if (now >= loopEnd) { stop(); return; }
      setTime(Math.round(now));
      while (index < events.length && events[index].note.at < now + 250 * speed) {
        const { note, end } = events[index++];
        if (!isPitched(note) || end <= now) continue;
        const onset = Math.max(now, note.at);
        const oscillator = voice(ctx, output, note.midi, start + (onset - first) / speed / 1000, (end - onset) / speed / 1000);
        voices.add(oscillator);
        oscillator.addEventListener('ended', () => voices.delete(oscillator), { once: true });
      }
    }
    const timer = window.setInterval(tick, 40);
    cancel.current = () => {
      clearInterval(timer);
      for (const oscillator of voices) oscillator.stop();
      output.disconnect();
    };
    tick();
  }
  return { audition, play, stop, time };
}
