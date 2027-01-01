import { Show, type Component } from 'solid-js';
import {
  Bookmark,
  Eye,
  Map as MapIcon,
  Palette,
  Ruler,
  Scissors,
  X
} from './icons';
import type { ElementRef, ModelBounds } from '../../domain/models/ModelRecord';
import type { ColorOverrideKind } from '../stores/displayStore';
import type { DockToolId } from '../stores/workspaceStore';
import type { ColorByMode, ColorLegendItem } from '../viewer/colorByProperty';
import type { CsvExportOptions } from '../viewer/csvExport';
import type { ClassCount, DisplayRule, DisplayTarget } from '../viewer/displayRule';
import type { MeasureController } from '../viewer/MeasureController';
import type { SavedView } from '../viewer/savedViews';
import type { SectionState } from '../viewer/section';
import { t } from '../i18n';
import { ColorByBar } from './ColorByBar';
import { DisplayBar } from './DisplayBar';
import { MeasureBar } from './MeasureBar';
import { SavedViewsBar } from './SavedViewsBar';
import { SectionBar } from './SectionBar';
import styles from './BottomDock.module.css';

export interface BottomDockProps {
  activeTool: DockToolId;
  onToggleTool: (tool: Exclude<DockToolId, null>) => void;
  onCloseTool: () => void;

  // DisplayBar
  classes: ClassCount[];
  displayRule: DisplayRule;
  selectedRef: ElementRef | null;
  onIsolate: (target: DisplayTarget) => void;
  onHide: (target: DisplayTarget) => void;
  onToggleGhost: () => void;
  onShowAll: () => void;
  onExportGlb: () => void;
  onCancelGlb: () => void;
  isExportingGlb: boolean;
  glbProgress: { completed: number; total: number } | null;
  showMinimap: boolean;
  onToggleMinimap: () => void;

  // SectionBar
  section: SectionState;
  bounds: ModelBounds | null;
  onChangeSection: (next: SectionState) => void;
  isPickingFace: boolean;
  onTogglePickFace: (active?: boolean) => void;

  // MeasureBar
  measure: MeasureController;
  onExportCsv: (options: CsvExportOptions) => void;
  onExportCoordinates: () => void;
  isExportingCsv: boolean;
  csvLabelProperties: readonly string[];

  // ColorByBar
  colorByMode: ColorByMode;
  colorByPropName: string;
  availableColorProps: readonly string[];
  colorLegend: readonly ColorLegendItem[];
  colorOverrideMode: ColorOverrideKind | null;
  onChangeColorByMode: (mode: ColorByMode) => void;
  onChangeColorPropName: (name: string) => void;

  // SavedViewsBar
  savedViews: readonly SavedView[];
  savedViewsNotSaved: boolean;
  nextSavedViewIndex: number;
  onSaveView: (name: string) => void;
  onApplyView: (view: SavedView) => void;
  onDeleteView: (id: string) => void;
}

