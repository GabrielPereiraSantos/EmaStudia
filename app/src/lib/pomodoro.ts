import { coinsPerPomodoro, db, DEFAULT_SETTINGS } from '../db/db';
import { addOrExtendSession } from '../db/repo';
import { api, API_URL } from './api';
import { toISO } from './dates';
import { playEndSound } from './sound';
import {
  autoPauseIfDone,
  currentWorkEnd,
  pomodoroEndTime,
  pomodoroOutcome,
  nextPomodoro,
  pauseTimer,
  resumeTimer,
  startTimer,
  timerView,
  unsavedStudy,
  type TimerMode,
  type TimerConfig,
  type TimerState,
} from './timer';
import { getTimer, setTimer } from './timerStore';
import { pomodoroAwards, pomodoroRef } from '../plan/coins';

export async function timerConfig(): Promise<TimerConfig> {
  const s = await db.settings.get(1);
  return {
    workMin: s?.pomodoroWork ?? DEFAULT_SETTINGS.pomodoroWork,
    breakMin: s?.pomodoroBreak ?? DEFAULT_SETTINGS.pomodoroBreak,
  };
}

/** Animação "+10": a tela escuta este evento. */
export const COIN_EVENT = 'ema-coins';
const burst = (amount: number) =>
  window.dispatchEvent(new CustomEvent(COIN_EVENT, { detail: { amount } }));

/**
 * Fecha os pomodoros: credita as moedinhas (uma vez só por pomodoro), toca o som se o fim foi
 * agora com o app na tela, cancela a notificação e para o relógio no fim da pausa.
 * Chamado a cada segundo enquanto o cronômetro roda e quando o app volta para a tela.
 */
// ---------- uma operação por vez no cronômetro (evita gravar o mesmo tempo duas vezes) ----------
let queue: Promise<unknown> = Promise.resolve();
export function withTimerLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

/** Grava como sessão o tempo estudado que ainda não foi gravado (no dia em que foi estudado). */
async function flushNow(now: number, minMs: number): Promise<number> {
  const s = getTimer();
  if (!s) return 0;
  const u = unsavedStudy(s, now, await timerConfig());
  if (u.ms < minMs) return 0;
  const date = toISO(new Date(u.endedAt));
  // o tempo do mesmo cronômetro no mesmo dia vai somando numa linha só
  const rowId = await addOrExtendSession(
    s.rows?.[date],
    s.studyId,
    date,
    u.ms / 1000,
    s.mode,
    new Date(u.endedAt - u.ms).toISOString(),
  );
  const latest = getTimer();
  if (latest && latest.sessionStart === s.sessionStart)
    setTimer({
      ...latest,
      savedMs: (latest.savedMs ?? 0) + u.ms,
      rows: { ...(latest.rows ?? {}), [date]: rowId },
    });
  return u.ms;
}

/** Salva o estudo em andamento sem depender do "Stop" (ao sair do app, de tempos em tempos…). */
export const flushStudy = (now = Date.now(), minMs = 60_000) =>
  withTimerLock(() => flushNow(now, minMs));

async function settleNow(now: number, visible: boolean) {
  const first = getTimer();
  if (!first || first.mode !== 'pomodoro') return;
  const cfg = await timerConfig();
  const before = pomodoroOutcome(first, now, cfg, visible);
  // fim de um pomodoro (ou da pausa): grava o estudo antes de qualquer outra coisa
  if (before.newOnes > 0 || autoPauseIfDone(first, now, cfg) !== first) await flushNow(now, 1000);
  const s = getTimer();
  if (!s || s.mode !== 'pomodoro') return;
  const out = pomodoroOutcome(s, now, cfg, visible);
  let next: TimerState = s;

  if (out.newOnes > 0) {
    const settings = await db.settings.get(1);
    const coins = coinsPerPomodoro(settings);
    await db.transaction('rw', db.coins, async () => {
      const refs = new Set(
        (await db.coins.filter((c) => c.reason === 'pomodoro').toArray())
          .map((c) => c.ref)
          .filter((r): r is string => !!r),
      );
      const entries = pomodoroAwards(
        s.sessionStart,
        out.completed,
        s.awarded ?? 0,
        refs,
        coins,
        (k) => toISO(new Date(pomodoroEndTime(s, k, cfg) ?? now)),
      );
      if (entries.length) await db.coins.bulkAdd(entries);
    });
    next = { ...next, awarded: out.completed };
    if (out.playSound) playEndSound();
    if (out.cancelAlert) void cancelPomodoroAlert();
    if (visible && coins > 0) burst(coins * out.newOnes);
  }

  const paused = autoPauseIfDone(next, now, cfg);
  if (paused !== next && visible) navigator.vibrate?.(150);
  next = paused;
  if (next !== s) setTimer(next);
}

