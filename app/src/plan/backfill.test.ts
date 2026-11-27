import { describe, expect, it } from 'vitest';
import {
  autoPauseIfDone,
  pauseTimer,
  startTimer,
  unsavedStudy,
  type TimerState,
} from '../lib/timer';
import { backfillPlan } from './backfill';

const MIN = 60_000;
const cfg = { workMin: 25, breakMin: 5 };

describe('o estudo é gravado sem depender do "Stop"', () => {
  const t0 = new Date(2026, 10, 25, 20, 0).getTime(); // 25/11 às 20:00 (horário local)

  it('estudando: o que ainda não foi gravado termina agora', () => {
    const s = startTimer(1, 'pomodoro', t0);
    expect(unsavedStudy(s, t0 + 10 * MIN, cfg)).toEqual({ ms: 10 * MIN, endedAt: t0 + 10 * MIN });
  });
  it('na pausa do pomodoro: o estudo terminou no fim dos 25 min', () => {
    const s = startTimer(1, 'pomodoro', t0);
    expect(unsavedStudy(s, t0 + 28 * MIN, cfg)).toEqual({ ms: 25 * MIN, endedAt: t0 + 25 * MIN });
  });
  it('já gravado não entra de novo', () => {
    const s: TimerState = { ...startTimer(1, 'pomodoro', t0), savedMs: 10 * MIN };
    expect(unsavedStudy(s, t0 + 25 * MIN, cfg).ms).toBe(15 * MIN);
  });
  it('sessão parada desde ontem (pausa finita, nunca deu Stop): grava no dia em que estudou', () => {
    const parada = autoPauseIfDone(startTimer(1, 'pomodoro', t0), t0 + 31 * MIN, cfg); // parou sozinho às 20:30
    const dois = new Date(2026, 10, 27, 9, 0).getTime(); // abriu o app dois dias depois
    const u = unsavedStudy(parada, dois, cfg);
    expect(u.ms).toBe(25 * MIN);
    expect(new Date(u.endedAt).getDate()).toBe(25); // continua sendo 25/11, não 27/11
  });
  it('pausado: grava o que estudou até a pausa', () => {
    const s = pauseTimer(startTimer(1, 'libero', t0), t0 + 40 * MIN, cfg);
    expect(unsavedStudy(s, t0 + 90 * MIN, cfg)).toEqual({ ms: 40 * MIN, endedAt: t0 + 40 * MIN });
  });
});

describe('recuperação de anteontem e ontem como dias estudados', () => {
  const studies = [
    { id: 1, archived: false, createdAt: '2026-11-01T10:00:00Z' },
    { id: 2, archived: false, createdAt: '2026-11-10T10:00:00Z' },
    { id: 3, archived: true, createdAt: '2026-11-20T10:00:00Z' },
  ];
  const dates = ['2026-11-25', '2026-11-26'];

  it('sem nada gravado: completa 30 min em cada dia', () => {
    const plan = backfillPlan(dates, [], studies, []);
    expect(plan).toEqual([
      { date: '2026-11-25', studyId: 2, seconds: 1800 }, // estudo ativo mais recente
      { date: '2026-11-26', studyId: 2, seconds: 1800 },
    ]);
  });
  it('usa o estudo que tinha tarefa naquele dia', () => {
    const plan = backfillPlan(dates, [], studies, [{ studyId: 1, date: '2026-11-26' }]);
    expect(plan[1]).toEqual({ date: '2026-11-26', studyId: 1, seconds: 1800 });
  });
  it('completa só o que falta e não mexe em dia que já tem 30 min', () => {
    const sessions = [
      { date: '2026-11-25', durationSec: 20 * 60 },
      { date: '2026-11-26', durationSec: 35 * 60 },
    ];
    expect(backfillPlan(dates, sessions, studies, [])).toEqual([
      { date: '2026-11-25', studyId: 2, seconds: 600 },
    ]);
  });
  it('sem nenhum estudo cadastrado não inventa nada', () => {
    expect(backfillPlan(dates, [], [], [])).toEqual([]);
  });
});
