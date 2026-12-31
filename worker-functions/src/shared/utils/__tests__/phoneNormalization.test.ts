import {
  normalizePhoneAR, generatePhoneCandidates, toNationalAR, normalizePhoneBR, classifyOtpPhone, isAllowedOtpDestination, toStoredPhone, phoneHint, toValidStoredPhone } from '../phoneNormalization';

// ─── normalizePhoneAR ─────────────────────────────────────────────────────────

describe('normalizePhoneAR', () => {
  describe('entradas nulas ou vazias', () => {
    it('retorna "" para null', () => {
      expect(normalizePhoneAR(null)).toBe('');
    });

    it('retorna "" para undefined', () => {
      expect(normalizePhoneAR(undefined)).toBe('');
    });

    it('retorna "" para string vazia', () => {
      expect(normalizePhoneAR('')).toBe('');
    });

    it('retorna "" para string só com formatação (sem dígitos)', () => {
      expect(normalizePhoneAR('+ - ()')).toBe('');
    });
  });

  describe('10 dígitos (local Buenos Aires, sem prefixo)', () => {
    it('prepend 549 em número de 10 dígitos', () => {
      expect(normalizePhoneAR('1151265663')).toBe('5491151265663');
    });

    it('remove formatação antes de normalizar', () => {
      expect(normalizePhoneAR('11 5126-5663')).toBe('5491151265663');
    });
  });

  describe('11 dígitos começando com 54 (sem o 9 do móvel)', () => {
    it('insere 9 depois de 54 em número de 11 dígitos', () => {
      expect(normalizePhoneAR('54111265663')).toBe('549111265663');
    });
  });

  describe('12 dígitos começando com 54 mas não 549', () => {
    it('converte 541151265663 → 5491151265663', () => {
      expect(normalizePhoneAR('541151265663')).toBe('5491151265663');
    });
  });

  describe('13 dígitos começando com 549 (já canônico)', () => {
    it('retorna sem alteração o número já canônico', () => {
      expect(normalizePhoneAR('5491151265663')).toBe('5491151265663');
    });

    it('remove + do E.164 antes de verificar', () => {
      expect(normalizePhoneAR('+5491151265663')).toBe('5491151265663');
    });
  });

  describe('comprimentos incomuns (fallback sem conversão)', () => {
    it('retorna dígitos brutos para 8 dígitos', () => {
      expect(normalizePhoneAR('12345678')).toBe('12345678');
    });

    it('retorna dígitos brutos para 9 dígitos', () => {
      expect(normalizePhoneAR('123456789')).toBe('123456789');
    });

    it('retorna dígitos brutos para 14 dígitos', () => {
      expect(normalizePhoneAR('55119988877665')).toBe('55119988877665');
    });
  });

  describe('unicidade semântica — mesmo número em formatos diferentes normaliza igual', () => {
    const phoneVariants = [
      '1151265663',        // 10 dígitos
      '541151265663',      // 12 dígitos sem 9
      '5491151265663',     // 13 dígitos canônico
      '+5491151265663',    // E.164
      '54 9 11 5126-5663', // formatado
    ];

    it.each(phoneVariants)(
      'normalizePhoneAR("%s") → "5491151265663"',
      (variant) => {
        expect(normalizePhoneAR(variant)).toBe('5491151265663');
      }
    );
  });
});

// ─── generatePhoneCandidates ──────────────────────────────────────────────────

describe('generatePhoneCandidates', () => {
  it('retorna array vazio para string vazia', () => {
    expect(generatePhoneCandidates('')).toEqual([]);
  });

  it('inclui o canônico e variantes para um número de 10 dígitos', () => {
    const candidates = generatePhoneCandidates('1151265663');
    expect(candidates).toContain('5491151265663'); // canônico
    expect(candidates).toContain('1151265663');    // dígitos originais
  });

  it('inclui versões com e sem + para candidatos com ≥7 dígitos', () => {
    const candidates = generatePhoneCandidates('5491155261243');
    const hasPlus = candidates.some(c => c.startsWith('+'));
    const hasNoPlus = candidates.some(c => !c.startsWith('+') && c.length > 5);
    expect(hasPlus).toBe(true);
    expect(hasNoPlus).toBe(true);
  });

  it('retorna candidatos únicos (sem duplicatas)', () => {
    const candidates = generatePhoneCandidates('5491155261243');
    const withoutPlus = candidates.filter(c => !c.startsWith('+'));
    const unique = new Set(withoutPlus);
    expect(unique.size).toBe(withoutPlus.length);
  });

  it('filtra candidatos com menos de 7 dígitos', () => {
    // número inválido curto
    const candidates = generatePhoneCandidates('12345');
    expect(candidates.every(c => c.replace('+', '').length >= 7)).toBe(true);
  });
});

// ─── toNationalAR ─────────────────────────────────────────────────────────────

