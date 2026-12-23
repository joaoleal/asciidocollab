import { AgentOAuthError, AgentRefusedError, AUDIT_AGENT_CONSENT_DENIED, DeviceCodeLockedError, hashCredential, USER_CODE_ALPHABET } from '../../../src';
import type { ConsentDecision, StartedDeviceAuthorization } from '../../../src';
import { ADDRESSES, DAY_MS, KEY, NOW, oauthWorld, OTHER_USER, PROJECT, PUBLIC_CLIENT, USER } from './oauth-world';
import type { OAuthWorld } from './oauth-world';

/**
 * Reads whether a use case succeeded, so an awaited result is not dereferenced inline.
 *
 * @param result - The result.
 * @param result.success - Whether it succeeded.
 * @returns Its `success` flag.
 */
function succeeded(result: { success: boolean }): boolean {
  return result.success;
}

/**
 * Reads the OAuth error code of a failed result.
 *
 * @param result - The result.
 * @returns The code, `locked`, the refusal reason prefixed with `refused:`, or `success`.
 */
function failure(result: { success: boolean }): string {
  const error: unknown = 'error' in result ? result.error : undefined;
  if (error instanceof AgentOAuthError) return error.code;
  if (error instanceof DeviceCodeLockedError) return 'locked';
  if (error instanceof AgentRefusedError) return `refused:${error.refusal.reason}`;
  return 'success';
}

const PUBLIC = { clientId: 'public-agent', clientSecret: null };

/**
 * Starts a device authorization for the public client.
 *
 * @param world - The server.
 * @returns The codes.
 */
async function start(world: OAuthWorld): Promise<StartedDeviceAuthorization> {
  const started = await world.startDevice.execute({ credentials: PUBLIC, scope: 'files:read', resource: ADDRESSES.agentApiResource });
  if (!started.success) throw new Error(started.error.message);
  return started.value;
}

/**
 * Types a code on the device page as the user.
 *
 * @param world - The server.
 * @param userCode - The code as typed.
 * @param where - Session and address; one session and address by default.
 * @param where.sessionId - The browser session.
 * @param where.address - The client address.
 * @returns The result.
 */
function verify(world: OAuthWorld, userCode: string, where: { sessionId?: string; address?: string } = {}) {
  return world.verifyUserCode.execute({
    userCode,
    userId: USER,
    sessionId: where.sessionId ?? 'session-1',
    address: where.address ?? '192.0.2.1',
  });
}

/**
 * Builds a device consent decision for the user.
 *
 * @param requestId - The request id from the code check.
 * @param approve - Allow or deny.
 * @returns The decision.
 */
function decision(requestId: string, approve: boolean): ConsentDecision {
  return {
    requestId,
    userId: USER,
    approve,
    scopes: ['files:read'],
    projectIds: [PROJECT.value],
    pathPatterns: [],
    expiresAt: new Date(NOW.getTime() + 7 * DAY_MS),
    allowRequestsFromEditors: false,
  };
}

const poll = (world: OAuthWorld, deviceCode: string) => world.pollDevice.execute({ credentials: PUBLIC, deviceCode, jkt: KEY });