/**
 * Fecha os pomodoros: grava o estudo, credita as moedinhas (uma vez só por pomodoro), toca o
 * som se o fim foi agora com o app na tela, cancela a notificação e para o relógio no fim da pausa.
 */
export const settlePomodoro = (
  now = Date.now(),
  visible = document.visibilityState === 'visible',
) => withTimerLock(() => settleNow(now, visible));

// ---------- botões do cronômetro (sempre sobre o estado mais recente) ----------

export const startStudy = (studyId: number, mode: TimerMode) =>
  withTimerLock(async () => {
    const next = startTimer(studyId, mode, Date.now());
    setTimer(next);
    void syncPomodoroAlert(next);
  });

export const pauseStudy = () =>
  withTimerLock(async () => {
    const now = Date.now();
    await flushNow(now, 1000); // pausou: grava o que estudou até aqui
    const s = getTimer();
    if (!s) return;
    const next = pauseTimer(s, now, await timerConfig());
    setTimer(next);
    void syncPomodoroAlert(next);
  });

export const resumeStudy = () =>
  withTimerLock(async () => {
    const s = getTimer();
    if (!s) return;
    const cfg = await timerConfig();
    const now = Date.now();
    const next = timerView(s, now, cfg).waitingNext
      ? nextPomodoro(s, now, cfg)
      : resumeTimer(s, now);
    setTimer(next);
    void syncPomodoroAlert(next);
  });

/** Stop: grava o resto e encerra. Devolve os minutos estudados na sessão (null = curta demais). */
export const stopStudy = () =>
  withTimerLock(async (): Promise<number | null> => {
    const now = Date.now();
    await settleNow(now, document.visibilityState === 'visible');
    const s = getTimer();
    if (!s) return null;
    const cfg = await timerConfig();
    const total = timerView(s, now, cfg).studiedMs;
    if ((s.savedMs ?? 0) === 0 && total < 60_000) {
      setTimer(null);
      void cancelPomodoroAlert();
      return null;
    }
    await flushNow(now, 1);
    setTimer(null);
    void cancelPomodoroAlert();
    return Math.round(total / 60_000);
  });

// ---------- notificação de fim (agendada no Worker) ----------

async function canNotify() {
  if (!API_URL) return null;
  const s = await db.settings.get(1);
  if (!s?.accessCode || !s.notifications) return null;
  return s;
}

/** Agenda no Worker a notificação do fim do estudo em andamento (ou cancela, se não está estudando). */
export async function syncPomodoroAlert(s: TimerState | null = getTimer(), now = Date.now()) {
  const settings = await canNotify();
  if (!settings) return;
  const end = s ? currentWorkEnd(s, now, await timerConfig()) : null;
  if (end == null) return void cancelPomodoroAlert();
  await api('/api/pomodoro', 'PUT', {
    deviceId: settings.deviceId,
    endsAt: Math.round(end),
    studyId: s!.studyId,
    coins: coinsPerPomodoro(settings),
  });
}

export async function cancelPomodoroAlert() {
  const settings = await canNotify();
  if (!settings) return;
  await api('/api/pomodoro', 'DELETE', { deviceId: settings.deviceId });
}

export { pomodoroRef };
