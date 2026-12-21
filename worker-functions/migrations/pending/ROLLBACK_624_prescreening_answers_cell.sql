-- Par de rollback da migration 624. Só roda apontando o caminho (o runner não lê `pending/`).
-- Se a 624 estiver em schema_migrations, remover a linha à mão para poder reaplicar.
DELETE FROM iam.group_permissions WHERE permission_id IN (SELECT id FROM iam.permissions WHERE resource = 'prescreening_answers');
DELETE FROM iam.permissions WHERE resource = 'prescreening_answers';