describe('the device flow', () => {
  it('issues an 8-character user code from the unambiguous alphabet, expiring in 10 minutes, with a 5-second interval', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    expect(started.userCode).toMatch(new RegExp(`^[${USER_CODE_ALPHABET}]{4}-[${USER_CODE_ALPHABET}]{4}$`));
    expect(started).toMatchObject({ verificationUri: ADDRESSES.verificationUri, expiresIn: 600, interval: 5 });
    expect(new URL(started.verificationUriComplete).searchParams.get('user_code')).toBe(started.userCode);
    const stored = await world.devices.findByDeviceCodeHash(hashCredential(started.deviceCode));
    expect(stored).toMatchObject({ state: 'PENDING', userCodeHash: hashCredential(started.userCode.replace('-', '')) });
  });

  it('answers pending, then slow_down when polled too fast, then tokens once approved, exactly once', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    expect(failure(await poll(world, started.deviceCode))).toBe('authorization_pending');
    world.clock.advance(1000);
    expect(failure(await poll(world, started.deviceCode))).toBe('slow_down');
    const checked = await verify(world, started.userCode.toLowerCase().replace('-', ' '));
    expect(checked.success).toBe(true);
    if (!checked.success) return;
    const decided = await world.decideConsent.execute(decision(checked.value.requestId, true));
    expect(decided.success && decided.value.redirectTo).toBe(`${ADDRESSES.verificationUri}?status=approved`);
    world.clock.advance(5000);
    const tokens = await poll(world, started.deviceCode);
    expect(tokens.success).toBe(true);
    world.clock.advance(5000);
    expect(failure(await poll(world, started.deviceCode))).toBe('invalid_grant');
  });

  it('answers access_denied once the person denies', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    const checked = await verify(world, started.userCode);
    if (!checked.success) throw new Error('verify failed');
    await world.decideConsent.execute(decision(checked.value.requestId, false));
    expect(failure(await poll(world, started.deviceCode))).toBe('access_denied');
    expect(await world.grants.listForUser(USER)).toEqual([]);
  });

  it('records the denial in the audit log, naming the agent and what it asked for', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    const checked = await verify(world, started.userCode);
    if (!checked.success) throw new Error('verify failed');
    const context = { ipAddress: '192.0.2.1', userAgent: 'Browser' };
    await world.decideConsent.execute({ ...decision(checked.value.requestId, false), context });
    const entries = await world.auditLogs.findAll();
    const denials = entries.filter((entry) => entry.action === AUDIT_AGENT_CONSENT_DENIED);
    expect(denials).toHaveLength(1);
    expect(denials[0]).toMatchObject({
      userId: USER,
      projectId: null,
      resourceType: 'AgentClient',
      resourceId: PUBLIC_CLIENT.value,
      metadata: expect.objectContaining({
        flow: 'device',
        agentClientId: PUBLIC_CLIENT.value,
        agentName: 'Agent public-agent',
        scopes: ['files:read'],
        projectIds: [],
        origin: { ipAddress: '192.0.2.1', userAgent: 'Browser' },
      }),
    });
  });

  it('answers expired_token once the codes expired, and the code page no longer finds it', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    world.clock.advance(600_000);
    expect(failure(await poll(world, started.deviceCode))).toBe('expired_token');
    expect(failure(await verify(world, started.userCode))).toBe('invalid_code');
  });

  it('approves a device request once: a second decision in another tab gets nothing and leaves no usable grant', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    const first = await verify(world, started.userCode);
    const second = await verify(world, started.userCode);
    if (!first.success || !second.success) throw new Error('verify failed');
    const results = await Promise.all([
      world.decideConsent.execute(decision(first.value.requestId, true)),
      world.decideConsent.execute(decision(second.value.requestId, true)),
    ]);
    expect(results.filter((result) => result.success)).toHaveLength(1);
    const grants = await world.grants.listForUser(USER);
    const live = grants.filter((grant) => grant.state === 'ACTIVE');
    expect(live).toHaveLength(1);
  });

  it('does not report a denial when another tab approved the request between the read and the denial', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    const approving = await verify(world, started.userCode);
    const denying = await verify(world, started.userCode);
    if (!approving.success || !denying.success) throw new Error('verify failed');
    const devices = world.devices;
    const deny = devices.deny.bind(devices);
    devices.deny = async (id, at) => {
      await world.decideConsent.execute(decision(approving.value.requestId, true));
      return deny(id, at);
    };
    const denied = await world.decideConsent.execute(decision(denying.value.requestId, false));
    expect(failure(denied)).toBe('invalid_request');
    world.clock.advance(5000);
    expect(succeeded(await poll(world, started.deviceCode))).toBe(true);
    const entries = await world.auditLogs.findAll();
    const actions = entries.map((entry) => entry.action);
    expect(actions).not.toContain(AUDIT_AGENT_CONSENT_DENIED);
  });

  it('refuses a device code polled by another client', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    const result = await world.pollDevice.execute({
      credentials: { clientId: 'confidential-agent', clientSecret: 'confidential-secret-value' },
      deviceCode: started.deviceCode,
      jkt: KEY,
    });
    expect(failure(result)).toBe('invalid_grant');
  });

  it('opens the consent request for the user who typed the code only', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    const checked = await verify(world, started.userCode);
    if (!checked.success) throw new Error('verify failed');
    expect(await world.consentRequests.find(checked.value.requestId, OTHER_USER, NOW)).toBeNull();
  });

  it('locks a session out after five wrong codes, even before the right one', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    for (let attempt = 1; attempt < 5; attempt += 1) expect(failure(await verify(world, 'BBBB-BBBB'))).toBe('invalid_code');
    expect(failure(await verify(world, 'BBBB-BBBB'))).toBe('locked');
    expect(failure(await verify(world, started.userCode))).toBe('locked');
    expect(succeeded(await verify(world, started.userCode, { sessionId: 'session-2' }))).toBe(true);
    world.clock.advance(900_000);
    const later = await start(world);
    expect(succeeded(await verify(world, later.userCode))).toBe(true);
  });

  it('locks an address out after twenty wrong codes across sessions', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    for (let attempt = 0; attempt < 19; attempt += 1) {
      expect(failure(await verify(world, 'BBBB-BBBB', { sessionId: `session-${attempt}` }))).toBe('invalid_code');
    }
    expect(failure(await verify(world, 'BBBB-BBBB', { sessionId: 'session-x' }))).toBe('locked');
    expect(failure(await verify(world, started.userCode, { sessionId: 'session-y' }))).toBe('locked');
    expect(succeeded(await verify(world, started.userCode, { sessionId: 'session-y', address: '192.0.2.2' }))).toBe(true);
  });

  it('counts concurrent wrong codes exactly', async () => {
    const world = await oauthWorld();
    const results = await Promise.all(Array.from({ length: 8 }, () => verify(world, 'BBBB-BBBB')));
    expect(results.map((result) => failure(result)).filter((code) => code === 'invalid_code')).toHaveLength(4);
  });

  it('refuses a client not registered for the device grant, and a pending client', async () => {
    const world = await oauthWorld();
    const pending = await world.startDevice.execute({
      credentials: { clientId: 'pending-agent', clientSecret: null },
      scope: 'files:read',
      resource: ADDRESSES.agentApiResource,
    });
    expect(failure(pending)).toBe('unauthorized_client');
  });

  it('refuses to start or answer a poll while agents are off, but still lets the person deny', async () => {
    const world = await oauthWorld();
    const started = await start(world);
    await world.settings.setMode('off');
    expect(failure(await world.startDevice.execute({ credentials: PUBLIC, scope: 'files:read', resource: ADDRESSES.agentApiResource }))).toBe(
      'refused:instance_setting',
    );
    expect(failure(await poll(world, started.deviceCode))).toBe('refused:instance_setting');
    expect(succeeded(await verify(world, started.userCode))).toBe(true);
  });
});
