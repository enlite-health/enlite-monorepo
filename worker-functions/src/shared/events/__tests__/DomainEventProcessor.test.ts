import { loggingAls, type LogContext } from '@shared/logging';
import { DomainEventProcessor } from '../DomainEventProcessor';

describe('DomainEventProcessor', () => {
  let mockQuery: jest.Mock;
  let mockPool: any;
  let processor: DomainEventProcessor;

  beforeEach(() => {
    mockQuery = jest.fn();
    // No `connect` on purpose: the processor must not check a client out.
    mockPool = { query: mockQuery };
    processor = new DomainEventProcessor(mockPool);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('dispatches to the correct registered handler', async () => {
    const handler = jest.fn().mockResolvedValue(undefined);
    processor.registerHandler('worker.qualified', handler);

    mockQuery
      .mockResolvedValueOnce({
        rows: [{ id: 'evt-1', event: 'worker.qualified', payload: { workerId: 'w-1' }, status: 'pending' }],
      })
      .mockResolvedValueOnce({ rows: [] }); // UPDATE

    const result = await processor.processEvent('evt-1');

    expect(result.status).toBe('processed');
    // O id da LINHA vai como meta (2º argumento) — o payload não o carrega (A1 do gate 30/08).
    expect(handler).toHaveBeenCalledWith({ workerId: 'w-1' }, { eventId: 'evt-1' });
  });

  it('returns skipped when event is not found in DB', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const result = await processor.processEvent('evt-nonexistent');
    expect(result.status).toBe('skipped');
  });

  it('skips already-processed events (idempotent)', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 'evt-1', event: 'worker.qualified', payload: {}, status: 'processed' }],
    });

    const result = await processor.processEvent('evt-1');
    expect(result.status).toBe('skipped');
  });

  it('marks event as failed when no handler is registered', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [{ id: 'evt-1', event: 'unknown.event', payload: {}, status: 'pending' }],
      })
      .mockResolvedValueOnce({ rows: [] }); // UPDATE failed

    const result = await processor.processEvent('evt-1');

    expect(result.status).toBe('failed');
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE domain_events SET status'),
      expect.arrayContaining(['evt-1', expect.stringContaining('No handler')]),
    );
  });

  it('marks event as failed when handler throws', async () => {
    const handler = jest.fn().mockRejectedValue(new Error('boom'));
    processor.registerHandler('worker.qualified', handler);

    mockQuery
      .mockResolvedValueOnce({
        rows: [{ id: 'evt-1', event: 'worker.qualified', payload: {}, status: 'pending' }],
      })
      .mockResolvedValueOnce({ rows: [] }); // UPDATE failed

    const result = await processor.processEvent('evt-1');

    expect(result.status).toBe('failed');
    expect(handler).toHaveBeenCalled();
  });

  it('the handler keeps the store of the caller, with the trace id of the event', async () => {
    const dbSession = { context: { kind: 'system' as const, systemContext: 'job:internal' }, released: false };
    let seen: LogContext | undefined;
    processor.registerHandler('worker.qualified', async () => { seen = loggingAls.getStore(); });
    mockQuery
      .mockResolvedValueOnce({
        rows: [{ id: 'evt-1', event: 'worker.qualified', payload: {}, status: 'pending', trace_id: 'trace-of-event' }],
      })
      .mockResolvedValueOnce({ rows: [] }); // UPDATE processed

    await loggingAls.run({ traceId: 'trace-of-request', dbSession }, () => processor.processEvent('evt-1'));

    expect(seen).toEqual({ traceId: 'trace-of-event', dbSession });
    expect(seen?.dbSession).toBe(dbSession); // the live session, not a copy: the pinned connection lives in it
  });

  describe('sweepPendingEvents', () => {
    it('reprocesses orphan pending events', async () => {
      const handler = jest.fn().mockResolvedValue(undefined);
      processor.registerHandler('worker.qualified', handler);

      // sweep query returns orphan events
      mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'evt-orphan-1' }],
      });

      // processEvent calls
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ id: 'evt-orphan-1', event: 'worker.qualified', payload: {}, status: 'pending' }],
        })
        .mockResolvedValueOnce({ rows: [] }); // UPDATE processed

      const count = await processor.sweepPendingEvents(5, 10);
      expect(count).toBe(1);
      expect(handler).toHaveBeenCalled();
    });
  });

  it('a swept event with no handler stays failed, never processed, and the sweep goes on', async () => {
    const updates: string[] = [];
    const rows: Record<string, string> = { 'evt-none': 'chat_access.revoke_requested', 'evt-ok': 'patient_chat.sync_requested' };
    const query = jest.fn(async (sql: string, values: unknown[]) => {
      if (sql.startsWith('UPDATE')) {
        updates.push(`${values[0]}:${/status = '(\w+)'/.exec(sql)![1]}`);
        return { rows: [] };
      }
      if (sql.includes('WHERE id = $1')) {
        const id = values[0] as string;
        return { rows: [{ id, event: rows[id], payload: {}, status: 'pending', trace_id: null }] };
      }
      return { rows: Object.keys(rows).map((id) => ({ id })) };
    });
    const processor = new DomainEventProcessor({ query } as never);
    processor.registerHandler('patient_chat.sync_requested', async () => {});

    const result = await processor.sweepPendingByEvent('chat_access.revoke_requested', 1, 50, 24);

    expect(result).toEqual({ processed: 1, total: 2 });
    expect(updates).toEqual(['evt-none:failed', 'evt-ok:processed']);
  });
});
