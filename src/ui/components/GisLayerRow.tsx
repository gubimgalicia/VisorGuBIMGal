import { createSignal, createUniqueId, Show, type Component, type JSX } from 'solid-js';
import type { GisLayer } from '../../domain/gis/gisLayers';
import { getIntlLocale, getLocale, t } from '../i18n';
import { Info } from './icons';

interface GisLayerRowProps {
  layer: GisLayer;
  /** Radio buttons with the same name exclude each other; without one it is a checkbox. */
  radioName?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: JSX.Element;
}

/** A layer that can be chosen, with a button for its credits. */
export const GisLayerRow: Component<GisLayerRowProps> = (props) => {
  const [creditOpen, setCreditOpen] = createSignal(false);
  const creditId = createUniqueId();
  const place = () => {
    getLocale();
    const { country } = props.layer;
    return country
      ? new Intl.DisplayNames([getIntlLocale()], { type: 'region' }).of(country)
      : t('gisLayers.worldwide');
  };

  return (
    <div class="gis-layer-row" data-layer={props.layer.id}>
      <div class="gis-layer-line">
        <label class="gis-layer-name">
          <input
            type={props.radioName ? 'radio' : 'checkbox'}
            name={props.radioName}
            checked={props.checked}
            onChange={(e) => props.onChange(e.currentTarget.checked)}
          />
          <span>
            {props.layer.name} <small>{place()}</small>
          </span>
        </label>
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          title={t('gisLayers.credits')}
          aria-label={t('gisLayers.creditsOf', { name: props.layer.name })}
          aria-expanded={creditOpen()}
          aria-controls={creditId}
          onClick={() => setCreditOpen((open) => !open)}
        >
          <Info size={14} />
        </button>
      </div>
      <div id={creditId} class="gis-layer-credit" hidden={!creditOpen()}>
        {props.layer.credit}.{' '}
        <a href={props.layer.terms} target="_blank" rel="noreferrer">
          {t('gisLayers.terms')}
        </a>
      </div>
      <Show when={props.checked}>{props.children}</Show>
    </div>
  );
};