describe('toNationalAR', () => {
  describe('entradas nulas ou vazias', () => {
    it('devolve string vazia para null, undefined, vazio e sem dígitos', () => {
      expect(toNationalAR(null)).toBe('');
      expect(toNationalAR(undefined)).toBe('');
      expect(toNationalAR('')).toBe('');
      expect(toNationalAR('   ')).toBe('');
      expect(toNationalAR('sin numero')).toBe('');
    });
  });

  describe('remove o código de país argentino', () => {
    it('13 dígitos 549XXXXXXXXXX → 10 dígitos (o caso dos 81 nurses defeituosos)', () => {
      expect(toNationalAR('5491151265663')).toBe('1151265663');
    });

    it('12 dígitos 549XXXXXXXXX (interior) → 9 dígitos', () => {
      expect(toNationalAR('549351265663')).toBe('351265663');
    });

    it('12 dígitos 54XXXXXXXXXX (sem o 9 do móvel) → 10 dígitos', () => {
      expect(toNationalAR('541151265663')).toBe('1151265663');
    });

    it('11 dígitos 54XXXXXXXXX (sem o 9) → 9 dígitos', () => {
      expect(toNationalAR('54351265663')).toBe('351265663');
    });

    it('ignora formatação: +, espaços e hífens', () => {
      expect(toNationalAR('+54 9 11 5126-5663')).toBe('1151265663');
    });
  });

  describe('não mexe no que já está nacional', () => {
    it('10 dígitos (87% da base do Ana Care) passa intacto', () => {
      expect(toNationalAR('1151265663')).toBe('1151265663');
    });

    it('9 dígitos passa intacto', () => {
      expect(toNationalAR('351265663')).toBe('351265663');
    });
  });

  describe('conservador: só remove quando sobra comprimento nacional plausível', () => {
    it('número curto começando com 54 NÃO é mutilado', () => {
      // '54' aqui é o início do número local, não código de país
      expect(toNationalAR('5412345')).toBe('5412345');
    });

    it('8 dígitos começando com 54 passa intacto', () => {
      expect(toNationalAR('54123456')).toBe('54123456');
    });

    it('14+ dígitos (estrangeiro/malformado) passa intacto', () => {
      expect(toNationalAR('54911512656631')).toBe('54911512656631');
    });

    it('número que não começa com 54 passa intacto', () => {
      expect(toNationalAR('5511987654321')).toBe('5511987654321');
    });
  });

  describe('é o inverso de normalizePhoneAR para os formatos canônicos', () => {
    it('ida e volta preserva o número nacional', () => {
      const nacional = '1151265663';
      expect(toNationalAR(normalizePhoneAR(nacional))).toBe(nacional);
    });

    it('é idempotente — aplicar duas vezes não tira mais nada', () => {
      const once = toNationalAR('5491151265663');
      expect(toNationalAR(once)).toBe(once);
    });
  });
});

// ─── G1: destino de OTP só AR e BR ────────────────────────────────────────────

describe('classifyOtpPhone', () => {
  it.each([
    ['1151265663', { ok: true, country: 'AR', e164: '+5491151265663' }],
    ['+5491151265663', { ok: true, country: 'AR', e164: '+5491151265663' }],
    ['5511987654321', { ok: true, country: 'BR', e164: '+5511987654321' }],
    ['+55 11 98765-4321', { ok: true, country: 'BR', e164: '+5511987654321' }],
    ['551187654321', { ok: false, error: 'INVALID_PHONE' }],
    ['11987654321', { ok: false, error: 'PHONE_COUNTRY_NOT_SUPPORTED' }],
    // D-E revoga o G1 (só AR/BR): com '+' e DDI geográfico, qualquer país passa.
    ['+12025550123', { ok: true, country: 'INTL', ddi: '1', e164: '+12025550123' }],
    ['123', { ok: false, error: 'INVALID_PHONE' }],
  ])('%s', (entrada, esperado) => {
    expect(classifyOtpPhone(entrada)).toEqual(esperado);
  });
});

describe('normalizePhoneBR', () => {
  it('celular BR de 13 dígitos passa; fixo, curto e outro país viram ""', () => {
    expect(normalizePhoneBR('+55 (11) 98765-4321')).toBe('5511987654321');
    expect(normalizePhoneBR('551187654321')).toBe('');
    expect(normalizePhoneBR('5501987654321')).toBe('');
    expect(normalizePhoneBR('5491151265663')).toBe('');
    expect(normalizePhoneBR(null)).toBe('');
  });
});

describe('isAllowedOtpDestination', () => {
  it('aceita E.164 AR, BR e de outro país com DDI geográfico; recusa DDI não geográfico', () => {
    expect(isAllowedOtpDestination('+5491100000000')).toBe(true);
    expect(isAllowedOtpDestination('+5511900000000')).toBe(true);
    expect(isAllowedOtpDestination('+12025550123')).toBe(true);
    expect(isAllowedOtpDestination('+88216123456')).toBe(false);
  });
});

// ─── D-E: '+' explícito de outro país (change app-prestador-entrada-e-celular-internacional, F1) ─────────

