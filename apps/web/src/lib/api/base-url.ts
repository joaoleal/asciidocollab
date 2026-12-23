import { resolveApiOrigin } from './public-origin';

/**
 * The single source of truth for the API's base URL.
 *
 * This module is deliberately isomorphic — the same constant is correct in the
 * browser and during server rendering, because the two environments resolve the
 * expression differently:
 *
 *   Server (Node)  `INTERNAL_API_URL` is read at runtime and points straight at
 *                  the API container, so server rendering talks to it directly
 *                  over the internal network.
 *   Browser        Next compiles `process.env.INTERNAL_API_URL` against a shim
 *                  that only carries `NEXT_PUBLIC_*` values, so it yields
 *                  `undefined` and the public URL is used instead.
 *
 * That asymmetry is why the fallback order matters and must not be rearranged:
 * `NEXT_PUBLIC_API_URL` is inlined at BUILD time into both bundles, so it can
 * never point at an internal address, and `INTERNAL_API_URL` must therefore win
 * wherever it is actually defined. The production image is built with
 * `NEXT_PUBLIC_API_URL=same-origin`, which the browser resolves to the origin of
 * the open page (see `public-origin.ts`).
 *
 * A `same-origin` build therefore needs the internal URL: the server has no open
 * page, so it would call the development address and fail. A build with an explicit
 * URL works without it, but every server-rendered page then hairpins through the
 * reverse proxy, which has to be resolvable and TLS-trusted from inside the network.
 */
export const API_BASE_URL =
  process.env.INTERNAL_API_URL ?? resolveApiOrigin(process.env.NEXT_PUBLIC_API_URL, globalThis.location);
