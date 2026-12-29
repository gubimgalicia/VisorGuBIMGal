import { For, Show, type Component } from 'solid-js';
import type { GeoreferenceSettings, ModelRecord, PlacementStatus } from '../../domain/models/ModelRecord';
import { formatFixed, t } from '../i18n';

interface ModelGeoreferenceControlsProps {
  model: ModelRecord;
  /** Another open model is placed on the map, so one without georeference may not match it. */
  hasOthers: boolean;
  disabled: boolean;
  onChange: (settings: GeoreferenceSettings) => void;
}

/** The two the app can put on the map: see `Coordinates.ts`. */
const CRS_OPTIONS = [
  { id: 'EPSG:25829', zone: 29 },
  { id: 'EPSG:25830', zone: 30 }
];

function statusText(status: PlacementStatus | undefined, crs: string, hasOthers: boolean): string | null {
  switch (status) {
    case 'crs-mismatch':
      return t('models.geoCrsMismatch', { crs });
    case 'scale-mismatch':
      return t('models.geoScaleMismatch');
    case 'none':
      return hasOthers ? t('models.geoNone') : null;
    default:
      return null;
  }
}

/** What a model's card says about its place in the scene, and what the user can change of it. */
export const ModelGeoreferenceControls: Component<ModelGeoreferenceControlsProps> = (props) => {
  const geo = () => props.model.georeference;
  const reference = () => props.model.coordinateReference;
  const warning = () =>
    geo()?.asksCrs && !geo()?.settings.crsId
      ? t('models.geoAsksCrs')
      : statusText(
          geo()?.status,
          reference()?.crsId ?? reference()?.crsName ?? t('models.geoUnknownCrs'),
          props.hasOthers
        );
  const change = (patch: Partial<GeoreferenceSettings>) =>
    props.onChange({ ...geo()!.settings, ...patch });

  return (
    <Show when={props.model.status === 'ready' && geo()}>
      {(info) => (
        <div class="model-georeference" data-placement={info().status}>
          <Show when={warning()}>{(text) => <p class="model-georeference-warning">{text()}</p>}</Show>
          <Show when={info().asksCrs}>
            <select
              aria-label={t('models.geoCrsLabel')}
              disabled={props.disabled}
              onChange={(e) => change({ crsId: e.currentTarget.value || undefined })}
            >
              <option value="" selected={!info().settings.crsId}>{t('models.geoCrsPick')}</option>
              <For each={CRS_OPTIONS}>
                {({ id, zone }) => (
                  <option value={id} selected={info().settings.crsId === id}>
                    {t('models.geoCrsOption', { id, zone })}
                  </option>
                )}
              </For>
            </select>
          </Show>
          <Show when={info().siteElevation}>
            {(elevation) => (
              <label>
                <input
                  type="checkbox"
                  data-testid="georeference-height"
                  disabled={props.disabled}
                  checked={info().settings.useSiteElevation ?? false}
                  onChange={(e) => change({ useSiteElevation: e.currentTarget.checked })}
                />
                <span>{t('models.geoSiteElevation', { height: formatFixed(elevation(), 2) })}</span>
              </label>
            )}
          </Show>
          <Show when={info().status !== 'none'}>
            <label title={t('models.geoPlaceTitle')}>
              <input
                type="checkbox"
                data-testid="georeference-enabled"
                disabled={props.disabled}
                checked={info().settings.enabled}
                onChange={(e) => change({ enabled: e.currentTarget.checked })}
              />
              <span>{t('models.geoPlace')}</span>
            </label>
          </Show>
        </div>
      )}
    </Show>
  );
};
