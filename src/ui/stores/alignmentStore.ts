import { createStore } from './createStore';
import {
  parseLandXml,
  type AlignmentWarning,
  type HorizontalAlignment
} from '../../domain/alignment/landXml';

export interface LoadedAlignmentEntry {
  id: string;
  fileName: string;
  alignment: HorizontalAlignment;
  visible: boolean;
  warnings: AlignmentWarning[];
}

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
