// T047 (spec 123, DF-5/DF-14): AT compatível FORA do raio não recebe mensagem; vira sinal "contato manual" para o recrutador.
import { OpenManualContactUseCase } from '../OpenManualContactUseCase';
import { FakeClock, InMemoryReguaRepository } from './reguaFakes';

const T0 = new Date('2026-12-17T15:00:00Z');
const key = { workerId: 'worker-qa-1', jobPostingId: 'job-qa-1' };

describe('OpenManualContactUseCase', () => {
  it('abre a instância da R01 com o sinal MANUAL_OUT_OF_RADIUS, sem nenhum passo agendado', async () => {
    const repo = new InMemoryReguaRepository();
    const out = await new OpenManualContactUseCase({ repo, clock: new FakeClock(T0) }).execute(key);
    expect(out.opened).toBe(true);
    expect(repo.signals).toEqual([{ instanceId: repo.instances[0].id, kind: 'MANUAL_OUT_OF_RADIUS' }]);
    expect(repo.steps).toEqual([]);
  });

  it('a instância nasce encerrada: vaga fechada depois não manda C-E a quem nunca recebeu C0', async () => {
    const repo = new InMemoryReguaRepository();
    await new OpenManualContactUseCase({ repo, clock: new FakeClock(T0) }).execute(key);
    expect(repo.instances[0]).toMatchObject({ regua: 'R01_INVITE', ...key, endReason: 'STOPPED_BY_EVENT' });
    expect(repo.instances[0].endedAt!.getTime()).toBeGreaterThan(repo.instances[0].startedAt.getTime()); // CHECK ended_at > started_at
    expect(await repo.findOpenInstancesByVacancy('R01_INVITE', key.jobPostingId)).toEqual([]);
  });

  it('já existe R01 aberta para o par → não abre nada e não cria sinal', async () => {
    const repo = new InMemoryReguaRepository();
    await repo.openInstance({ regua: 'R01_INVITE', ...key, startedAt: T0 });
    const out = await new OpenManualContactUseCase({ repo, clock: new FakeClock(T0) }).execute(key);
    expect(out.opened).toBe(false);
    expect(repo.signals).toEqual([]);
  });
});