export const BottomDock: Component<BottomDockProps> = (props) => {
  const hasDisplayFilter = () =>
    props.displayRule.isolate !== null ||
    props.displayRule.hidden.length > 0 ||
    props.displayRule.ghost;
  const hasSectionActive = () => props.section.mode !== 'off' || props.isPickingFace;
  const hasColorActive = () => props.colorByMode !== 'none' || props.colorOverrideMode !== null;

  const popoverTitle = () => {
    switch (props.activeTool) {
      case 'display':
        return t('display.scene3dLabel');
      case 'section':
        return t('section.title');
      case 'measure':
        return t('measure.label');
      case 'color':
        return t('colorBy.label');
      case 'views':
        return t('savedViews.label');
      default:
        return '';
    }
  };

  return (
    <div class={`viewport-tools ${styles.dockWrapper}`} data-testid="viewport-tools">
      <Show when={props.activeTool !== null}>
        <div
          class={styles.popover}
          data-testid="dock-popover"
          data-tool={props.activeTool ?? undefined}
          role="dialog"
          aria-label={popoverTitle()}
        >
          <div class={styles.popoverHeader}>
            <span>{popoverTitle()}</span>
            <button
              type="button"
              class="btn btn-ghost btn-icon"
              style={{ width: '22px', height: '22px', padding: 0 }}
              onClick={() => props.onCloseTool()}
              title={t('common.close')}
              aria-label={t('common.close')}
            >
              <X size={13} />
            </button>
          </div>
          <div class={styles.popoverBody}>
            <Show when={props.activeTool === 'display'}>
              <DisplayBar
                classes={props.classes}
                rule={props.displayRule}
                selectedRef={props.selectedRef}
                onIsolate={props.onIsolate}
                onHide={props.onHide}
                onToggleGhost={props.onToggleGhost}
                onShowAll={props.onShowAll}
                onExportGlb={props.onExportGlb}
                onCancelGlb={props.onCancelGlb}
                isExportingGlb={props.isExportingGlb}
                glbProgress={props.glbProgress}
                showMinimap={props.showMinimap}
                onToggleMinimap={props.onToggleMinimap}
              />
            </Show>
            <Show when={props.activeTool === 'section'}>
              <SectionBar
                section={props.section}
                bounds={props.bounds}
                onChange={props.onChangeSection}
                isPickingFace={props.isPickingFace}
                onTogglePickFace={props.onTogglePickFace}
              />
            </Show>
            <Show when={props.activeTool === 'measure'}>
              <MeasureBar
                controller={props.measure}
                onExportCsv={props.onExportCsv}
                onExportCoordinates={props.onExportCoordinates}
                isExportingCsv={props.isExportingCsv}
                availableProperties={props.csvLabelProperties}
              />
            </Show>
            <Show when={props.activeTool === 'color'}>
              <ColorByBar
                mode={props.colorByMode}
                propertyName={props.colorByPropName}
                availableProperties={props.availableColorProps}
                legend={props.colorLegend}
                compareActive={props.colorOverrideMode === 'compare'}
                overrideMode={props.colorOverrideMode}
                onChangeMode={props.onChangeColorByMode}
                onChangePropertyName={props.onChangeColorPropName}
              />
            </Show>
            <Show when={props.activeTool === 'views'}>
              <SavedViewsBar
                views={props.savedViews}
                notSaved={props.savedViewsNotSaved}
                nextIndex={props.nextSavedViewIndex}
                onSave={props.onSaveView}
                onApply={props.onApplyView}
                onDelete={props.onDeleteView}
              />
            </Show>
          </div>
        </div>
      </Show>

      <nav class={styles.dockBar} data-testid="bottom-dock" aria-label={t('display.scene3dLabel')}>
        <button
          type="button"
          class={`${styles.dockBtn} ${props.activeTool === 'display' ? styles.dockBtnActive : ''}`}
          data-testid="dock-display"
          aria-expanded={props.activeTool === 'display'}
          onClick={() => props.onToggleTool('display')}
          title={t('display.scene3dLabel')}
        >
          <Eye size={14} />
          <span class={styles.dockLabel}>{t('display.scene3dLabel')}</span>
          <Show when={hasDisplayFilter()}>
            <span class={styles.indicatorDot} />
          </Show>
        </button>

        <button
          type="button"
          class={`${styles.dockBtn} ${props.activeTool === 'section' ? styles.dockBtnActive : ''}`}
          data-testid="dock-section"
          aria-expanded={props.activeTool === 'section'}
          onClick={() => props.onToggleTool('section')}
          title={t('section.title')}
        >
          <Scissors size={14} />
          <span class={styles.dockLabel}>{t('section.title')}</span>
          <Show when={hasSectionActive()}>
            <span class={styles.indicatorDot} />
          </Show>
        </button>

        <button
          type="button"
          class={`${styles.dockBtn} ${props.activeTool === 'measure' ? styles.dockBtnActive : ''}`}
          data-testid="dock-measure"
          aria-expanded={props.activeTool === 'measure'}
          onClick={() => props.onToggleTool('measure')}
          title={t('measure.label')}
        >
          <Ruler size={14} />
          <span class={styles.dockLabel}>{t('measure.label')}</span>
        </button>

        <button
          type="button"
          class={`${styles.dockBtn} ${props.activeTool === 'color' ? styles.dockBtnActive : ''}`}
          data-testid="dock-color"
          aria-expanded={props.activeTool === 'color'}
          onClick={() => props.onToggleTool('color')}
          title={t('colorBy.label')}
        >
          <Palette size={14} />
          <span class={styles.dockLabel}>{t('colorBy.label')}</span>
          <Show when={hasColorActive()}>
            <span class={styles.indicatorDot} />
          </Show>
        </button>

        <button
          type="button"
          class={`${styles.dockBtn} ${props.activeTool === 'views' ? styles.dockBtnActive : ''}`}
          data-testid="dock-views"
          aria-expanded={props.activeTool === 'views'}
          onClick={() => props.onToggleTool('views')}
          title={t('savedViews.label')}
        >
          <Bookmark size={14} />
          <span class={styles.dockLabel}>{t('savedViews.label')}</span>
          <Show when={props.savedViews.length > 0}>
            <span class={styles.badgeCount}>{props.savedViews.length}</span>
          </Show>
        </button>

        <div class={styles.dockSeparator} />

        <button
          type="button"
          class={`${styles.dockBtn} minimap-toggle-btn ${props.showMinimap ? `${styles.dockBtnActive} active` : ''}`}
          data-testid="dock-minimap"
          aria-pressed={props.showMinimap}
          onClick={() => props.onToggleMinimap()}
          title={t('display.minimapTitle')}
        >
          <MapIcon size={14} />
        </button>
      </nav>
    </div>
  );
};
