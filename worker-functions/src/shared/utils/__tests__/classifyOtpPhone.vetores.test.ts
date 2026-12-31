/**
 * Vetores do celular (change app-prestador-entrada-e-celular-internacional, F1): o servidor roda as linhas `servidor` e `envio`.
 * O bloco abaixo é cópia LITERAL de evidencias/vetores-celular.tsv (a fonte); o hash do bloco confere com vetores-celular.sha256.
 * Números sintéticos; nenhum canal real é tocado (só a função pura classifyOtpPhone).
 */
import { classifyOtpPhone } from '../phoneNormalization';

const VETORES = `
VETORES-BEGIN
separar	5491155550100	NULL	AR	1155550100
separar	+5491155550100	NULL	AR	1155550100
separar	+54 9 11 5555-0100	NULL	AR	1155550100
separar	541155550100	NULL	AR	1155550100
separar	5493515550100	NULL	AR	3515550100
separar	549351555010	NULL	AR	351555010
separar	1155550100	BR	AR	1155550100
separar	5561999990001	NULL	BR	61999990001
separar	+5561999990001	AR	BR	61999990001
separar	5555999990001	NULL	BR	55999990001
separar	+59891555010	NULL	UY	91555010
separar	+34612555010	NULL	ES	612555010
separar	+14155550100	BR	US	4155550100
separar	NULL	BR	BR	VAZIO
separar	VAZIO	NULL	AR	VAZIO
separar	NULL	XX	AR	VAZIO
separar	123	UY	UY	VAZIO
separar	9999999999999	BR	BR	VAZIO
separar	551155550100	UY	UY	VAZIO
separar	5555550100	UY	UY	VAZIO
colar	+55 61 99999-0001	-	BR	61999990001
colar	+54 9 11 5555 0100	-	AR	1155550100
colar	+598 91 555 010	-	UY	91555010
colar	+1 415 555 0100	-	US	4155550100
colar	11 5555 0100	-	NULL	1155550100
colar	+999 123 456	-	NULL	999123456
envio	AR	1155550100	+5491155550100	-
envio	AR	11 5555-0100	+5491155550100	-
envio	BR	61999990001	+5561999990001	-
envio	US	4155550100	+14155550100	-
envio	UY	91555010	+59891555010	-
envio	NZ	21234567	+6421234567	-
servidor	+5491155550100	OK	+5491155550100
servidor	5491155550100	OK	+5491155550100
servidor	1155550100	OK	+5491155550100
servidor	+541155550100	OK	+5491155550100
servidor	+5561999990001	OK	+5561999990001
servidor	+14155550100	OK	+14155550100
servidor	+59891555010	OK	+59891555010
servidor	+6421234567	OK	+6421234567
servidor	+3581234567	OK	+3581234567
servidor	+34612555010	OK	+34612555010
servidor	6421234567	ERR	PHONE_COUNTRY_NOT_SUPPORTED
servidor	59891555010	ERR	PHONE_COUNTRY_NOT_SUPPORTED
servidor	+999123456789	ERR	INVALID_PHONE
servidor	+5511555550100	ERR	INVALID_PHONE
servidor	+549115555010099	ERR	INVALID_PHONE
servidor	+64212	ERR	INVALID_PHONE
servidor	+88216123456	ERR	INVALID_PHONE
VETORES-END
`;

const linhas = (tipo: string): string[][] =>
  VETORES.split('\n').filter((l) => l.startsWith(`${tipo}\t`)).map((l) => l.split('\t').slice(1));

describe('vetores do celular — servidor (classifyOtpPhone)', () => {
  const servidor = linhas('servidor');

  it('lê as 17 linhas do bloco', () => {
    expect(servidor).toHaveLength(17);
  });

  it.each(servidor)('%s → %s %s', (entrada, veredito, esperado) => {
    const r = classifyOtpPhone(entrada);
    if (veredito === 'OK') expect(r).toMatchObject({ ok: true, e164: esperado });
    else expect(r).toEqual({ ok: false, error: esperado });
  });
});

describe('vetores do celular — envio (o e164 que o app manda é aceito como está)', () => {
  const envio = linhas('envio');

  it('lê as 6 linhas do bloco', () => {
    expect(envio).toHaveLength(6);
  });

  it.each(envio)('%s %s → %s', (_iso, _campo, e164) => {
    expect(classifyOtpPhone(e164)).toMatchObject({ ok: true, e164 });
  });
});
