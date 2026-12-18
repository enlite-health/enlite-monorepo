import { HmacActionTokens } from '../HmacActionTokens';
import { ACTION_TOKEN_TTL_SECONDS } from '../../domain/actionToken';

const STEP = '3f2b8c1e-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-01T12:00:00Z');
const tokens = new HmacActionTokens('segredo-so-de-teste');

describe('HmacActionTokens (DF-21)', () => {
  it('emite e verifica: devolve o payload com exp = agora + 7 d', () => {
    const t = tokens.issue(STEP, 'declinar', NOW);
    const r = tokens.verify(t, NOW);
    expect(r).toEqual({
      ok: true,
      payload: expect.objectContaining({ stepId: STEP, action: 'declinar', exp: NOW.getTime() / 1000 + ACTION_TOKEN_TTL_SECONDS }),
    });
  });

  it('dois tokens do mesmo passo e ação diferem (nonce)', () => {
    expect(tokens.issue(STEP, 'baixa', NOW)).not.toBe(tokens.issue(STEP, 'baixa', NOW));
  });

  it('corpo adulterado (troca a ação) -> BAD_SIGNATURE', () => {
    const [body, sig] = tokens.issue(STEP, 'motivo', NOW).split('.');
    const j = JSON.parse(Buffer.from(body, 'base64url').toString());
    const forjado = `${Buffer.from(JSON.stringify({ ...j, a: 'baixa' })).toString('base64url')}.${sig}`;
    expect(tokens.verify(forjado, NOW)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
  });

  it('assinado com outro segredo -> BAD_SIGNATURE', () => {
    const t = new HmacActionTokens('outro-segredo').issue(STEP, 'baixa', NOW);
    expect(tokens.verify(t, NOW)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
  });

  it.each(['', 'sem-ponto', 'a.b.c', '.', 'x.'])('forma inválida %j -> MALFORMED', (t) => {
    expect(tokens.verify(t, NOW)).toEqual({ ok: false, reason: 'MALFORMED' });
  });

  it('expirado (> 7 d) -> EXPIRED, só depois de conferir a assinatura', () => {
    const t = tokens.issue(STEP, 'baixa', NOW);
    const depois = new Date(NOW.getTime() + (ACTION_TOKEN_TTL_SECONDS + 1) * 1000);
    expect(tokens.verify(t, depois)).toEqual({ ok: false, reason: 'EXPIRED' });
    expect(new HmacActionTokens('outro').verify(t, depois)).toEqual({ ok: false, reason: 'BAD_SIGNATURE' });
  });

  it('segredo vazio é recusado na construção (falha fechada)', () => {
    expect(() => new HmacActionTokens('')).toThrow();
  });
});
