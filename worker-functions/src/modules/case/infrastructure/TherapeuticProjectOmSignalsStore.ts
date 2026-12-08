/**
 * TherapeuticProjectOmSignalsStore — persistência da lista de sinais da OM por versão do PTI (migration 601; D842, DC-19/DC-20).
 *
 * Único escritor de `therapeutic_project_om_options`; chamado por `TherapeuticProjectRepository.createVersion`.
 *   · `encrypt`  — FORA da transação (DC-20): `SELECT … FOR UPDATE` do paciente + `DB_POOL_MAX=5` não toleram chamada de rede dentro dela.
 *   · `write`    — DENTRO da transação, depois do INSERT da versão: valida item × plano gravado × escala OM e insere só ciphertext;
 *                  `edit` sem `omSignals` COPIA o ciphertext da origem (ids novos, 0 `encrypt`).
 * Privacidade: o rótulo só existe em memória entre o corpo e o `encrypt`; nunca vai a log, erro ou SQL (só parâmetro). Linha de lista nunca sofre UPDATE.
 */
import type { Pool, PoolClient } from 'pg';
import { KMSEncryptionService, KMS_DECRYPT_CONCURRENCY_LIMIT } from '@shared/security/KMSEncryptionService';
import { mapWithConcurrency } from '@shared/async/mapWithConcurrency';
import { OmSignals, OmSignalsItemInvalidError, type OmItemKind, type OmSignalsItemInput, type OmSignalsView } from '../domain/TherapeuticOmSignals';
import { OmSignalsEncryptionError } from './therapeuticProjectErrors';

/** O que a store exige do KMS (satisfeito por `KMSEncryptionService`; o e2e injeta um espião). */
export interface OmSignalsCipher {
  encrypt(plaintext: string): Promise<string | null>;
  decrypt(ciphertext: string): Promise<string>;
}

/** Lista já cifrada: um ciphertext por rótulo, na ordem escrita (posição = índice + 1). */
export interface EncryptedOmSignals {
  readonly items: readonly { readonly itemKind: OmItemKind; readonly itemId: string; readonly ciphertexts: readonly string[] }[];
}

/** Itens do plano GRAVADO da versão (a lista só pode apontar para eles). */
export interface PlanItemIds {
  readonly objectiveIds: ReadonlySet<string>;
  readonly activityIds: ReadonlySet<string>;
}

/** Tabela e coluna de cada tipo de item: fonte única do "este id é OM" (a MESMA regra da cascata: `daily_scale_code → answer_kind`). */
const OM_ITEM_TABLE: Readonly<Record<OmItemKind, string>> = {
  objective: 'therapeutic_specific_objectives',
  activity: 'therapeutic_activities',
};

export class TherapeuticProjectOmSignalsStore {
  constructor(private readonly cipher: OmSignalsCipher = new KMSEncryptionService()) {}

  /**
   * Valida o corpo (domínio) e cifra cada rótulo. `undefined` = campo ausente (nada a cifrar). Falha de regra → `OmSignalsInvalidError`;
   * KMS fora ou `null` → `OmSignalsEncryptionError('encrypt')`, antes de abrir qualquer transação.
   */
  async encrypt(input: readonly OmSignalsItemInput[] | undefined): Promise<EncryptedOmSignals | undefined> {
    if (input === undefined) return undefined;
    const signals = OmSignals.of(input);
    const labels = signals.items.flatMap((item, itemIndex) => item.labels.map((label) => ({ itemIndex, label })));
    const cipherOf = async (label: string): Promise<string> => {
      let encrypted: string | null;
      try {
        encrypted = await this.cipher.encrypt(label);
      } catch {
        throw new OmSignalsEncryptionError('encrypt');
      }
      if (encrypted === null) throw new OmSignalsEncryptionError('encrypt');
      return encrypted;
    };
    const ciphertexts = await mapWithConcurrency(labels, KMS_DECRYPT_CONCURRENCY_LIMIT, (l) => cipherOf(l.label));
    return {
      items: signals.items.map((item, itemIndex) => ({
        itemKind: item.itemKind,
        itemId: item.itemId,
        ciphertexts: labels.flatMap((l, i) => (l.itemIndex === itemIndex ? [ciphertexts[i]] : [])),
      })),
    };
  }

