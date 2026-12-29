import { createStore } from './createStore';
import type { IfcAlignmentData } from '../../domain/kernel/KernelPort';
import type { CoordinateReference, ModelId } from '../../domain/models/ModelRecord';
import { convertIfcAlignments } from '../../domain/alignment/ifcAlignment';
import {
  parseLandXml,
  type AlignmentWarning
} from '../../domain/alignment/landXml';

export type { AlignmentSource, LoadedAlignmentEntry } from '../../domain/alignment/loadedAlignment';
import type { LoadedAlignmentEntry } from '../../domain/alignment/loadedAlignment';

export interface AlignmentStoreState {
  entries: LoadedAlignmentEntry[];
  activeId: string | null;
  lastError: string | null;
}

function initialAlignmentStoreState(): AlignmentStoreState {
  return {
    entries: [],
    activeId: null,
    lastError: null
  };
}

let alignmentSeq = 0;

/**
 * Project-wide LandXML alignment store (L1).
 * Shared across the header/drop importer, Models & Alignments list, 3D axis overlay,
 * GIS Leaflet polyline layer, ClashPanel (F1-F5), and SectionDxfPanel (L2).
 */
export function createAlignmentStore() {
  const store = createStore<AlignmentStoreState>(initialAlignmentStoreState);

  return {
    ...store,

    loadLandXmlText(
      fileName: string,
      xmlText: string
    ): { added: LoadedAlignmentEntry[]; warnings: AlignmentWarning[]; error: string | null } {
      try {
        const doc = parseLandXml(xmlText);
        if (doc.alignments.length === 0) {
          const msg = `No alignments found in ${fileName}`;
          store.setState({ lastError: msg });
          return { added: [], warnings: doc.warnings, error: msg };
        }
        const added: LoadedAlignmentEntry[] = doc.alignments.map((alignment) => ({
          id: `align-${++alignmentSeq}-${Date.now().toString(36)}`,
          fileName,
          alignment,
          visible: true,
          source: 'landxml',
          warnings: doc.warnings.filter(
            (w) => !w.alignmentName || w.alignmentName === alignment.name
          )
        }));
        store.setState((prev) => ({
          entries: [...prev.entries, ...added],
          activeId: added[0].id,
          lastError: null
        }));
        return { added, warnings: doc.warnings, error: null };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        store.setState({ lastError: msg });
        return { added: [], warnings: [], error: msg };
      }
    },

    registerIfcAlignments(
      modelId: ModelId,
      fileName: string,
      rawAlignments: readonly IfcAlignmentData[],
      coordinateReference?: CoordinateReference
    ): { added: LoadedAlignmentEntry[]; warnings: AlignmentWarning[] } {
      const converted = convertIfcAlignments(rawAlignments, coordinateReference);
      const added: LoadedAlignmentEntry[] = converted.alignments.map((alignment, idx) => ({
        id: `align-ifc-${++alignmentSeq}-${Date.now().toString(36)}`,
        fileName,
        alignment,
        visible: true,
        source: 'ifc',
        modelId,
        expressId: converted.expressIds[idx],
        warnings: converted.warnings.filter(
          (w) => !w.alignmentName || w.alignmentName === alignment.name
        )
      }));
      store.setState((prev) => {
        const remaining = prev.entries.filter((e) => e.modelId !== modelId);
        const entries = [...remaining, ...added];
        const prevActiveStillExists =
          prev.activeId !== null && remaining.some((e) => e.id === prev.activeId);
        const activeId = prevActiveStillExists
          ? prev.activeId
          : (added[0]?.id ?? entries[0]?.id ?? null);
        return {
          ...prev,
          entries,
          activeId
        };
      });
      return { added, warnings: converted.warnings };
    },

    forgetModel(modelId: ModelId): void {
      store.setState((prev) => {
        const entries = prev.entries.filter((e) => e.modelId !== modelId);
        if (entries.length === prev.entries.length) return prev;
        const activeStillExists =
          prev.activeId !== null && entries.some((e) => e.id === prev.activeId);
        return {
          ...prev,
          entries,
          activeId: activeStillExists ? prev.activeId : (entries[0]?.id ?? null)
        };
      });
    },

    /** Puts back the LandXML alignments of a saved session, before its models bring their own. */
    restore(saved: readonly LoadedAlignmentEntry[], activeId: string | null): void {
      store.setState((prev) => ({
        ...prev,
        entries: [...saved, ...prev.entries],
        activeId: saved.some((e) => e.id === activeId) ? activeId : prev.activeId
      }));
    },

    /** A model's own alignments get a new id each time it opens, so they go by element. */
    restoreIfcState(
      saved: readonly { modelId: ModelId; expressId: number; visible: boolean; active: boolean }[]
    ): void {
      if (saved.length === 0) return;
      store.setState((prev) => {
        const stateOf = (e: LoadedAlignmentEntry) =>
          saved.find((s) => s.modelId === e.modelId && s.expressId === e.expressId);
        return {
          ...prev,
          entries: prev.entries.map((e) => ({ ...e, visible: stateOf(e)?.visible ?? e.visible })),
          activeId: prev.entries.find((e) => stateOf(e)?.active)?.id ?? prev.activeId
        };
      });
    },

    setActiveId(activeId: string | null): void {
      if (store.getState().activeId === activeId) return;
      store.setState({ activeId });
    },

    toggleVisibility(id: string): void {
      store.setState((prev) => ({
        ...prev,
        entries: prev.entries.map((e) => (e.id === id ? { ...e, visible: !e.visible } : e))
      }));
    },

    removeAlignment(id: string): void {
      store.setState((prev) => {
        const entries = prev.entries.filter((e) => e.id !== id);
        const activeId =
          prev.activeId === id ? (entries[0]?.id ?? null) : prev.activeId;
        return { ...prev, entries, activeId };
      });
    },

    clearError(): void {
      if (store.getState().lastError !== null) {
        store.setState({ lastError: null });
      }
    },

    clearAll(): void {
      store.reset();
    }
  };
}

export type AlignmentStore = ReturnType<typeof createAlignmentStore>;

export const alignmentStore = createAlignmentStore();
