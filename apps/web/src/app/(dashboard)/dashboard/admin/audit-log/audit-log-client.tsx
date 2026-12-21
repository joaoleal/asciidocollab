'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { adminApi, projectsApi, AuditLogItem, AdminUser } from '@/lib/api';
import { formatAuditAction } from '@/lib/audit-log-format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';

interface Filters {
  fromDate: string;
  toDate: string;
  userId: string;
  actionType: string;
  agentGrantId: string;
}

const EMPTY_FILTERS: Filters = { fromDate: '', toDate: '', userId: '', actionType: '', agentGrantId: '' };

type SortDirection = 'desc' | 'asc';

const FIELD_CLASS =
  'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/** The filters as the API takes them, empty ones left out. */
function toQuery(filters: Filters) {
  return {
    fromDate: filters.fromDate || undefined,
    toDate: filters.toDate || undefined,
    userId: filters.userId || undefined,
    actionType: filters.actionType || undefined,
    agentGrantId: filters.agentGrantId || undefined,
  };
}

/** The agent grant an entry is about or came from, or null for an entry of no agent. */
function agentOf({ resourceType, resourceId, metadata }: AuditLogItem): string | null {
  if (resourceType === 'AgentGrant') return resourceId;
  return typeof metadata.grantId === 'string' ? metadata.grantId : null;
}

