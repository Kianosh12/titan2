/**
 * Phase 6 — the shared connection protocol over the real request service.
 *
 * One card must describe any registered connector, so the view's protocol
 * fields come from the registry entry, and a repeated ask inside one run must
 * return the pending request instead of writing a duplicate row.
 */
import { describe, expect, it } from 'vitest';

import { ConnectionRequestService, type ConnectionRequestView } from '../src/connect/requests';
import type { Connector } from '../src/connect/contracts';
import type { ConnectorRegistry } from '../src/connect/registry';
import type { ConnectionManager } from '../src/connect/connection-manager';
import type { ConnectionRequestRow, ConnectionStore } from '../src/connect/store';

const connector = {
  id: 'github',
  label: 'GitHub',
  description: 'GitHub connector',
  auth: 'api_token',
  getCapabilities: () => [
    { id: 'repo.list', description: 'List repositories', access: 'read' },
  ],
} as unknown as Connector;

const registry = { get: (id: string) => (id === 'github' ? connector : undefined) } as unknown as ConnectorRegistry;

function row(overrides: Partial<ConnectionRequestRow> = {}): ConnectionRequestRow {
  return {
    id: 'crq_real-1',
    owner_id: 'owner-1',
    connector_id: 'github',
    agent_id: 'backend_engineer',
    run_id: 'run-1',
    mission_id: 'mis-1',
    task_id: null,
    reason: 'needs repositories',
    permissions: JSON.stringify(['repo.list']),
    status: 'pending',
    connection_id: null,
    requested_at: '2026-12-04 01:00:00',
    resolved_at: null,
    resolved_by: null,
    resume_run_id: 'run-1',
    ...overrides,
  } as ConnectionRequestRow;
}

function serviceWith(store: Partial<ConnectionStore>) {
  const manager = { list: async () => [] } as unknown as ConnectionManager;
  return new ConnectionRequestService(store as ConnectionStore, manager, registry);
}

describe('Phase 6 — connection request protocol', () => {
  it('describes the service from the registry, not from a hardcoded list', () => {
    const view = serviceWith({}).toView(row());
    expect(view.request_id).toBe(view.id);
    expect(view.service).toBe('github');
    expect(view.provider).toBe('GitHub');
    expect(view.required_capabilities).toEqual(['repo.list']);
    expect(view.created_at).toBe(view.requested_at);
    expect(view.authorization).toEqual({
      method: 'api_token',
      authorization_url: null,
      fields: ['token'],
    });
  });

  it('returns the pending request for a repeated ask in the same run (no duplicate row)', async () => {
    let inserts = 0;
    const service = serviceWith({
      listRequests: async (_owner, filter) => (filter?.run_id === 'run-1' ? [row()] : []),
      upsertRequest: async () => {
        inserts += 1;
        return row({ id: 'crq_should-not-exist' });
      },
    });
    const result = await service.request({
      owner_id: 'owner-1',
      connector_id: 'github',
      agent_id: 'backend_engineer',
      reason: 'needs repositories',
      permissions: ['repo.list'],
      run_id: 'run-1',
      mission_id: 'mis-1',
      resume_run_id: 'run-1',
    });
    expect(inserts).toBe(0);
    expect(result.request?.id).toBe('crq_real-1');
    expect(result.request?.status).toBe('pending');
  });

  it('still creates a request when no pending one exists for the run', async () => {
    let inserts = 0;
    const service = serviceWith({
      listRequests: async () => [],
      upsertRequest: async () => {
        inserts += 1;
        return row({ id: 'crq_new' });
      },
    });
    const result = await service.request({
      owner_id: 'owner-1',
      connector_id: 'github',
      agent_id: 'backend_engineer',
      reason: 'needs repositories',
      permissions: ['repo.list'],
      run_id: 'run-2',
    });
    expect(inserts).toBe(1);
    expect(result.request?.id).toBe('crq_new');
  });
});

// Keeps the imported view type referenced if the service's shape changes.
export type ConnectionProtocolView = ConnectionRequestView;
