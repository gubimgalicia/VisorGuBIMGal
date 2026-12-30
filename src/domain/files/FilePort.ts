/** A file-like handle readable on demand without retaining bytes in memory. */
export interface OpenedFileSource {
  readonly name: string;
  readonly size: number;
  /** Desktop-only registered file token for direct native kernel opening (E8). */
  readonly nativeToken?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Filter options for picking a generic local file (spreadsheets, JSON, CSV, etc.). */
export interface PickFileOptions {
  title?: string;
  filterName?: string;
  extensions?: readonly string[];
}

/** An external file resolved from local disk, synced OneDrive folder, or cloud Office session. */
export interface ExternalFileSource extends OpenedFileSource {
  readonly sourceKind: 'local' | 'onedrive' | 'cloud_office';
  /**
   * Local files the user picked: an opaque id, kept across sessions, that `fetchExternalFile`
   * accepts to open the same file again. The page never learns the file's path.
   */
  readonly grantId?: string;
}

/** Parameters for saving a generated artifact (DXF, SVG, PDF, CSV, GLB, BCF). */
export interface SaveFileOptions {
  defaultName: string;
  content: string | Uint8Array;
  mimeType: string;
  /** Human-readable filter label for native save dialogs, e.g. 'Plano DXF'. */
  filterName?: string;
  /** Allowed file extensions without leading dot, e.g. ['dxf']. */
  extensions?: readonly string[];
}

/**
 * Host abstraction for opening and saving local files (E2).
 *
 * Chosen once in `src/infrastructure/composition.ts` so the rest of the application
 * never branches on web vs. desktop.
 */
export interface FilePort {
  /** True when the host opens files via a native OS dialog instead of a DOM `<input type="file">`. */
  readonly usesNativePicker: boolean;
  /**
   * Opens a native multi-select IFC file picker; returns the picked files in order, or an empty
   * list if cancelled or if the host uses DOM `<input multiple>`.
   */
  pickIfcFiles(): Promise<OpenedFileSource[]>;
  /** Saves text or binary output via browser download or native save dialog. Returns true if saved. */
  saveFile(options: SaveFileOptions): Promise<boolean>;
  /**
   * Opens again, by path, an IFC the user already gave the desktop shell (picked, double-clicked or
   * passed on the command line). Any other path gives null, as does the web.
   */
  openPath(filePath: string): Promise<OpenedFileSource | null>;
  /** Subscribes to OS file-open requests (double-click `.ifc`, second instance). Returns unsubscribe fn. */
  onExternalOpen(listener: (source: OpenedFileSource) => void): () => void;
  /** Drains any files passed when the application launched (e.g. `.ifc` double-click). */
  consumeInitialFiles(): Promise<OpenedFileSource[]>;
  /**
   * Desktop: remembers a file across sessions. Returns the `grantId` that `fetchExternalFile`
   * opens it by, or null when it cannot.
   */
  keepFile?(source: OpenedFileSource): Promise<string | null>;
  /** Picks a local file with custom filter via native OS dialog (desktop only; null on web). */
  pickFile?(options?: PickFileOptions): Promise<ExternalFileSource | null>;
  /**
   * Opens a file the user already picked with `pickFile` (by its `grantId`, or its exact path),
   * or an `https` OneDrive / SharePoint (Microsoft 365) workbook URL after the user allows it
   * (desktop only; null on web). Any other local path or URL is refused.
   */
  fetchExternalFile?(
    source: string,
    options?: { allowedExtensions?: readonly string[] }
  ): Promise<ExternalFileSource | null>;
}
