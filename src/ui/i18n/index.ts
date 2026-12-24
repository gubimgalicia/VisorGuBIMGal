// The catalogues and runtime live in src/shared/i18n, so domain, infrastructure, Workers, and
// standalone Node scripts can translate without depending on the UI layer or SolidJS.
// UI code imports from here, which binds a SolidJS signal so components react to locale changes.
import { createSignal } from 'solid-js';
import { bindLocaleSignal, getLocale, type LocaleId } from '../../shared/i18n/format';

const [localeSignal, setLocaleSignal] = createSignal<LocaleId>(getLocale());
bindLocaleSignal(localeSignal, setLocaleSignal);

export * from '../../shared/i18n';
