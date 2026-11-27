import type { PlanDay, Session, Study } from '../db/types';
import type { ISODate } from '../lib/dates';
import { STUDIED_SEC } from './study';

/**
 * Recuperação de dias estudados que não foram gravados (o tempo só era salvo no "Stop").
 * Para cada data, completa até 30 min (somando todos os estudos) com tempo manual, no estudo
 * que tinha tarefa naquele dia (ou no estudo ativo mais recente). Dias que já têm 30 min ficam
 * como estão.
 */
export function backfillPlan(
  dates: ISODate[],
  sessions: Pick<Session, 'date' | 'durationSec'>[],
  studies: Pick<Study, 'id' | 'archived' | 'createdAt'>[],
  days: Pick<PlanDay, 'studyId' | 'date'>[],
): { date: ISODate; studyId: number; seconds: number }[] {
  const active = studies.filter((s) => !s.archived && s.id != null);
  const pool = active.length ? active : studies.filter((s) => s.id != null);
  if (!pool.length) return [];
  const newest = [...pool].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const ids = new Set(pool.map((s) => s.id));
  const out: { date: ISODate; studyId: number; seconds: number }[] = [];
  for (const date of dates) {
    const have = sessions.filter((s) => s.date === date).reduce((n, s) => n + s.durationSec, 0);
    if (have >= STUDIED_SEC) continue;
    const planned = days.find((d) => d.date === date && ids.has(d.studyId));
    out.push({ date, studyId: planned?.studyId ?? newest.id!, seconds: STUDIED_SEC - have });
  }
  return out;
}
