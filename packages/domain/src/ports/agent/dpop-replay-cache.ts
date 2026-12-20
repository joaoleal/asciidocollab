/**
 * Remembers the DPoP proofs already accepted, so each is accepted once.
 *
 * `seenBefore` is atomic and its memory is shared by every API process: of two requests carrying the
 * same proof, on the same process or on two, exactly one is answered `false`. An adapter that keeps
 * its memory in one process passes a single-process race and is still wrong, because a proof replayed
 * to a sibling process would be accepted there.
 */
export interface DpopReplayCache {
  /**
   * Records a proof as used, unless it already was.
   *
   * @param jti - The proof's unique id.
   * @param jkt - Thumbprint of the key that signed it; the same `jti` under another key is another proof.
   * @param expiresAt - When the proof stops being acceptable anyway; the record may be forgotten after it.
   * @returns True when the proof was seen before (the caller refuses it); false when this call recorded it.
   * @throws {Error} Only on a storage failure.
   */
  seenBefore(jti: string, jkt: string, expiresAt: Date): Promise<boolean>;

  /**
   * Forgets the proofs that can no longer be accepted.
   *
   * @param at - The sweep's current time; records expiring at or before it go.
   * @returns How many records were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<number>;
}
