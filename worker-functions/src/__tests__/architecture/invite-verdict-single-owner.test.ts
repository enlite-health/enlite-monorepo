/**
 * Spec 106, DF-10 / CA-7 — dono único do veredito de convite de vaga.
 * Reprova quando outra parte do código volta a decidir "pode receber o convite?" por conta própria.
 * Molde: merged-into-id-writers.test.ts. Cada regra tem CONTROLE POSITIVO: a MESMA função casadora recebe uma string
 * plantada e tem de acusar (instrumento cego = teste vermelho). A varredura lê código de produção (sem `__tests__`).
 */
import * as fs from 'fs';
import * as path from 'path';

const WF = path.resolve(__dirname, '../..', '..');
const SRC = path.join(WF, 'src');

function lista(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '__tests__') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) lista(full, out);
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}
const FONTES = lista(SRC);
const CONTEUDO = new Map(FONTES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
const base = (f: string) => path.basename(f);
const rel = (f: string) => path.relative(WF, f);

const GUARD = 'VacancyInviteGuard.ts';
const DECISORES = ['MessagingController.ts', 'VacancyAutoInviteHandler.ts'];

// ── casadores (cada um recebe nome + conteúdo e devolve as violações) ─────────────────────────────────────────────
/** (c) status/canal como literal no decisor. */
const literaisDeStatus = (nome: string, txt: string): string[] =>
  DECISORES.includes(nome) ? (txt.match(/'REGISTERED'|'INCOMPLETE_REGISTER'|messaging_channel/g) ?? []) : [];
/** (b) `messaging_opt_out` cru no decisor. */
const optOutCru = (nome: string, txt: string): string[] =>
  DECISORES.includes(nome) ? (txt.match(/messaging_opt_out/g) ?? []) : [];
/** (a) janela de convite em arquivo que lê o log de envios, fora do guard. */
const JANELA = /INTERVAL\s+'\d+\s+days?'|\*\s*INTERVAL\s+'1\s+day'|\*\s*INTERVAL\s+'1\s+hour'/g;
const janelaForaDoGuard = (nome: string, txt: string): string[] =>
  nome !== GUARD && txt.includes('whatsapp_bulk_dispatch_logs') ? (txt.match(JANELA) ?? []) : [];
/** (d) declaração de MAX_PENDING_AGE_DAYS. */
const declaraMaxPending = (_n: string, txt: string): string[] => txt.match(/\bMAX_PENDING_AGE_DAYS\s*=[^=]/g) ?? [];
/** (e) declaração de liveInviteReservationSql. */
const declaraLive = (_n: string, txt: string): string[] =>
  txt.match(/export\s+(?:function|const)\s+liveInviteReservationSql\b/g) ?? [];
/** (f) decifrar o WhatsApp fora do dono do "número que recebe". */
const decifraWhatsapp = (nome: string, txt: string): string[] =>
  nome !== 'deliveryPhone.ts' ? (txt.match(/decrypt\(\s*[\w.]*whatsapp_phone_encrypted/g) ?? []) : [];
/** (g) code_post/code_pre fora do guard. */
const codePostFora = (nome: string, txt: string): string[] =>
  nome !== GUARD ? (txt.match(/\bcode_(?:post|pre)\b/g) ?? []) : [];

// Allowlist nomeada com motivo — arquivos que leem o log de envios com janela por OUTRO motivo (não é convite de vaga).
const ALLOWLIST_JANELA: Record<string, string> = {
  'BulkDispatchTalentumIncompleteUseCase.ts': 'lembrete Talentum (janela própria de 24 h entre lembretes)',
  'BulkDispatchIncompleteWorkersUseCase.ts': 'undelivered 30 d (cap de não entregues, não convite)',
};

const achados = (fn: (n: string, t: string) => string[], ignorar: string[] = []) =>
  FONTES.filter((f) => !ignorar.includes(base(f)))
    .map((f) => ({ f: rel(f), n: fn(base(f), CONTEUDO.get(f)!).length }))
    .filter((x) => x.n > 0);

describe('veredito de convite — dono único (spec 106, DF-10)', () => {
  it('o scanner lê o código de produção (contagem zero seria "não medi")', () => {
    expect(FONTES.length).toBeGreaterThan(300);
    for (const n of [GUARD, ...DECISORES, 'OutboxProcessor.ts', 'deliveryPhone.ts', 'outboxOutcome.ts', 'outboxStateSql.ts']) {
      expect(FONTES.filter((f) => base(f) === n)).toHaveLength(1);
    }
  });

  describe('controles positivos (a mesma função casadora acusa a string plantada)', () => {
    it('(c) literal de status e messaging_channel no decisor', () => {
      expect(literaisDeStatus('MessagingController.ts', "if (status === 'REGISTERED') {}").length).toBe(1);
      expect(literaisDeStatus('VacancyAutoInviteHandler.ts', 'SELECT messaging_channel FROM workers').length).toBe(1);
      expect(literaisDeStatus('OutraCoisa.ts', "'REGISTERED'").length).toBe(0);
    });
    it('(b) messaging_opt_out cru no decisor', () => {
      expect(optOutCru('MessagingController.ts', 'SELECT 1 FROM messaging_opt_out').length).toBe(1);
    });
    it('(a) janela em 3 formas, com o log de envios, fora do guard', () => {
      expect(janelaForaDoGuard('X.ts', "FROM whatsapp_bulk_dispatch_logs WHERE d > NOW() - INTERVAL '3 days'").length).toBe(1);
      expect(janelaForaDoGuard('X.ts', "FROM whatsapp_bulk_dispatch_logs WHERE d > NOW() - ($1 * INTERVAL '1 day')").length).toBe(1);
      expect(janelaForaDoGuard('X.ts', "FROM whatsapp_bulk_dispatch_logs WHERE d > NOW() - ($1 * INTERVAL '1 hour')").length).toBe(1);
      expect(janelaForaDoGuard(GUARD, "FROM whatsapp_bulk_dispatch_logs WHERE d > NOW() - INTERVAL '3 days'").length).toBe(0);
      expect(janelaForaDoGuard('X.ts', "FROM outra_tabela WHERE d > NOW() - INTERVAL '3 days'").length).toBe(0);
    });
    it('(d) segunda declaração de MAX_PENDING_AGE_DAYS', () => {
      expect(declaraMaxPending('OutboxProcessor.ts', `const MAX_PENDING_AGE_DAYS${' ='} 7;`).length).toBe(1);
      expect(declaraMaxPending('x.ts', '${MAX_PENDING_AGE_DAYS} * INTERVAL').length).toBe(0);
    });
    it('(e) segunda declaração de liveInviteReservationSql, atribuída a VacancyInviteReservation.ts', () => {
      const plantado = `export function ${'liveInviteReservationSql'}(a: string) { return a; }`;
      expect(declaraLive('VacancyInviteReservation.ts', plantado).length).toBe(1);
      expect(declaraLive('x.ts', `export const ${'liveInviteReservationSql'} = (a: string) => a;`).length).toBe(1);
    });
    it('(f) decifrar o WhatsApp fora do deliveryPhone.ts', () => {
      expect(decifraWhatsapp('MessagingController.ts', 'await enc.decrypt(whatsapp_phone_encrypted)').length).toBe(1);
      expect(decifraWhatsapp('OutboxProcessor.ts', 'this.encryptionService.decrypt(row.whatsapp_phone_encrypted)').length).toBe(1);
      expect(decifraWhatsapp('deliveryPhone.ts', 'enc.decrypt(row.whatsapp_phone_encrypted)').length).toBe(0);
    });
    it('(g) code_post numa string atribuída a VacancyMatchController.ts', () => {
      expect(codePostFora('VacancyMatchController.ts', "const sql = 'SELECT v.code_post FROM x'").length).toBe(1);
      expect(codePostFora(GUARD, 'code_post').length).toBe(0);
    });
  });

  describe('a árvore de produção', () => {
    it('(c) os decisores não têm literal de status nem messaging_channel', () => {
      expect(achados(literaisDeStatus)).toEqual([]);
    });
    it('(b) os decisores não leem messaging_opt_out cru', () => {
      expect(achados(optOutCru)).toEqual([]);
    });
    it('(a) nenhum arquivo fora do guard decide janela de convite sobre o log de envios (allowlist nomeada)', () => {
      expect(achados(janelaForaDoGuard, Object.keys(ALLOWLIST_JANELA))).toEqual([]);
      for (const nome of Object.keys(ALLOWLIST_JANELA)) {
        expect(FONTES.filter((f) => base(f) === nome)).toHaveLength(1); // allowlist não apodrece
      }
    });
    it('(d) MAX_PENDING_AGE_DAYS declarado em exatamente 1 arquivo: domain/outboxOutcome.ts', () => {
      expect(achados(declaraMaxPending).map((x) => x.f)).toEqual(['src/modules/notification/domain/outboxOutcome.ts']);
    });
    it('(e) liveInviteReservationSql declarado em exatamente 1 arquivo: shared/database/outboxStateSql.ts', () => {
      expect(achados(declaraLive).map((x) => x.f)).toEqual(['src/shared/database/outboxStateSql.ts']);
    });
    it('(f) o número que recebe só é escolhido em shared/messaging/deliveryPhone.ts', () => {
      expect(achados(decifraWhatsapp)).toEqual([]);
    });
    it('(g) code_post/code_pre só aparecem em VacancyInviteGuard.ts', () => {
      expect(achados(codePostFora)).toEqual([]);
    });
  });
});
