/** Opens a dialog with the cursor in its password field. */
export function focusPassword(event: Event) {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.querySelector("input")?.focus();
  }
}
