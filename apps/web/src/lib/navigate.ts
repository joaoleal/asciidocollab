/**
 * Performs a full-page browser redirect. Used by flows that must leave the app entirely, such as
 * the guided OAuth connect flow sending the browser to a provider's authorize URL. Pulled out into
 * its own function, rather than assigning `location.href` inline, so a test can mock this module
 * instead of having to stub the browser's `Location` object, which does not allow redefining.
 *
 * @param url - The absolute URL to navigate the browser to.
 */
export function navigateTo(url: string): void {
  globalThis.location.href = url;
}

/**
 * Loads the present page anew, which brings the newest code from the server. A page whose code the
 * collaboration server no longer accepts has no other way back to editing. Here for the same reason as
 * {@link navigateTo}: a test mocks this module instead of the browser's `Location`.
 */
export function reloadPage(): void {
  globalThis.location.reload();
}