describe('E.164 estrangeiro com + (DS-5)', () => {
  it.each([
    ['+6421234567', '6421234567'],
    ['6421234567', '5496421234567'],
    ['+541155550100', '5491155550100'],
    ['+5561999990001', '5561999990001'],
  ])('normalizePhoneAR(%s) = %s (com + e DDI ≠ 54 devolve os dígitos; sem + ou com +54, a regra de sempre)', (entrada, esperado) => {
    expect(normalizePhoneAR(entrada)).toBe(esperado);
  });

  it('generatePhoneCandidates: estrangeiro com + gera só {dígitos, +dígitos}, sem variante 549…', () => {
    expect(generatePhoneCandidates('+6421234567')).toEqual(['6421234567', '+6421234567']);
    expect(generatePhoneCandidates('+64212')).toEqual([]);
  });

  it('generatePhoneCandidates: sem + os candidatos são os de hoje (inclui a variante 549…)', () => {
    expect(generatePhoneCandidates('6421234567')).toEqual([
      '6421234567', '5496421234567', '546421234567', '+6421234567', '+5496421234567', '+546421234567',
    ]);
  });

  it.each([
    ['+5491155550100', '5491155550100'],
    ['+5561999990001', '5561999990001'],
    ['+6421234567', '+6421234567'],
    ['1155550100', '5491155550100'],
  ])('toStoredPhone(%s) = %s (AR/BR em dígitos, outro país +<dígitos>)', (entrada, esperado) => {
    expect(toStoredPhone(entrada)).toBe(esperado);
  });
});

describe('phoneHint (dica do celular: país + 4 últimos, nunca o número inteiro)', () => {
  it.each([
    ['5491155254242', '+54', '4242'], // AR gravado sem '+'
    ['1155254242', '+54', '4242'], // AR legado de 10 dígitos
    ['+5491155254242', '+54', '4242'],
    ['5511987654321', '+55', '4321'], // BR
    ['+6421234567', '+64', '4567'], // estrangeiro gravado com '+'
    ['+34612345678', '+34', '5678'],
  ])('phoneHint(%s) = { %s, %s }', (entrada, countryCode, last4) => {
    expect(phoneHint(entrada)).toEqual({ countryCode, last4 });
  });

  it.each([[null], [undefined], [''], ['abc'], ['123']])('phoneHint(%j) = null (sem dica, não oferece o claim)', (entrada) => {
    expect(phoneHint(entrada as never)).toBeNull();
  });
});

// Medido em prd (02/12): 14 envios ao Twilio Verify recusados com 60200 `Invalid parameter To`, todos com `+54954…`.
// Nenhum código de área AR começa por 5, então '549' + '54…' é o DDI 54 repetido: o número nunca pode sair para o canal.
describe('classifyOtpPhone: DDI 54 repetido (+54954…)', () => {
  it.each([
    ['+5454115555', '+ e 10 dígitos que começam por 54 (normalizePhoneAR prefixa 549)'],
    ['+545411555501', '+ 12 dígitos: o 549 vem de normalizePhoneAR e o 54 é a repetição'],
    ['5411555501', 'legado sem +, 10 dígitos que começam por 54'],
    ['545411555501', 'legado sem +, 12 dígitos 5454…'],
  ])('%s (%s) é INVALID_PHONE: nunca vira +54954…', (entrada) => {
    const r = classifyOtpPhone(entrada);
    expect(r).toEqual({ ok: false, error: 'INVALID_PHONE' });
    expect(isAllowedOtpDestination(`+${normalizePhoneAR(entrada)}`)).toBe(false); // o que o claim monta do telefone gravado
  });

  it('AR legado continua igual: BA, interior, com 54 simples e com +54 9', () => {
    expect(classifyOtpPhone('1155550100')).toEqual({ ok: true, country: 'AR', e164: '+5491155550100' });
    expect(classifyOtpPhone('541155550100')).toEqual({ ok: true, country: 'AR', e164: '+5491155550100' });
    expect(classifyOtpPhone('+5493515550100')).toEqual({ ok: true, country: 'AR', e164: '+5493515550100' });
    expect(classifyOtpPhone('2215550100')).toEqual({ ok: true, country: 'AR', e164: '+5492215550100' });
  });
});

describe('toValidStoredPhone: what may be saved as a worker phone', () => {
  it.each([
    ['+5455550100', 'missing area code'],
    ['+5495455550100', 'country code typed twice'],
    ['1555550100', 'local 15 prefix without area code'],
    ['+54111555550100', 'area code plus 15'],
    ['+54911555501', 'too short'],
    ['', 'empty'],
  ])('%s (%s) is not saved', (typed) => {
    expect(toValidStoredPhone(typed)).toBeNull();
  });

  it.each([
    ['+541155550100', '5491155550100'],
    ['+5491155550100', '5491155550100'],
    ['1155550100', '5491155550100'],
    ['+5493515550100', '5493515550100'],
    ['+5561999990001', '5561999990001'],
    ['+59891555010', '+59891555010'],
  ])('%s is saved as %s', (typed, stored) => {
    expect(toValidStoredPhone(typed)).toBe(stored);
  });
});