  /**
   * DENTRO da transação da versão `versionId` (já inserida). `encrypted` presente = exatamente esse conjunto; ausente = herdar da origem
   * (`editedFrom`, só em `edit`) ou nenhuma lista (`new`).
   */
  async write(cli: PoolClient, args: { versionId: string; editedFrom: string | null; encrypted: EncryptedOmSignals | undefined; plan: PlanItemIds }): Promise<void> {
    if (args.encrypted === undefined) return args.editedFrom === null ? undefined : this.copyFromOrigin(cli, args.versionId, args.editedFrom);
    await this.assertItemsAreOmAndInPlan(cli, args.encrypted, args.plan);
    for (const item of args.encrypted.items) {
      await cli.query(
        `INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, activity_id, position, label_encrypted)
         SELECT $1, $2, $3, t.ord::smallint, t.cipher FROM unnest($4::text[]) WITH ORDINALITY AS t(cipher, ord)`,
        [args.versionId, item.itemKind === 'objective' ? item.itemId : null, item.itemKind === 'activity' ? item.itemId : null, [...item.ciphertexts]],
      );
    }
  }

  /**
   * LEITURA decifrada, em lote: uma query por chamada e uma decifra por rótulo (concorrência limitada). QUEM CHAMA confere `patient_clinical:read`
   * ANTES — sem a célula esta função nem é chamada (a query não roda, o KMS não é tocado). Toda versão pedida tem entrada no mapa:
   * `[]` = "apurei: sem lista" (nunca `null`, que é "redigido" e só existe na borda).
   */
  async read(db: Pick<Pool | PoolClient, 'query'>, versionIds: readonly string[]): Promise<Map<string, OmSignalsView[]>> {
    const result = new Map<string, OmSignalsView[]>(versionIds.map((id) => [id, []]));
    if (versionIds.length === 0) return result;
    const { rows } = await db.query<{ pti_version_id: string; objective_id: string | null; activity_id: string | null; label_encrypted: string }>(
      `SELECT pti_version_id, objective_id, activity_id, label_encrypted FROM therapeutic_project_om_options
        WHERE pti_version_id = ANY($1::uuid[])
        ORDER BY pti_version_id, objective_id NULLS LAST, activity_id NULLS LAST, position`,
      [[...versionIds]],
    );
    const labels = await mapWithConcurrency(rows, KMS_DECRYPT_CONCURRENCY_LIMIT, async (r) => {
      try {
        return await this.cipher.decrypt(r.label_encrypted);
      } catch {
        throw new OmSignalsEncryptionError('decrypt');
      }
    });
    const grouped = new Map<string, { itemKind: OmItemKind; itemId: string; labels: string[] }>();
    rows.forEach((r, i) => {
      const itemKind: OmItemKind = r.objective_id === null ? 'activity' : 'objective';
      const itemId = (r.objective_id ?? r.activity_id) as string;
      const key = `${r.pti_version_id}|${itemKind}|${itemId}`;
      const known = grouped.get(key);
      const entry = known ?? { itemKind, itemId, labels: [] };
      if (known === undefined) {
        grouped.set(key, entry);
        result.get(r.pti_version_id)!.push(entry);
      }
      entry.labels.push(labels[i]);
    });
    return result;
  }

  /** `edit` sem `omSignals`: ciphertext, posição e item da origem para a versão nova (linhas novas; imutáveis como a origem). */
  private async copyFromOrigin(cli: PoolClient, versionId: string, sourceVersionId: string): Promise<void> {
    await cli.query(
      `INSERT INTO therapeutic_project_om_options (pti_version_id, objective_id, activity_id, position, label_encrypted)
       SELECT $1, objective_id, activity_id, position, label_encrypted FROM therapeutic_project_om_options WHERE pti_version_id = $2`,
      [versionId, sourceVersionId],
    );
  }

  /** `om_signals_item_invalid`: item fora do plano gravado OU que não é da escala OM. Só tipo e id no erro (nunca rótulo). */
  private async assertItemsAreOmAndInPlan(cli: PoolClient, encrypted: EncryptedOmSignals, plan: PlanItemIds): Promise<void> {
    const planOf: Record<OmItemKind, ReadonlySet<string>> = { objective: plan.objectiveIds, activity: plan.activityIds };
    for (const item of encrypted.items) {
      if (!planOf[item.itemKind].has(item.itemId)) throw new OmSignalsItemInvalidError(item.itemKind, item.itemId);
    }
    for (const kind of Object.keys(OM_ITEM_TABLE) as OmItemKind[]) {
      const ids = encrypted.items.filter((i) => i.itemKind === kind).map((i) => i.itemId);
      if (ids.length === 0) continue;
      const found = await cli.query<{ id: string }>(
        `SELECT item.id FROM ${OM_ITEM_TABLE[kind]} item
           JOIN daily_report_scales scale ON scale.code = item.daily_scale_code
          WHERE item.id = ANY($1::uuid[]) AND scale.answer_kind = 'MULTI_CHOICE'`,
        [ids],
      );
      const om = new Set(found.rows.map((r) => r.id));
      const bad = ids.find((id) => !om.has(id));
      if (bad !== undefined) throw new OmSignalsItemInvalidError(kind, bad);
    }
  }
}
