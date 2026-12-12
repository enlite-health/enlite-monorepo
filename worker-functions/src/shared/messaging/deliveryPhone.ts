/**
 * Dono único de "qual número recebe" (spec 106, DF-16 a): o WhatsApp decifrado, e só se vier vazio o `phone`.
 * NÃO captura: se o `decrypt` lança (KMS), a exceção sobe — nunca existe caminho "KMS falhou → usa o phone".
 */
export interface DeliveryPhoneSource {
  whatsapp_phone_encrypted: string | null;
  phone: string | null;
}

export interface PhoneDecrypter {
  decrypt(ciphertext: string | null | undefined): Promise<string>;
}

export async function deliveryPhoneOf(row: DeliveryPhoneSource, enc: PhoneDecrypter): Promise<string> {
  const whatsapp = row.whatsapp_phone_encrypted ? await enc.decrypt(row.whatsapp_phone_encrypted) : '';
  return whatsapp || row.phone || '';
}
