/** Composition root of the caregiver's notices (spec 133, B3): the only place that ties the Pg adapters to the use cases. */
import type { PoolClient } from 'pg';
import { NoticeShiftReader } from '@modules/case';
import { withActorContext } from '@shared/database/actorContext';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { DailyWorkerNoticesUseCase } from '../../application/DailyWorkerNoticesUseCase';
import { ListWorkerNoticesUseCase } from '../../application/ListWorkerNoticesUseCase';
import { MarkWorkerNoticesReadUseCase } from '../../application/MarkWorkerNoticesReadUseCase';
import { DailyWorkerNoticeRepository, WorkerNoticeRepository } from '../../infrastructure/WorkerNoticeRepository';
import { WorkerNoticesMeController } from './WorkerNoticesMeController';

const pool = () => DatabaseConnection.getInstance().getPool();
const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> => withActorContext(pool(), fn);

export function buildWorkerNoticesMeController(): WorkerNoticesMeController {
  const notices = new WorkerNoticeRepository();
  return new WorkerNoticesMeController(
    new ListWorkerNoticesUseCase(notices, new NoticeShiftReader(), inTransaction),
    new MarkWorkerNoticesReadUseCase(notices, inTransaction),
  );
}

export function buildDailyWorkerNotices(): DailyWorkerNoticesUseCase {
  return new DailyWorkerNoticesUseCase(new DailyWorkerNoticeRepository(pool));
}
