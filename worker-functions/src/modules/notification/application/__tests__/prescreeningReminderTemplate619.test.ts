/**
 * Migration 619 (spec 120, P-5): o lembrete do pré-screening usa o template UTILITY já aprovado
 * `talentum_incomplete_reminder_v2` (HX0d728597…). Este teste lê o SQL da migration e prova:
 * - o envio monta só {"1": nome} — o link da vaga que o use case ainda passa NÃO vai para a Twilio (o template tem 1 variável);
 * - o `body` (contrato de envio) e o `body_twilio` (texto aprovado) são o mesmo texto com a variável no mesmo lugar;
 * - o texto aprovado é o que a Content API devolveu em 16/12/2026 (literal abaixo, lido do HX0d728597…).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { extractPlaceholders } from '../StageTemplateEligibility';
import { TwilioMessagingService } from '../../infrastructure/TwilioMessagingService';

const sql = readFileSync(join(__dirname, '../../../../../migrations/619_prescreening_reminder_uses_utility_template.sql'), 'utf8');
const [body, bodyTwilio] = [...sql.matchAll(/\$body\$([\s\S]*?)\$body\$/g)].map((m) => m[1]);

const APPROVED_TEXT =
  '¡Hola {{1}}! Tu proceso de selección en EnLite quedó pendiente de completar. Ingresá a https://app.enlite.health para retomarlo. ¡Te esperamos!\n\n_Si no querés recibir más mensajes, respondé BAJA._';

describe('migration 619: lembrete do pré-screening no template utility', () => {
  it('aponta o slug do lembrete para o content_sid aprovado', () => {
    expect(sql).toContain("content_sid = 'HX0d728597bf03483534edf04a32f69a3b'");
    expect(sql).toContain("WHERE slug = 'prescreening_incomplete_reminder'");
  });

  it('o envio vira {"1": nome} — o link da vaga não sobra como 2ª variável', () => {
    expect(extractPlaceholders(body)).toEqual(['worker_name']);
    const vars = new TwilioMessagingService({} as never).mapToContentVariables(body, {
      worker_name: 'Persona Inventada',
      vacancy_link: 'https://app.enlite.health/vacantes/x/prescreening',
    });
    expect(vars).toEqual({ '1': 'Persona Inventada' });
  });

  it('body e body_twilio são o texto aprovado, com a variável no mesmo lugar', () => {
    expect(bodyTwilio).toBe(APPROVED_TEXT);
    expect(body.replace('{{worker_name}}', '{{1}}')).toBe(APPROVED_TEXT);
  });
});
