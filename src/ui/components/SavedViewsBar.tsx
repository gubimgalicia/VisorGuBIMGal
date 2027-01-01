import { createSignal, For, Show, type Component } from 'solid-js';
import { AlertTriangle, BookmarkPlus, X } from './icons';
import type { SavedView } from '../viewer/savedViews';
import { t } from '../i18n';

interface SavedViewsBarProps {
  views: readonly SavedView[];
  nextIndex: number;
  /** The browser could not keep them. */
  notSaved: boolean;
  onSave: (name: string) => void;
  onApply: (view: SavedView) => void;
  onDelete: (id: string) => void;
}

export const SavedViewsBar: Component<SavedViewsBarProps> = (props) => {
  const [name, setName] = createSignal('');

  const handleSave = () => {
    props.onSave(name());
    setName('');
  };

  return (
    <div class="saved-views-bar">
      <div class="display-bar-row">
        <span class="display-bar-label">{t('savedViews.label')}</span>
        <input
          type="text"
          class="select saved-view-name"
          placeholder={t('savedViews.defaultName', { index: props.nextIndex })}
          value={name()}
          onInput={(event) => setName(event.currentTarget.value)}
          onChange={(event) => setName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              handleSave();
            }
          }}
          title={t('savedViews.nameTitle')}
        />
        <button
          type="button"
          class="btn btn-ghost btn-icon saved-view-add"
          onClick={handleSave}
          title={t('savedViews.saveTitle')}
        >
          <BookmarkPlus size={14} />
        </button>
      </div>

      <Show when={props.notSaved}>
        <p class="session-not-saved" role="status" data-testid="views-not-saved">
          <AlertTriangle size={14} />
          <span>{t('savedViews.notSaved')}</span>
        </p>
      </Show>

      <Show when={props.views.length > 0}>
        <ul class="saved-views-list">
          <For each={props.views}>
            {(view) => (
              <li class="saved-view-item" data-id={view.id}>
                <button
                  type="button"
                  class="saved-view-apply"
                  onClick={() => props.onApply(view)}
                  title={t('savedViews.applyTitle', { name: view.name })}
                >
                  {view.name}
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-icon saved-view-delete"
                  onClick={() => props.onDelete(view.id)}
                  title={t('savedViews.deleteTitle', { name: view.name })}
                >
                  <X size={12} />
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
};
