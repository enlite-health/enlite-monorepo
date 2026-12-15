/**
 * T615 — o texto do aviso de cada versão é FIXO: o hash do texto es e pt-BR fica ao lado da versão. Mudou uma palavra
 * sem subir a versão (`aviso-2`) = vermelho. Também é aqui que mora o vínculo versão → cláusula de WhatsApp: versão
 * marcada `whatsapp: true` TEM a cláusula (e ela cita WhatsApp) nos dois idiomas; sem a marca, não tem.
 * Ao criar `aviso-2`: acrescentar a entrada em NOTICE_TEXT_KEY, o bucket em es/pt-BR e a linha aqui; o `aviso-1` NÃO se edita.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import esJson from '../locales/es.json';
import ptBRJson from '../locales/pt-BR.json';
import { NOTICE_TEXT_KEY, noticeTextKey } from '@domain/value-objects/prescreeningNotice';

type Tree = { [k: string]: string | Tree };
const get = (t: Tree, path: string): Tree | undefined => path.split('.').reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], t) as Tree | undefined;
const sha = (o: unknown) => createHash('sha256').update(JSON.stringify(o)).digest('hex');

/** version → sha256 do bucket (JSON, ordem das chaves) por idioma + se o texto tem a cláusula de WhatsApp. */
const PINNED: Record<string, { es: string; 'pt-BR': string; whatsapp: boolean }> = {
  'aviso-1': {
    es: '9e31bfbfdc51d3bed198ff0b4b6c1e8a6b5af206cd65dd2226a4a354b9f2e3ac',
    'pt-BR': '1418ba75e28417330d3e80dc448b6a3f45dccada9f4e58dc8fdd9ab662dadfe0',
    whatsapp: true,
  },
};

describe('aviso do pré-screening — texto fixo por versão', () => {
  it('toda versão mapeada tem hash fixado, e toda versão fixada está mapeada', () => {
    expect(Object.keys(NOTICE_TEXT_KEY).sort()).toEqual(Object.keys(PINNED).sort());
  });

  for (const version of Object.keys(PINNED)) {
    for (const lang of ['es', 'pt-BR'] as const) {
      const tree = (lang === 'es' ? esJson : ptBRJson) as unknown as Tree;
      const bucket = get(tree, noticeTextKey(version) ?? '');

      it(`${version} ${lang}: o texto existe e o hash é o fixado (mudar texto = subir a versão)`, () => {
        expect(bucket, `bucket de ${version} em ${lang}`).toBeDefined();
        expect(sha(bucket)).toBe(PINNED[version][lang]);
      });

      it(`${version} ${lang}: cláusula de WhatsApp presente ⇔ versão marcada whatsapp`, () => {
        const reminder = String(bucket?.reminder ?? '');
        expect(reminder.length > 0).toBe(PINNED[version].whatsapp);
        if (PINNED[version].whatsapp) expect(reminder).toContain('WhatsApp');
      });
    }
  }

  it('versão desconhecida, nula ou herdada do protótipo não tem texto', () => {
    for (const v of ['aviso-99', '', null, undefined, 'constructor', '__proto__']) expect(noticeTextKey(v)).toBeNull();
  });
});
