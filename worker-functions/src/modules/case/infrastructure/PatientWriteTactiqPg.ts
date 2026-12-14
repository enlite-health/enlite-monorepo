import type { TactiqWrites } from '../application/ports/PatientWritePort';

/**
 * Escritas de `tactiq_links`, `tactiq_link_secrets` e `tactiq_oauth_states` (dono `patient`). O SQL veio, sem mudança, do
 * `TactiqLinkRepository` de matching (T301); o executor é o do chamador (DF-9).
 */
export const tactiqWrites: TactiqWrites = {
  async upsertLinked(input, ex) {
    await ex.query(
      `WITH l AS (
         INSERT INTO tactiq_links (host_email, firebase_uid, status, client_id, linked_at, last_check_at,
                                   last_check_outcome, status_changed_at, last_notified_status, missing_since)
         VALUES ($1, $2, 'linked', $4, $5, $5, 'linked', $5, 'linked', NULL)
         ON CONFLICT (lower(host_email)) DO UPDATE SET
           firebase_uid = EXCLUDED.firebase_uid,
           status = 'linked',
           client_id = EXCLUDED.client_id,
           linked_at = EXCLUDED.linked_at,
           last_check_at = EXCLUDED.last_check_at,
           last_check_outcome = 'linked',
           status_changed_at = CASE WHEN tactiq_links.status <> 'linked' THEN EXCLUDED.status_changed_at ELSE tactiq_links.status_changed_at END,
           last_notified_status = 'linked',
           missing_since = NULL
         RETURNING id)
       INSERT INTO tactiq_link_secrets (link_id, refresh_token_encrypted, updated_at)
       SELECT id, $3, $5 FROM l
       ON CONFLICT (link_id) DO UPDATE SET refresh_token_encrypted = EXCLUDED.refresh_token_encrypted, updated_at = EXCLUDED.updated_at`,
      [input.email.toLowerCase(), input.uid, input.tokenEncrypted, input.clientId, input.now],
    );
  },

  async insertBrokenFromRejection(input, ex) {
    const { rowCount } = await ex.query(
      `WITH ins AS (
         INSERT INTO tactiq_links (host_email, firebase_uid, status, client_id, linked_at, last_check_at,
                                   last_check_outcome, status_changed_at, last_notified_status, missing_since)
         VALUES ($1, $2, 'broken', $4, NULL, $5, 'unauthorized', $5, NULL, $5)
         ON CONFLICT (lower(host_email)) DO NOTHING
         RETURNING id),
       dead AS (
         SELECT l.id FROM tactiq_links l
          WHERE lower(l.host_email) = lower($1) AND l.status IN ('broken', 'wrong_account')
            AND EXISTS (SELECT 1 FROM (SELECT e.kind, e.reason FROM admission_events e
                                        WHERE lower(e.host_email) = lower($1) AND e.kind = ANY($6::text[])
                                        ORDER BY e.at DESC, e.id DESC LIMIT 1) d
                         WHERE d.kind = $7 OR d.reason = 'invalid_grant')),
       target AS (SELECT id FROM ins UNION ALL SELECT id FROM dead)
       INSERT INTO tactiq_link_secrets (link_id, refresh_token_encrypted, updated_at)
       SELECT id, $3, $5 FROM target
       ON CONFLICT (link_id) DO UPDATE SET refresh_token_encrypted = EXCLUDED.refresh_token_encrypted, updated_at = EXCLUDED.updated_at`,
      [
        input.email.toLowerCase(), input.uid, input.tokenEncrypted, input.clientId, input.now,
        ['tactiq_link.broken', 'tactiq_link.wrong_account', 'tactiq_link.recheck_dead'], 'tactiq_link.recheck_dead',
      ],
    );
    return (rowCount ?? 0) > 0;
  },

  async rotateToken(email, tokenEncrypted, ex) {
    await ex.query(
      `UPDATE tactiq_link_secrets s SET refresh_token_encrypted = $2, updated_at = now()
         FROM tactiq_links l
        WHERE l.id = s.link_id AND lower(l.host_email) = lower($1) AND l.status = 'linked'`,
      [email, tokenEncrypted],
    );
  },

  async rotateTokenIfUnchanged(linkId, oldEncrypted, newEncrypted, ex) {
    const { rowCount } = await ex.query(
      `UPDATE tactiq_link_secrets SET refresh_token_encrypted = $3, updated_at = now()
        WHERE link_id = $1 AND refresh_token_encrypted = $2`,
      [linkId, oldEncrypted, newEncrypted],
    );
    return (rowCount ?? 0) > 0;
  },

  async reactivate(linkId, now, ex) {
    const { rowCount } = await ex.query(
      `UPDATE tactiq_links
          SET status = 'linked', status_changed_at = $2, missing_since = NULL, last_check_at = $2,
              last_check_outcome = 'ok', last_notified_status = 'linked'
        WHERE id = $1 AND status IN ('broken', 'wrong_account')`,
      [linkId, now],
    );
    return (rowCount ?? 0) > 0;
  },

  async recordCheck(email, outcome, now, ex) {
    await ex.query(`UPDATE tactiq_links SET last_check_at = $2, last_check_outcome = $3 WHERE lower(host_email) = lower($1)`, [email, now, outcome]);
  },

  async degrade(email, to, outcome, now, ex) {
    const { rowCount } = await ex.query(
      `UPDATE tactiq_links
          SET status = $2, status_changed_at = $3, missing_since = $3, last_check_at = $3, last_check_outcome = $4
        WHERE lower(host_email) = lower($1) AND status = 'linked'`,
      [email, to, now, outcome],
    );
    return (rowCount ?? 0) > 0;
  },

  async claimNotification(email, reason, ex) {
    const { rowCount } = await ex.query(
      `UPDATE tactiq_links SET last_notified_status = $2
        WHERE lower(host_email) = lower($1) AND last_notified_status IS DISTINCT FROM $2`,
      [email, reason],
    );
    return (rowCount ?? 0) > 0;
  },

  async insertOAuthState(input, ex) {
    await ex.query(`DELETE FROM tactiq_oauth_states WHERE expires_at < $1::timestamptz - interval '1 day'`, [input.now]);
    await ex.query(
      `INSERT INTO tactiq_oauth_states (state_hash, firebase_uid, host_email, code_verifier_encrypted, expires_at, created_at)
       VALUES ($1, $2, lower($3), $4, $5, $6)`,
      [input.stateHash, input.uid, input.email, input.verifierEncrypted, input.expiresAt, input.now],
    );
  },

  async consumeOAuthState(stateHash, now, ex) {
    const { rows } = await ex.query(
      `UPDATE tactiq_oauth_states SET consumed_at = $2
        WHERE state_hash = $1 AND consumed_at IS NULL AND expires_at > $2
        RETURNING firebase_uid, host_email, code_verifier_encrypted`,
      [stateHash, now],
    );
    return rows[0] ?? null;
  },
};
