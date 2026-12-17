import { abVariant } from '../abVariant';
import {
  declineReasonFrom, on, start, type R01Ctx, type R01State,
} from '../regua01Invite';
import type { StepSpec } from '../types';

const AR = 'America/Argentina/Buenos_Aires';
// 12:00 AR (UTC-3) em 10/03/2026; fixture inventada (sem dado real).
const NOON_Z = new Date('2026-03-10T15:00:00Z');

// Acha um par (worker, vaga) com a variante pedida, em vez de fixar hash no teste.
function pairWith(v: 'A' | 'B'): { workerId: string; jobPostingId: string } {
  for (let i = 0; i < 200; i++) {
    const workerId = `worker-qa-${i}`;
    if (abVariant(workerId, 'vaga-qa-1', null) === v) return { workerId, jobPostingId: 'vaga-qa-1' };
  }
  throw new Error('sem par para ' + v);
}

const ctx = (o: Partial<R01Ctx> = {}): R01Ctx => ({
  now: NOON_Z, tz: AR, priority: null, ...pairWith('A'), ...o,
});
const fresh: R01State = { fired: [], declined: false, ended: false };
const firing = (...fired: R01State['fired']): R01State => ({ ...fresh, fired });
const find = (p: { schedule: StepSpec[] }, code: string, medium: string) =>
  p.schedule.find((s) => s.stepCode === code && s.medium === medium);
const codes = (p: { schedule: StepSpec[] }) => p.schedule.map((s) => `${s.stepCode}/${s.medium}`);

