import type { LoadedAlignmentEntry } from '../alignment/loadedAlignment';
import type { ColorByMode, DisplayRule } from '../display/displayTypes';
import type { CameraPose } from '../kernel/RendererPort';
import type { Measurement } from '../measure/measurement';
import type { CoordinateReference, ElementRef, GeoreferenceSettings, ModelId, ModelRecord } from '../models/ModelRecord';
import type { SectionState } from '../section/sectionTypes';

/** What a reload needs to list a model and open it again. The rest comes from its file. */
export interface PersistedModel {
  id: ModelId;
  fileName: string;
  fileSize: number;
  visible: boolean;
  settings?: GeoreferenceSettings;
  /** Desktop: the shell opens the file by this id. On the web its bytes are kept instead. */
  grantId?: string;
}

/** The open models and the state of the viewer, as a reload puts them back: docs/18. */
export interface PersistedScene {
  /** The model link the page was opened with. */
  url: string | null;
  models: PersistedModel[];
  /** The scene's coordinates, whose reference model may have been closed since. */
  reference?: CoordinateReference;
  camera: CameraPose | null;
  displayRule: DisplayRule;
  colorByMode: ColorByMode;
  colorByPropName: string;
  section: SectionState;
  selectedRef: ElementRef | null;
  measurements: Measurement[];
  schedule4dEnabled: boolean;
  /** Those of LandXML files, whole; a model's own come with it, and only their state is kept. */
  alignments: LoadedAlignmentEntry[];
  ifcAlignments: { modelId: ModelId; expressId: number; visible: boolean; active: boolean }[];
  activeAlignmentId: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumbers = (v: unknown, length: number): boolean =>
  Array.isArray(v) && v.length === length && v.every((n) => Number.isFinite(n));

const isModel = (v: unknown): v is PersistedModel =>
  isRecord(v) &&
  typeof v.id === 'string' &&
  typeof v.fileName === 'string' &&
  typeof v.fileSize === 'number' &&
  typeof v.visible === 'boolean' &&
  (v.settings === undefined || (isRecord(v.settings) && typeof v.settings.enabled === 'boolean')) &&
  (v.grantId === undefined || typeof v.grantId === 'string');

const isCamera = (v: unknown): v is CameraPose =>
  isRecord(v) &&
  isNumbers(v.target, 3) &&
  [v.distance, v.azimuth, v.elevation].every((n) => Number.isFinite(n));

const isRule = (v: unknown): v is DisplayRule =>
  isRecord(v) && Array.isArray(v.hidden) && (v.isolate === null || isRecord(v.isolate)) && typeof v.ghost === 'boolean';

const isRef = (v: unknown): v is ElementRef =>
  isRecord(v) && typeof v.modelId === 'string' && typeof v.expressId === 'number';

const isMeasurement = (v: unknown): v is Measurement =>
  isRecord(v) &&
  typeof v.id === 'number' &&
  typeof v.kind === 'string' &&
  Array.isArray(v.points) &&
  v.points.every((p) => isNumbers(p, 3));

const isAlignment = (v: unknown): v is LoadedAlignmentEntry =>
  isRecord(v) && typeof v.id === 'string' && typeof v.visible === 'boolean' && isRecord(v.alignment) && Array.isArray(v.warnings);

const COLOR_MODES: readonly unknown[] = ['none', 'class', 'storey', 'material', 'property'] satisfies ColorByMode[];

const listOf = <T>(v: unknown, is: (item: unknown) => item is T): T[] => (Array.isArray(v) ? v.filter(is) : []);

/** The scene as it was saved, without whatever part of it does not read; null when it has no models list. */
export function sanitizeScene(data: unknown): PersistedScene | null {
  if (!isRecord(data) || !Array.isArray(data.models) || !isRule(data.displayRule) || !isRecord(data.section)) {
    return null;
  }
  const reference = data.reference;
  return {
    url: typeof data.url === 'string' ? data.url : null,
    models: listOf(data.models, isModel),
    ...(isRecord(reference) && isNumbers(reference.localToMap, 16)
      ? { reference: reference as unknown as CoordinateReference }
      : {}),
    camera: isCamera(data.camera) ? data.camera : null,
    displayRule: data.displayRule,
    colorByMode: COLOR_MODES.includes(data.colorByMode) ? (data.colorByMode as ColorByMode) : 'none',
    colorByPropName: typeof data.colorByPropName === 'string' ? data.colorByPropName : 'Name',
    section: data.section as unknown as SectionState,
    selectedRef: isRef(data.selectedRef) ? data.selectedRef : null,
    measurements: listOf(data.measurements, isMeasurement),
    schedule4dEnabled: data.schedule4dEnabled === true,
    alignments: listOf(data.alignments, isAlignment),
    ifcAlignments: listOf(
      data.ifcAlignments,
      (v): v is PersistedScene['ifcAlignments'][number] => isRef(v) && typeof (v as { visible?: unknown }).visible === 'boolean'
    ),
    activeAlignmentId: typeof data.activeAlignmentId === 'string' ? data.activeAlignmentId : null
  };
}

/** The model's card while it waits to be opened again. */
export const queuedRecord = (model: PersistedModel): ModelRecord => ({
  id: model.id,
  fileName: model.fileName,
  fileSize: model.fileSize,
  status: 'queued',
  visible: model.visible,
  units: 'unknown',
  elementCount: 0,
  meshCount: 0,
  ...(model.settings ? { georeference: { settings: model.settings, status: 'none', asksCrs: false } } : {})
});
