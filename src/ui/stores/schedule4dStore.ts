import { t } from '../i18n';
import { createStore } from './createStore';
import {
  resolveScheduleDates,
  todayIsoUtc
} from '../../domain/schedule4d/schedule';
import {
  isValidIsoDate,
  type ConstructionSchedule,
  type ScheduleStep,
  type StepMatchesMap
} from '../../domain/schedule4d/types';

export type Unscheduled4dMode = 'show' | 'ghost' | 'hide';

export interface Schedule4dState {
  schedule: ConstructionSchedule | null;
  activeDate: string;
  /** When true, 4D visual states override 3D element display & colors. */
  enabled: boolean;
  ghostPending: boolean;
  colorCompletedOriginal: boolean;
  unscheduledMode: Unscheduled4dMode;
  /** Transient resolved element matches for the active schedule (not persisted to IndexedDB). */
  stepMatches: StepMatchesMap;
  matchesVersion: number;
}

function initialSchedule4dState(): Schedule4dState {
  return {
    schedule: null,
    activeDate: todayIsoUtc(),
    enabled: false,
    ghostPending: true,
    colorCompletedOriginal: false,
    unscheduledMode: 'ghost',
    stepMatches: {},
    matchesVersion: 0
  };
}

/**
 * Persistent 4D construction schedule store (S4D).
 * Persisted to IndexedDB via P1 `sessionSync.ts`, drives live 3D 4D visualization
 * and date-based clash detection filtering in `ClashPanel`.
 */
export function createSchedule4dStore() {
  const store = createStore<Schedule4dState>(initialSchedule4dState);

  return {
    ...store,

    setSchedule(raw: ConstructionSchedule | null, options?: { enable?: boolean }): void {
      if (!raw) {
        store.setState({
          schedule: null,
          enabled: false,
          stepMatches: {},
          matchesVersion: store.getState().matchesVersion + 1
        });
        return;
      }
      const resolved = resolveScheduleDates(raw);
      store.setState((prev) => ({
        ...prev,
        schedule: resolved.schedule,
        activeDate: resolved.minDate,
        enabled: options?.enable ?? prev.enabled,
        stepMatches: {},
        matchesVersion: prev.matchesVersion + 1
      }));
    },

    upsertStep(step: ScheduleStep): void {
      const prev = store.getState();
      const base: ConstructionSchedule = prev.schedule ?? {
        version: '1.0',
        project_name: t('schedule4d.defaultProjectName'),
        start_date: step.start_date || todayIsoUtc(),
        steps: []
      };
      const exists = base.steps.some((s) => s.id === step.id);
      const nextSteps = exists
        ? base.steps.map((s) => (s.id === step.id ? { ...step } : s))
        : [...base.steps, { ...step }];
      const resolved = resolveScheduleDates({ ...base, steps: nextSteps });
      store.setState({
        schedule: resolved.schedule,
        activeDate: isValidIsoDate(prev.activeDate) ? prev.activeDate : resolved.minDate,
        stepMatches: {},
        matchesVersion: prev.matchesVersion + 1
      });
    },

    removeStep(stepId: string): void {
      const prev = store.getState();
      if (!prev.schedule) return;
      const remaining = prev.schedule.steps
        .filter((s) => s.id !== stepId)
        .map((s) => ({
          ...s,
          depends_on: s.depends_on.filter((d) => d !== stepId)
        }));
      const resolved = resolveScheduleDates({ ...prev.schedule, steps: remaining });
      store.setState({
        schedule: resolved.schedule,
        stepMatches: {},
        matchesVersion: prev.matchesVersion + 1
      });
    },

    setActiveDate(dateIso: string): void {
      if (!isValidIsoDate(dateIso)) return;
      if (store.getState().activeDate === dateIso) return;
      store.setState({ activeDate: dateIso });
    },

    setEnabled(enabled: boolean): void {
      if (store.getState().enabled === enabled) return;
      store.setState({ enabled });
    },

    setGhostPending(ghostPending: boolean): void {
      store.setState({ ghostPending });
    },

    setColorCompletedOriginal(colorCompletedOriginal: boolean): void {
      store.setState({ colorCompletedOriginal });
    },

    setUnscheduledMode(unscheduledMode: Unscheduled4dMode): void {
      store.setState({ unscheduledMode });
    },

    setStepMatches(stepMatches: StepMatchesMap): void {
      store.setState((prev) => ({
        ...prev,
        stepMatches,
        matchesVersion: prev.matchesVersion + 1
      }));
    },

    clearMatches(): void {
      store.setState((prev) => ({
        ...prev,
        stepMatches: {},
        matchesVersion: prev.matchesVersion + 1
      }));
    },

    hydrate(schedule: ConstructionSchedule | null, activeDate?: string): void {
      if (!schedule) {
        store.setState(initialSchedule4dState());
        return;
      }
      const resolved = resolveScheduleDates(schedule);
      store.setState((prev) => ({
        ...prev,
        schedule: resolved.schedule,
        activeDate: activeDate && isValidIsoDate(activeDate) ? activeDate : resolved.minDate,
        enabled: false,
        stepMatches: {},
        matchesVersion: prev.matchesVersion + 1
      }));
    },

    clearAll(): void {
      store.setState(initialSchedule4dState());
    }
  };
}

export type Schedule4dStore = ReturnType<typeof createSchedule4dStore>;
export const schedule4dStore = createSchedule4dStore();
