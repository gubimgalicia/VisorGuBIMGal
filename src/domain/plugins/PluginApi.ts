import type {
  ExternalFileSource,
  PickFileOptions,
  SaveFileOptions
} from '../files/FilePort';
import type { ElementDetails, SpatialTree } from '../kernel/KernelPort';
import type {
  ElementRef,
  ModelRecord,
  SelectedElementDetails
} from '../models/ModelRecord';
import type {
  XlsxColumnRow,
  XlsxTableResult,
  XlsxWorkbookMeta
} from '../spreadsheet/xlsxReader';
import type { XmlNode } from '../xml/xmlTree';
import type { ColorableElement, ColorSchemeResult } from '../../ui/viewer/colorByProperty';
import type { DisplayTarget } from '../../ui/viewer/displayRule';

/** Scoped key-value storage isolated per plugin id. */
export interface PluginStorage {
  get<T = unknown>(key: string): T | null;
  set(key: string, value: unknown): void;
  remove(key: string): void;
}

/** Zero-dependency core utilities exposed to plugins so they stay lightweight. */
export interface PluginUtils {
  readZip(bytes: Uint8Array): Promise<Map<string, Uint8Array>>;
  parseXml(xml: string): XmlNode;
  listWorkbookSheets(bytes: Uint8Array): Promise<XlsxWorkbookMeta>;
  readXlsxRowsByColumnLetters(
    bytes: Uint8Array,
    options?: { sheetName?: string; startRow?: number }
  ): Promise<{ sheetName: string; rows: XlsxColumnRow[]; externalUrls: string[] }>;
  readXlsxTable(
    bytes: Uint8Array,
    options?: { sheetName?: string; headerRow?: number }
  ): Promise<XlsxTableResult>;
  excelSerialToIsoDate(raw: unknown): string | null;
  hexToRgbaU32(hex: string): number;
  extractSpatialElements(
    modelId: string,
    modelName: string,
    root: SpatialTree | undefined
  ): ColorableElement[];
}

/** Runtime context passed to every registered VisorGuBIMGal plugin. */
export interface PluginContext {
  readonly pluginId: string;
  getModels(): ModelRecord[];
  getSpatialTrees(): Record<string, SpatialTree>;
  subscribeModels(listener: (models: ModelRecord[], trees: Record<string, SpatialTree>) => void): () => void;
  getSelectedElement(): SelectedElementDetails | null;
  subscribeSelection(listener: (element: SelectedElementDetails | null) => void): () => void;
  getElementDetails(ref: ElementRef): Promise<ElementDetails | null>;
  selectElement(ref: ElementRef, zoom?: boolean): Promise<void>;
  applyColorScheme(scheme: ColorSchemeResult): void;
  clearColorScheme(): void;
  isolate(target: DisplayTarget): void;
  hide(target: DisplayTarget): void;
  setStatusMessage(text: string): void;
  /** Signals the Properties panel to re-run `augmentElement` for the current selection. */
  notifyPropertiesChanged(): void;
  canFetchExternalFile(): boolean;
  pickFile(options?: PickFileOptions): Promise<ExternalFileSource | null>;
  fetchExternalFile(
    source: string,
    options?: { allowedExtensions?: readonly string[] }
  ): Promise<ExternalFileSource | null>;
  saveFile(options: SaveFileOptions): Promise<boolean>;
  readonly storage: PluginStorage;
  readonly utils: PluginUtils;
}

/** Optional right-drawer panel contributed by a plugin. */
export interface PluginPanelSpec {
  tabLabel: string;
  /**
   * Mounts the plugin UI into `container` (plain DOM or any framework).
   * Return an optional cleanup function invoked when unmounted.
   */
  mount(container: HTMLElement, ctx: PluginContext): (() => void) | void;
}

/** Public contract for external or local VisorGuBIMGal plugins. */
export interface VisorPlugin {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly panel?: PluginPanelSpec;
  /** Optional lifecycle hook invoked once when the plugin is activated. */
  activate?(ctx: PluginContext): (() => void) | void;
  /** Optional hook to enrich the selected element shown in the Properties panel. */
  augmentElement?(
    element: SelectedElementDetails,
    ctx: PluginContext
  ): SelectedElementDetails;
}

/** Entry inside a runtime drop-in `plugins/manifest.json` file. */
export interface PluginManifestEntry {
  entry: string;
  enabled?: boolean;
}

export interface PluginManifestFile {
  plugins: PluginManifestEntry[];
}
