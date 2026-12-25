import {
  ACTION_TOKEN_TTL_SECONDS, decodeActionBody, encodeActionBody, isActionTokenExpired, LINK_ACTIONS,
  type ActionTokenPayload,
} from '../actionToken';

const P: ActionTokenPayload = {
  stepId: '3f2b8c1e-0000-4000-8000-000000000001', action: 'baixa', nonce: 'n-1', exp: 1_900_000_000,
};

describe('actionToken (DF-21): corpo do link do e-mail, sem telefone/e-mail/nome', () => {
  it('ida e volta preserva stepId, ação, nonce e exp', () => {
    expect(decodeActionBody(encodeActionBody(P))).toEqual(P);
  });

  it('o corpo codificado não carrega nenhum campo além dos 4', () => {
    const json = Buffer.from(encodeActionBody(P), 'base64url').toString('utf8');
    expect(Object.keys(JSON.parse(json)).sort()).toEqual(['a', 'e', 'n', 's']);
  });

  it.each([
    ['lixo', 'nao-e-base64-json'],
    ['json sem campos', Buffer.from('{}').toString('base64url')],
    ['ação desconhecida', Buffer.from(JSON.stringify({ s: P.stepId, a: 'apagar', n: 'x', e: 1 })).toString('base64url')],
    ['exp não numérico', Buffer.from(JSON.stringify({ s: P.stepId, a: 'baixa', n: 'x', e: 'amanha' })).toString('base64url')],
  ])('decodifica %s como null', (_nome, body) => {
    expect(decodeActionBody(body)).toBeNull();
  });

  it('as 4 ações do e-mail são declinar, motivo, agendar e baixa', () => {
    expect([...LINK_ACTIONS]).toEqual(['declinar', 'motivo', 'agendar', 'baixa']);
  });

  it('expira depois de exp e vale 7 dias', () => {
    expect(ACTION_TOKEN_TTL_SECONDS).toBe(7 * 86_400);
    expect(isActionTokenExpired(P, new Date((P.exp - 1) * 1000))).toBe(false);
    expect(isActionTokenExpired(P, new Date((P.exp + 1) * 1000))).toBe(true);
  });
});
