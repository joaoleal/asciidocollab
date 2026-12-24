/**
 * Remembers which consent requests were decided, so each is decided once. A consent request id is
 * stateless (it carries what is decided and its own expiry), so without this record one page could
 * approve twice, or approve in one tab and deny in another, and each answer would stand.
 *
 * `decideOnce` is atomic and shared by every API process: of several decisions of the same request, on
 * one process or on several, exactly one is answered `true`.
 */
export interface AgentConsentDecisions {
  /**
   * Records a consent request as decided, unless it already was.
   *
   * @param requestKey - A digest of the request id, never the id itself.
   * @param expiresAt - When the request stops being found anyway; the record may be forgotten after it.
   * @returns True when this call recorded the decision; false when the request was decided before.
   * @throws {Error} Only on a storage failure.
   */
  decideOnce(requestKey: string, expiresAt: Date): Promise<boolean>;

  /**
   * Forgets the decisions of requests that can no longer be found.
   *
   * @param at - The sweep's current time; records expiring at or before it go.
   * @returns How many records were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<number>;
}