/** Fetches and renders the audit log table client-side with filter controls and sortable columns. */
export function AuditLogClient() {
  const [pending, setPending] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');

  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [actionTypes, setActionTypes] = useState<string[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [projectNames, setProjectNames] = useState<Record<string, string>>({});
  const projectNamesCache = useRef<Record<string, string>>({});

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [pages, setPages] = useState(1);
  const [pageSize, setPageSize] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const latestRequest = useRef(0);

  // Load filter option lists on mount
  useEffect(() => {
    Promise.all([
      adminApi.getAuditLogActionTypes(),
      adminApi.getAdminUsers(),
    ])
      .then(([atResult, usersResult]) => {
        setActionTypes(atResult.actionTypes);
        setUsers(usersResult.users);
      })
      .catch(() => {});
  }, []);

  /** Reads the names of the projects of new entries; an entry shows the id until its name is known. */
  const nameProjects = useCallback((entries: AuditLogItem[]) => {
    const ids = [...new Set(entries.map((item) => item.projectId).filter((id): id is string => id !== null && id !== undefined))];
    const missing = ids.filter((id) => !(id in projectNamesCache.current));
    if (missing.length === 0) return;
    void Promise.allSettled(missing.map((id) => projectsApi.get(id))).then((results) => {
      const newNames: Record<string, string> = {};
      for (const [index, settled] of results.entries()) {
        if (settled.status === 'fulfilled') {
          newNames[missing[index]] = settled.value.data.name;
          projectNamesCache.current[missing[index]] = settled.value.data.name;
        }
      }
      if (Object.keys(newNames).length > 0) setProjectNames((previous) => ({ ...previous, ...newNames }));
    });
  }, []);

  // Load audit log whenever applied filters change; an answer for earlier filters is dropped.
  useEffect(() => {
    const request = ++latestRequest.current;
    setLoading(true);
    setError(false);
    setMoreError(false);
    adminApi
      .getAuditLogs(toQuery(applied))
      .then((result) => {
        if (request !== latestRequest.current) return;
        setItems(result.items);
        setTotal(result.total);
        setPages(1);
        setPageSize(result.limit);
        nameProjects(result.items);
      })
      .catch(() => {
        if (request === latestRequest.current) setError(true);
      })
      .finally(() => {
        if (request === latestRequest.current) setLoading(false);
      });
  }, [applied, nameProjects]);

  // Entries recorded meanwhile push earlier ones onto the next page, so a repeated one is left out.
  const loadMore = async () => {
    const request = latestRequest.current;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const result = await adminApi.getAuditLogs({ ...toQuery(applied), page: pages + 1 });
      if (request !== latestRequest.current) return;
      const shown = new Set(items.map(({ id }) => id));
      setItems([...items, ...result.items.filter(({ id }) => !shown.has(id))]);
      setTotal(result.total);
      setPages(pages + 1);
      nameProjects(result.items);
    } catch {
      if (request === latestRequest.current) setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const keepToAgent = (agentGrantId: string) => {
    const filters = { ...applied, agentGrantId };
    setPending(filters);
    setApplied(filters);
  };

  const applyFilters = useCallback(() => setApplied({ ...pending }), [pending]);

  const resetFilters = useCallback(() => {
    setPending(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
  }, []);

  const toggleSort = useCallback(() => setSortDirection((direction) => (direction === 'desc' ? 'asc' : 'desc')), []);

  const sorted = items.toSorted((a, b) => {
    const diff = new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
    return sortDirection === 'desc' ? -diff : diff;
  });

  function renderTable() {
    if (loading) return <p className="text-sm text-muted-foreground">Loading…</p>;
    if (error) return <p role="alert" className="text-sm text-destructive">Failed to load audit log.</p>;
    if (items.length === 0) return <p className="text-muted-foreground">No audit log entries found.</p>;
    return (
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="px-4 py-2 text-left">
                <Button
                  size="compact"
                  variant="ghost"
                  onClick={toggleSort}
                  aria-label={`Timestamp — sorted ${sortDirection === 'desc' ? 'newest first' : 'oldest first'}`}
                  tooltip={sortDirection === 'desc' ? 'Show the oldest first' : 'Show the newest first'}
                >
                  Timestamp <span aria-hidden="true">{sortDirection === 'desc' ? '↓' : '↑'}</span>
                </Button>
              </th>
              <th className="px-4 py-2 text-left font-medium">Actor</th>
              <th className="px-4 py-2 text-left font-medium">Action Type</th>
              <th className="px-4 py-2 text-left font-medium">Resource Type</th>
              <th className="px-4 py-2 text-left font-medium">Resource ID</th>
              <th className="px-4 py-2 text-left font-medium">Project</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((entry) => {
              const agent = agentOf(entry);
              return (
                <tr key={entry.id} className="border-b last:border-0">
                  <td className="px-4 py-2 font-mono text-xs">
                    {new Date(entry.timestamp).toLocaleString()}
                  </td>
                  <td className="px-4 py-2">
                    <span title={entry.userId ?? undefined}>
                      {entry.actorDisplayName ?? entry.userId ?? '—'}
                    </span>
                  </td>
                  <td className="px-4 py-2">
                    <span title={entry.action}>{formatAuditAction(entry.action, entry.metadata)}</span>
                    {agent !== null && agent !== applied.agentGrantId && (
                      <Button size="compact" variant="ghost" tooltip="Show only what this agent did and what was done to it" onClick={() => keepToAgent(agent)}>
                        Only this agent
                      </Button>
                    )}
                  </td>
                  <td className="px-4 py-2">{entry.resourceType}</td>
                  <td className="px-4 py-2 font-mono text-xs">{entry.resourceId}</td>
                  <td className="px-4 py-2">
                    {entry.projectId ? (
                      <span title={entry.projectId}>
                        {projectNames[entry.projectId] ?? entry.projectId}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Filter panel */}
      <div className="rounded-md border p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1 flex-1 min-w-[140px]">
            <Label htmlFor="auditFromDate">From</Label>
            <input
              id="auditFromDate"
              type="datetime-local"
              value={pending.fromDate}
              onChange={(event) => setPending((f) => ({ ...f, fromDate: event.target.value }))}
              className={FIELD_CLASS}
            />
          </div>
          <div className="space-y-1 flex-1 min-w-[140px]">
            <Label htmlFor="auditToDate">To</Label>
            <input
              id="auditToDate"
              type="datetime-local"
              value={pending.toDate}
              onChange={(event) => setPending((f) => ({ ...f, toDate: event.target.value }))}
              className={FIELD_CLASS}
            />
          </div>
          <div className="space-y-1 flex-1 min-w-[120px]">
            <Label htmlFor="auditUser">User</Label>
            <Select
              id="auditUser"
              aria-label="User"
              value={pending.userId}
              options={[{ value: "", label: "All users" }, ...users.map((u) => ({ value: u.id, label: u.displayName }))]}
              onChange={(userId) => setPending((f) => ({ ...f, userId }))}
            />
          </div>
          <div className="space-y-1 flex-1 min-w-[140px]">
            <Label htmlFor="auditActionType">Action Type</Label>
            <Select
              id="auditActionType"
              aria-label="Action Type"
              value={pending.actionType}
              options={[
                { value: "", label: "All action types" },
                ...actionTypes.map((at) => ({ value: at, label: formatAuditAction(at) })),
              ]}
              onChange={(actionType) => setPending((f) => ({ ...f, actionType }))}
            />
          </div>
          <div className="space-y-1 flex-1 min-w-[140px]">
            <Label htmlFor="auditAgent">Agent connection</Label>
            <Input
              id="auditAgent"
              value={pending.agentGrantId}
              placeholder="ID, or pick an entry's agent"
              onChange={(event) => setPending((f) => ({ ...f, agentGrantId: event.target.value.trim() }))}
            />
          </div>
          <div className="flex gap-2 items-end pb-[1px]">
            <Button onClick={applyFilters}>Apply</Button>
            <Button variant="outline" onClick={resetFilters}>Reset</Button>
          </div>
        </div>
      </div>

      {renderTable()}

      {!loading && !error && (
        <p className="text-xs text-muted-foreground">
          Showing {items.length} of {total} entries
        </p>
      )}
      {moreError && <p role="alert" className="text-sm text-destructive">Failed to load more entries.</p>}
      {!loading && !error && pages * pageSize < total && (
        <Button variant="outline" busy={loadingMore} onClick={() => void loadMore()}>Show more entries</Button>
      )}
    </div>
  );
}
