import { deliveryPhoneOf } from '../deliveryPhone';

describe('deliveryPhoneOf — um dono para "qual número recebe"', () => {
  const dec = (v: string) => ({ decrypt: jest.fn().mockResolvedValue(v) });
  it('WhatsApp decifrado vence o phone', async () => {
    expect(await deliveryPhoneOf({ whatsapp_phone_encrypted: 'c', phone: '+5491100000001' }, dec('+5491155550000'))).toBe('+5491155550000');
  });
  it('decifrado vazio cai no phone (regra de hoje do envio)', async () => {
    expect(await deliveryPhoneOf({ whatsapp_phone_encrypted: 'c', phone: '+5491100000001' }, dec(''))).toBe('+5491100000001');
  });
  it('sem cifra: usa o phone e não decifra', async () => {
    const enc = dec('x');
    expect(await deliveryPhoneOf({ whatsapp_phone_encrypted: null, phone: '+5491100000001' }, enc)).toBe('+5491100000001');
    expect(enc.decrypt).not.toHaveBeenCalled();
  });
  it('D3: erro do KMS NÃO é capturado — a exceção sobe, nunca cai no phone', async () => {
    const enc = { decrypt: jest.fn().mockRejectedValue(new Error('KMS down')) };
    await expect(deliveryPhoneOf({ whatsapp_phone_encrypted: 'c', phone: '+5491100000001' }, enc)).rejects.toThrow('KMS down');
  });
  it('nada em lugar nenhum → vazio', async () => {
    expect(await deliveryPhoneOf({ whatsapp_phone_encrypted: null, phone: null }, dec(''))).toBe('');
  });
});
