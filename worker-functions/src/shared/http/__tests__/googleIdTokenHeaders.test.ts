/**
 * Latência do servedBy (14/12): `googleIdTokenHeaders` pedia o ID token ao metadata server a CADA pedido porque
 * `GoogleAuth.getIdTokenClient()` devolve um `IdTokenClient` novo (sem token em cache) em toda chamada.
 * Sem rede: o `GoogleAuth` real roda, só o provedor de token (`getClient`) é dublê que conta as buscas.
 */
import { GoogleAuth } from 'google-auth-library';
import { googleIdTokenHeaders } from '../routeOwnership';

const jwt = (expSec: number): string => `h.${Buffer.from(JSON.stringify({ exp: expSec })).toString('base64')}.s`;
const inOneHour = (): number => Math.floor(Date.now() / 1000) + 3600;

function fakeAdc(): { fetchIdToken: jest.Mock } {
  const adc = { fetchIdToken: jest.fn(async (aud: string) => jwt(inOneHour()) + `.${aud}`) };
  jest.spyOn(GoogleAuth.prototype, 'getClient').mockResolvedValue(adc as never);
  return adc;
}

afterEach(() => jest.restoreAllMocks());

describe('googleIdTokenHeaders', () => {
  it('N pedidos para a mesma audience = 1 busca de token (cache até perto do exp)', async () => {
    const adc = fakeAdc();
    const headers = googleIdTokenHeaders();
    const out = await Promise.all([1, 2, 3].map(() => headers('https://patient'))); // concorrentes
    for (let i = 0; i < 20; i++) await headers('https://patient');
    expect(adc.fetchIdToken).toHaveBeenCalledTimes(1);
    expect(out[0].Authorization).toMatch(/^Bearer h\./);
  });

  it('audience diferente = token próprio', async () => {
    const adc = fakeAdc();
    const headers = googleIdTokenHeaders();
    await headers('https://a');
    await headers('https://b');
    await headers('https://a');
    expect(adc.fetchIdToken.mock.calls.map((c) => c[0])).toEqual(['https://a', 'https://b']);
  });

  it('token perto de expirar (< 5 min) é renovado', async () => {
    const adc = fakeAdc();
    adc.fetchIdToken.mockImplementation(async () => jwt(Math.floor(Date.now() / 1000) + 60));
    const headers = googleIdTokenHeaders();
    await headers('https://a');
    await headers('https://a');
    expect(adc.fetchIdToken).toHaveBeenCalledTimes(2);
  });

  it('falha na criação do cliente não fica em cache: o próximo pedido tenta de novo', async () => {
    const adc = fakeAdc();
    (GoogleAuth.prototype.getClient as unknown as jest.Mock).mockRejectedValueOnce(new Error('sem ADC'));
    const headers = googleIdTokenHeaders();
    await expect(headers('https://a')).rejects.toThrow('sem ADC');
    await expect(headers('https://a')).resolves.toBeDefined();
    expect(adc.fetchIdToken).toHaveBeenCalledTimes(1);
  });
});
