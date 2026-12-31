/** On Tab, the focus goes round inside the dialog and not to what is behind it. */
export function keepFocusInside(event: KeyboardEvent, dialog: HTMLElement): void {
  const stops = [...dialog.querySelectorAll<HTMLElement>('button, input, select, [tabindex="0"]')].filter(
    (el) => !el.hasAttribute('disabled') && el.tabIndex >= 0 && el.offsetParent !== null
  );
  const end = event.shiftKey ? stops[0] : stops.at(-1);
  const at = document.activeElement;
  if (at !== end && at !== dialog && dialog.contains(at)) return;
  event.preventDefault();
  (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
}
