import { PrismaClient } from '@prisma/client';
import type { AgentDeviceAuthorization as DeviceRow } from '@prisma/client';
import { AgentClientId, AgentGrantId } from '@asciidocollab/domain';
import type {
  AgentDeviceAuthorizationRecord,
  AgentDeviceAuthorizationRepository,
  DevicePollPacing,
} from '@asciidocollab/domain';
import { deviceRequestFromJson, deviceRequestToJson } from './agent-credential-json';

/**
 * Rebuilds a device authorization from its row.
 *
 * @param row - The stored row.
 * @returns The domain's view of the row, with ids wrapped and `requested` parsed.
 */
function toRecord(row: DeviceRow): AgentDeviceAuthorizationRecord {
  return {
    id: row.id,
    deviceCodeHash: row.deviceCodeHash,
    userCodeHash: row.userCodeHash,
    agentClientId: AgentClientId.create(row.agentClientId),
    requested: deviceRequestFromJson(row.requested),
    state: row.state,
    approvedGrantId: row.approvedGrantId === null ? null : AgentGrantId.create(row.approvedGrantId),
    expiresAt: row.expiresAt,
    lastPolledAt: row.lastPolledAt,
    interval: row.interval,
  };
}

/**
 * Stores device authorizations, both codes as SHA-256 hashes, in `agent_device_authorizations`. Every
 * racing change is one conditional `UPDATE` or `DELETE` whose `WHERE` names the state it expects.
 */
export class PrismaAgentDeviceAuthorizationRepository implements AgentDeviceAuthorizationRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param authorization - The request's record.
   * @returns Resolves once stored.
   * @throws {Error} If either hash is taken, or on a storage failure.
   */
  async save(authorization: AgentDeviceAuthorizationRecord): Promise<void> {
    await this.prisma.agentDeviceAuthorization.create({
      data: {
        id: authorization.id,
        deviceCodeHash: authorization.deviceCodeHash,
        userCodeHash: authorization.userCodeHash,
        agentClientId: authorization.agentClientId.value,
        requested: deviceRequestToJson(authorization.requested),
        state: authorization.state,
        approvedGrantId: authorization.approvedGrantId?.value ?? null,
        expiresAt: authorization.expiresAt,
        lastPolledAt: authorization.lastPolledAt,
        interval: authorization.interval,
      },
    });
  }

  /**
   * @param id - The request id.
   * @returns The request, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findById(id: string): Promise<AgentDeviceAuthorizationRecord | null> {
    const row = await this.prisma.agentDeviceAuthorization.findUnique({ where: { id } });
    return row === null ? null : toRecord(row);
  }

  /**
   * @param deviceCodeHash - Hex SHA-256 of the device code.
   * @returns The request, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findByDeviceCodeHash(deviceCodeHash: string): Promise<AgentDeviceAuthorizationRecord | null> {
    const row = await this.prisma.agentDeviceAuthorization.findUnique({ where: { deviceCodeHash } });
    return row === null ? null : toRecord(row);
  }

  /**
   * @param userCodeHash - Hex SHA-256 of the normalised user code.
   * @returns The request, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findByUserCodeHash(userCodeHash: string): Promise<AgentDeviceAuthorizationRecord | null> {
    const row = await this.prisma.agentDeviceAuthorization.findUnique({ where: { userCodeHash } });
    return row === null ? null : toRecord(row);
  }

  /**
   * @param id - The request id.
   * @param grantId - The grant created.
   * @param at - When.
   * @returns True when this call approved it.
   * @throws {Error} Only on a storage failure.
   */
  async approveOnce(id: string, grantId: AgentGrantId, at: Date): Promise<boolean> {
    const updated = await this.prisma.agentDeviceAuthorization.updateMany({
      where: { id, state: 'PENDING', expiresAt: { gt: at } },
      data: { state: 'APPROVED', approvedGrantId: grantId.value },
    });
    return updated.count === 1;
  }

  /**
   * @param id - The request id.
   * @param at - When.
   * @returns True when this call denied it.
   * @throws {Error} Only on a storage failure.
   */
  async deny(id: string, at: Date): Promise<boolean> {
    const updated = await this.prisma.agentDeviceAuthorization.updateMany({
      where: { id, state: 'PENDING', expiresAt: { gt: at } },
      data: { state: 'DENIED' },
    });
    return updated.count === 1;
  }

  /**
   * Compares and sets `lastPolledAt` against the value just read, so of polls racing inside one
   * interval exactly one moves it.
   *
   * @param id - The request id.
   * @param at - When the agent polled.
   * @returns Whether the poll was recorded.
   * @throws {Error} Only on a storage failure.
   */
  async recordPoll(id: string, at: Date): Promise<DevicePollPacing> {
    const row = await this.prisma.agentDeviceAuthorization.findUnique({ where: { id } });
    if (row === null) return 'unknown';
    const last = row.lastPolledAt;
    if (last !== null && at.getTime() - last.getTime() < row.interval * 1000) return 'too_fast';
    const updated = await this.prisma.agentDeviceAuthorization.updateMany({
      where: { id, lastPolledAt: last },
      data: { lastPolledAt: at },
    });
    return updated.count === 1 ? 'ok' : 'too_fast';
  }

  /**
   * @param id - The request id.
   * @returns True when this call removed the approved request.
   * @throws {Error} Only on a storage failure.
   */
  async consumeApproved(id: string): Promise<boolean> {
    const deleted = await this.prisma.agentDeviceAuthorization.deleteMany({ where: { id, state: 'APPROVED' } });
    return deleted.count === 1;
  }

  /**
   * @param at - The sweep's current time.
   * @returns How many were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<number> {
    const deleted = await this.prisma.agentDeviceAuthorization.deleteMany({ where: { expiresAt: { lte: at } } });
    return deleted.count;
  }
}
