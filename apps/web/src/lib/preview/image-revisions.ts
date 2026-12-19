/**
 * Makes the HTML preview show the current version of an image whose address stays the same.
 *
 * A browser keeps showing the picture it once loaded for an address, for as long as the page is open
 * and whatever the server would answer now. So an image that may have changed gets a new address: its
 * own, with a revision in the query, which the server ignores.
 */

/** The query parameter that carries the revision. */
const REVISION_PARAMETER = 'revision';

/**
 * Answers which revision of an image is current.
 *
 * @param path - The image's project-relative path.
 * @returns The revision, or undefined while the image has not changed since the page was opened.
 */
export type ImageRevisionOf = (path: string) => number | undefined;

/**
 * Points every project image under `root` at its current revision. Images from anywhere else, and
 * images that have not changed, keep the address they have.
 *
 * @param root - The rendered document, on screen or about to be.
 * @param imagesDirectory - The address the project's images are served under.
 * @param revisionOf - Answers which revision of an image is current.
 */
export function showCurrentImages(root: ParentNode, imagesDirectory: string, revisionOf: ImageRevisionOf): void {
  const served = new URL(`${imagesDirectory}/`, document.baseURI);
  for (const image of root.querySelectorAll('img[src]')) {
    const source = image.getAttribute('src') ?? '';
    if (!URL.canParse(source, document.baseURI)) continue;
    const address = new URL(source, document.baseURI);
    if (address.origin !== served.origin || !address.pathname.startsWith(served.pathname)) continue;
    const revision = revisionOf(decodePath(address.pathname.slice(served.pathname.length)));
    if (revision === undefined) continue;
    address.searchParams.set(REVISION_PARAMETER, String(revision));
    // Setting the same address again would load the image once more.
    if (address.href !== source) image.setAttribute('src', address.href);
  }
}

/** Undoes the percent-encoding of a URL path; a malformed one is left as it is. */
function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