describe('Régua 01 — convite (start)', () => {
  it('E010: C0 vai a passo agendado agora, WhatsApp e e-mail, na janela de envio', () => {
    const p = start(ctx());
    expect(find(p, 'C0', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-10T15:00:00.000Z');
    expect(find(p, 'C0', 'EMAIL')!.dueAt.toISOString()).toBe('2026-03-10T15:00:00.000Z');
    expect(p.end).toBeUndefined();
    expect(p.cancel).toEqual([]);
  });

  it('E010: C0 criado às 23:00 AR só sai às 8:00 do dia seguinte (DF-10)', () => {
    const p = start(ctx({ now: new Date('2026-03-11T02:00:00Z') }));
    expect(find(p, 'C0', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-11T11:00:00.000Z');
  });

  it('E011: C0 variante A no WhatsApp quando hash do par dá A', () => {
    expect(find(start(ctx(pairWith('A'))), 'C0', 'WHATSAPP')!.variant).toBe('A');
  });

  it('E012: C0 variante B no WhatsApp quando hash do par dá B', () => {
    expect(find(start(ctx(pairWith('B'))), 'C0', 'WHATSAPP')!.variant).toBe('B');
  });

  it('E013: C0 e-mail agendado junto do WhatsApp, com a mesma variante gravada', () => {
    const p = start(ctx(pairWith('B')));
    expect(find(p, 'C0', 'EMAIL')!.variant).toBe('B');
  });

  it('E014: C0 urgente no WhatsApp fica fora do A/B', () => {
    expect(find(start(ctx({ priority: 'URGENT' })), 'C0', 'WHATSAPP')!.variant).toBe('URGENT');
  });

  it('E015: C0 urgente por e-mail fica fora do A/B', () => {
    expect(find(start(ctx({ priority: 'URGENT' })), 'C0', 'EMAIL')!.variant).toBe('URGENT');
  });

  it('E017: C-L1 sai 30 min depois do C0 (variante A/B do par)', () => {
    const p = start(ctx(pairWith('A')));
    expect(find(p, 'C_L1', 'WHATSAPP')).toMatchObject({ variant: 'A' });
    expect(find(p, 'C_L1', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-10T15:30:00.000Z');
  });

  it('E018: C-L1 variante B no WhatsApp quando hash do par dá B', () => {
    expect(find(start(ctx(pairWith('B'))), 'C_L1', 'WHATSAPP')!.variant).toBe('B');
  });

  it('E019: C-L1 e-mail agendado junto, +30 min', () => {
    expect(find(start(ctx()), 'C_L1', 'EMAIL')!.dueAt.toISOString()).toBe('2026-03-10T15:30:00.000Z');
  });

  it('E017: vaga urgente não tem C-L1 urgente na fonte, então C-L1 segue o A/B do par', () => {
    expect(find(start(ctx({ ...pairWith('B'), priority: 'URGENT' })), 'C_L1', 'WHATSAPP')!.variant).toBe('B');
  });

  it('E022: C-L2 WhatsApp sai +2 h depois do C0, sem variante', () => {
    const s = find(start(ctx()), 'C_L2', 'WHATSAPP')!;
    expect(s.dueAt.toISOString()).toBe('2026-03-10T17:00:00.000Z');
    expect(s.variant).toBe('NONE');
  });

  it('E023: C-L2 e-mail agendado junto do WhatsApp', () => {
    expect(find(start(ctx()), 'C_L2', 'EMAIL')!.dueAt.toISOString()).toBe('2026-03-10T17:00:00.000Z');
  });

  it('E026: C-E WhatsApp sai 4 h úteis depois do C0', () => {
    expect(find(start(ctx()), 'C_E', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-10T19:00:00.000Z');
  });

  it('E026: C0 às 20:00 AR, as 4 h só contam dentro de 8-21 h: C-E às 11:00 do dia seguinte', () => {
    const p = start(ctx({ now: new Date('2026-03-10T23:00:00Z') }));
    expect(find(p, 'C_E', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-11T14:00:00.000Z');
  });

  it('E026: passo cujo horário cai fora da janela vai para as 8 h seguintes (C-L2 às 22:00 → 8:00)', () => {
    const p = start(ctx({ now: new Date('2026-03-10T23:00:00Z') }));
    expect(find(p, 'C_L2', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-11T11:00:00.000Z');
  });

  it('E027: C-E e-mail agendado junto do WhatsApp', () => {
    expect(find(start(ctx()), 'C_E', 'EMAIL')!.dueAt.toISOString()).toBe('2026-03-10T19:00:00.000Z');
  });

  it('start agenda exatamente 8 passos (4 códigos × 2 meios), sem R nem passo de resposta', () => {
    expect(codes(start(ctx())).sort()).toEqual([
      'C0/EMAIL', 'C0/WHATSAPP', 'C_E/EMAIL', 'C_E/WHATSAPP',
      'C_L1/EMAIL', 'C_L1/WHATSAPP', 'C_L2/EMAIL', 'C_L2/WHATSAPP',
    ]);
  });
});

describe('Régua 01 — postulou (APPLIED)', () => {
  it('E016: postulou antes dos 30 min encerra a R01 e cancela C-L1, C-L2 e C-E (C0 já saiu)', () => {
    const p = on({ type: 'APPLIED' }, firing('C0'), ctx());
    expect(p.end).toBe('STOPPED_BY_EVENT');
    expect([...p.cancel].sort()).toEqual(['C_E', 'C_L1', 'C_L2']);
    expect(p.schedule).toEqual([]);
  });

  it('E016: postulou antes do C0 sair também cancela o C0', () => {
    expect(on({ type: 'APPLIED' }, fresh, ctx()).cancel).toContain('C0');
  });

  it('E021: postulou depois do C-L1 encerra a R01 e cancela só o que não saiu (C-L2, C-E)', () => {
    const p = on({ type: 'APPLIED' }, firing('C0', 'C_L1'), ctx());
    expect(p.end).toBe('STOPPED_BY_EVENT');
    expect([...p.cancel].sort()).toEqual(['C_E', 'C_L2']);
  });

  it('E025: postulou depois do "Sim, quero a vaga" (C-L2 já saiu) encerra e cancela só o C-E', () => {
    const p = on({ type: 'APPLIED' }, firing('C0', 'C_L1', 'C_L2', 'C_L2_YES'), ctx());
    expect(p.end).toBe('STOPPED_BY_EVENT');
    expect(p.cancel).toEqual(['C_E']);
  });
});

describe('Régua 01 — "Sim, quero a vaga" (YES)', () => {
  it('E025: "Sim, quero a vaga" manda o link da vaga por WhatsApp agora e não encerra a R01', () => {
    const p = on({ type: 'YES' }, firing('C0', 'C_L1', 'C_L2'), ctx());
    expect(p.schedule).toHaveLength(1);
    expect(p.schedule[0]).toMatchObject({ stepCode: 'C_L2_YES', medium: 'WHATSAPP', variant: 'NONE' });
    expect(p.schedule[0].dueAt.toISOString()).toBe('2026-03-10T15:00:00.000Z');
    expect(p.end).toBeUndefined();
    expect(p.cancel).toEqual([]);
  });

  it('E025: segundo "Sim" não manda o link de novo', () => {
    const p = on({ type: 'YES' }, firing('C0', 'C_L1', 'C_L2', 'C_L2_YES'), ctx());
    expect(p.schedule).toEqual([]);
  });
});

describe('Régua 01 — C-L2 é envio único e C-E fecha a sequência', () => {
  it('C-L2 é envio único: depois de sair não agenda mais nenhum lembrete', () => {
    const p = on({ type: 'STEP_FIRED', step: 'C_L2' }, firing('C0', 'C_L1', 'C_L2'), ctx());
    expect(p.schedule).toEqual([]);
    expect(p.cancel).toEqual([]);
    expect(p.end).toBeUndefined();
  });

  it('E026: C-E enviado encerra a R01 como SEQUENCE_FINISHED', () => {
    const p = on({ type: 'STEP_FIRED', step: 'C_E' }, firing('C0', 'C_L1', 'C_L2', 'C_E'), ctx());
    expect(p.end).toBe('SEQUENCE_FINISHED');
  });

  it('C0 ou C-L1 enviados só seguem a sequência (não encerram, não agendam)', () => {
    expect(on({ type: 'STEP_FIRED', step: 'C0' }, firing('C0'), ctx())).toEqual({ schedule: [], cancel: [] });
    expect(on({ type: 'STEP_FIRED', step: 'C_L1' }, firing('C0', 'C_L1'), ctx())).toEqual({ schedule: [], cancel: [] });
  });
});

describe('Régua 01 — vaga fechada (VACANCY_CLOSED)', () => {
  it('E028: vaga fechada antes das 4 h antecipa o C-E para agora e cancela C-L1/C-L2 pendentes', () => {
    const p = on({ type: 'VACANCY_CLOSED' }, firing('C0'), ctx());
    expect([...p.cancel].sort()).toEqual(['C_L1', 'C_L2']);
    expect(codes(p).sort()).toEqual(['C_E/EMAIL', 'C_E/WHATSAPP']);
    expect(find(p, 'C_E', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-10T15:00:00.000Z');
    expect(p.end).toBeUndefined();
  });

  it('E028: vaga fechada às 22:00 AR manda o C-E às 8:00 do dia seguinte (DF-10)', () => {
    const p = on({ type: 'VACANCY_CLOSED' }, firing('C0', 'C_L1', 'C_L2'),
      ctx({ now: new Date('2026-03-11T01:00:00Z') }));
    expect(find(p, 'C_E', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-11T11:00:00.000Z');
    expect(p.cancel).toEqual([]);
  });

  it('E028: vaga fechada com o C-E já enviado não agenda nada', () => {
    expect(on({ type: 'VACANCY_CLOSED' }, firing('C0', 'C_L1', 'C_L2', 'C_E'), ctx()))
      .toEqual({ schedule: [], cancel: [] });
  });
});

describe('Régua 01 — declinou (DECLINED) e motivo (REASON)', () => {
  it('E020: declinar antes do C-L1 cancela C0 pendente, C-L1, C-L2 e C-E e agenda R (WA + e-mail)', () => {
    const p = on({ type: 'DECLINED' }, firing('C0'), ctx());
    expect([...p.cancel].sort()).toEqual(['C_E', 'C_L1', 'C_L2']);
    expect(codes(p).sort()).toEqual(['R/EMAIL', 'R/WHATSAPP']);
  });

  it('E024: declinar depois do C-L1 cancela só C-L2 e C-E', () => {
    const p = on({ type: 'DECLINED' }, firing('C0', 'C_L1'), ctx());
    expect([...p.cancel].sort()).toEqual(['C_E', 'C_L2']);
    expect(codes(p).sort()).toEqual(['R/EMAIL', 'R/WHATSAPP']);
  });

  it('E029: declinar depois do C-L2 cancela só o C-E', () => {
    const p = on({ type: 'DECLINED' }, firing('C0', 'C_L1', 'C_L2'), ctx());
    expect(p.cancel).toEqual(['C_E']);
    expect(codes(p).sort()).toEqual(['R/EMAIL', 'R/WHATSAPP']);
  });

  it('E030: R no WhatsApp sai agora, sem variante, dentro da janela', () => {
    const p = on({ type: 'DECLINED' }, firing('C0'), ctx());
    expect(find(p, 'R', 'WHATSAPP')).toMatchObject({ variant: 'NONE' });
    expect(find(p, 'R', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-10T15:00:00.000Z');
  });

  it('E030: declinar às 23:00 AR manda o R às 8:00 do dia seguinte', () => {
    const p = on({ type: 'DECLINED' }, firing('C0'), ctx({ now: new Date('2026-03-11T02:00:00Z') }));
    expect(find(p, 'R', 'WHATSAPP')!.dueAt.toISOString()).toBe('2026-03-11T11:00:00.000Z');
  });

  it('E031: R por e-mail agendado junto do WhatsApp', () => {
    expect(find(on({ type: 'DECLINED' }, firing('C0'), ctx()), 'R', 'EMAIL')).toBeDefined();
  });

  it('E034: declinou — R01 fica aberta só até o R sair; com o R enviado encerra (STOPPED_BY_EVENT)', () => {
    const d = on({ type: 'DECLINED' }, firing('C0'), ctx());
    expect(d.end).toBeUndefined();
    const r = on({ type: 'STEP_FIRED', step: 'R' }, { ...firing('C0', 'R'), declined: true }, ctx());
    expect(r.end).toBe('STOPPED_BY_EVENT');
  });

  it('E034: declinou — nenhum passo de R01 sai depois (APPLIED, YES, VACANCY_CLOSED, DECLINED viram nada)', () => {
    const st: R01State = { ...firing('C0'), declined: true };
    const nada = { schedule: [], cancel: [] };
    expect(on({ type: 'APPLIED' }, st, ctx())).toEqual(nada);
    expect(on({ type: 'YES' }, st, ctx())).toEqual(nada);
    expect(on({ type: 'VACANCY_CLOSED' }, st, ctx())).toEqual(nada);
    expect(on({ type: 'DECLINED' }, st, ctx())).toEqual(nada);
  });

  it('E032: motivo por botão grava as 4 categorias (REGUA_REASON_*)', () => {
    expect(declineReasonFrom('REGUA_REASON_HORARIO')).toBe('HORARIO');
    expect(declineReasonFrom('REGUA_REASON_DISTANCIA')).toBe('DISTANCIA');
    expect(declineReasonFrom('REGUA_REASON_PERFIL')).toBe('PERFIL_PACIENTE');
    expect(declineReasonFrom('REGUA_REASON_OUTRO')).toBe('OUTRO');
  });

  it('E032: motivo digitado "1".."4" vira a mesma categoria; resto não é motivo', () => {
    expect(['1', '2', '3', '4'].map(declineReasonFrom)).toEqual(['HORARIO', 'DISTANCIA', 'PERFIL_PACIENTE', 'OUTRO']);
    expect(declineReasonFrom(' 2 ')).toBe('DISTANCIA');
    expect(declineReasonFrom('5')).toBeNull();
    expect(declineReasonFrom('olá')).toBeNull();
  });

  it('E033: motivo pelo link do e-mail (token da página) usa o mesmo mapa e grava a categoria', () => {
    expect(declineReasonFrom('PERFIL_PACIENTE')).toBe('PERFIL_PACIENTE');
    expect(declineReasonFrom('HORARIO')).toBe('HORARIO');
  });

  it('REASON após o declínio não agenda nem cancela nada (a gravação é do caso de uso)', () => {
    const st: R01State = { ...firing('C0', 'R'), declined: true };
    expect(on({ type: 'REASON', reason: 'HORARIO' }, st, ctx())).toEqual({ schedule: [], cancel: [] });
  });
});

describe('Régua 01 — instância já encerrada', () => {
  it('qualquer evento sobre instância encerrada vira plano vazio', () => {
    const st: R01State = { ...firing('C0'), ended: true };
    expect(on({ type: 'APPLIED' }, st, ctx())).toEqual({ schedule: [], cancel: [] });
    expect(on({ type: 'DECLINED' }, st, ctx())).toEqual({ schedule: [], cancel: [] });
  });
});
