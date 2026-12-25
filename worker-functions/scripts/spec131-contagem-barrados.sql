-- Spec 131 (T108): contagem de barrados por fn_worker_missing_fields, antes/depois da migration 626.
-- SÓ para Postgres descartável (stack local `spec131`): o bloco 1 apaga e recria a massa sintética `w131-NN`.
-- Nunca rodar em prd/stage. Contagens apenas (sem PII); \set VERBOSITY terse porque o DETAIL de erro ecoa a linha.
--   uso: psql -v ON_ERROR_STOP=1 -v label=antes -f spec131-contagem-barrados.sql   (como superuser; a contagem troca para enlite_app)
-- Pressupõe o papel `enlite_app` com SELECT nas 4 tabelas (o driver da T108 cria).
\set VERBOSITY terse
\pset format unaligned
\pset tuples_only on
RESET ROLE;
SET statement_timeout = '120s';

-- 1. Semente: W1-W8 de evidencias/w0-dba-626.md §5 + 42 completas (F09..F50) = 50 ids para o EXPLAIN. is_test=false.
--    W1 completa · W2 endereço+raio sem ponto · W3 sem área · W4 ponto (0,0) · W5 identidade '' · W6 única área apagada ·
--    W7 sem endereço e sem ponto (no schema real radius_km é NOT NULL, então "sem raio" não existe) · W8 sem linha em worker_documents.
DELETE FROM worker_availability WHERE worker_id IN (SELECT id FROM workers WHERE auth_uid LIKE 'w131-%');
DELETE FROM worker_documents    WHERE worker_id IN (SELECT id FROM workers WHERE auth_uid LIKE 'w131-%');
DELETE FROM worker_service_areas WHERE worker_id IN (SELECT id FROM workers WHERE auth_uid LIKE 'w131-%');
DELETE FROM workers WHERE auth_uid LIKE 'w131-%';

INSERT INTO workers (auth_uid, status, is_test, first_name_encrypted, last_name_encrypted, sex_encrypted, gender_encrypted,
                     birth_date_encrypted, document_number_encrypted, document_type, languages_encrypted, phone, phone_verification_waived_at,
                     profession, knowledge_level, title_certificate, years_experience,
                     experience_types, preferred_types, preferred_age_range)
SELECT 'w131-' || lpad(i::text, 2, '0'), 'INCOMPLETE_REGISTER', false,
       'W131 QA ' || CASE WHEN i <= 8 THEN 'W' || i ELSE 'F' || lpad(i::text, 2, '0') END, 'x', 'x', 'x', 'x', 'x', 'DNI', 'x',
       '54900' || lpad(i::text, 6, '0'), now(),
       'AT', 'x', 'x', 'x', ARRAY['x'], ARRAY['x'], ARRAY['x']
FROM generate_series(1, 50) AS i;

INSERT INTO worker_service_areas (worker_id, address_line, radius_km, latitude, longitude, deleted_at)
SELECT w.id,
       CASE WHEN n = 7 THEN NULL ELSE 'x' END, 20,
       CASE WHEN n IN (2, 7) THEN NULL WHEN n = 4 THEN 0 ELSE -34.6 END,
       CASE WHEN n IN (2, 7) THEN NULL WHEN n = 4 THEN 0 ELSE -58.4 END,
       CASE WHEN n = 6 THEN now() END
FROM (SELECT id, substring(auth_uid from 6)::int AS n FROM workers WHERE auth_uid LIKE 'w131-%') w
WHERE n <> 3;

INSERT INTO worker_documents (worker_id, identity_document_url, criminal_record_url, resume_cv_url, at_certificate_url)
SELECT w.id, CASE WHEN n = 5 THEN '' ELSE 'x' END, 'x', 'x', 'x'
FROM (SELECT id, substring(auth_uid from 6)::int AS n FROM workers WHERE auth_uid LIKE 'w131-%') w
WHERE n <> 8;

INSERT INTO worker_availability (worker_id, day_of_week, start_time, end_time, timezone)
SELECT id, 1, '09:00', '17:00', 'America/Argentina/Buenos_Aires' FROM workers WHERE auth_uid LIKE 'w131-%';

SET ROLE enlite_app;
SET statement_timeout = '120s';
SELECT '=== ' || :'label' || ' (' || current_user || ')';

-- W. tokens por semente (só W1-W8)
SELECT 'W' || substring(auth_uid from 6)::int || '|' || public.fn_worker_missing_fields(id)::text
FROM workers WHERE auth_uid ~ '^w131-0[1-8]$' ORDER BY auth_uid;

-- A. barrados (recorte: não mesclado, não teste)
SELECT 'A total=' || count(*) || ' barrados=' || count(*) FILTER (WHERE public.fn_worker_missing_fields(id) <> '[]'::jsonb)
FROM workers WHERE merged_into_id IS NULL AND is_test = false;

-- B. por token de área — DEPOIS: unlocated + areas == areas ANTES (mesmo total; só o motivo muda)
SELECT 'B ' || t || '=' || count(*) FROM workers w
  CROSS JOIN LATERAL jsonb_array_elements_text(public.fn_worker_missing_fields(w.id)) AS t
WHERE w.merged_into_id IS NULL AND w.is_test = false AND t LIKE 'worker_service_area%' GROUP BY t ORDER BY t;

-- C. delta esperado de R12: quem tem '' em documento obrigatório (rodar ANTES)
SELECT 'C com_doc_vazio=' || count(*) FROM worker_documents d JOIN workers w ON w.id = d.worker_id
WHERE w.merged_into_id IS NULL AND w.is_test = false
  AND (d.identity_document_url = '' OR d.criminal_record_url = ''
       OR (w.profession = 'AT' AND (d.resume_cv_url = '' OR d.at_certificate_url = '')));
RESET ROLE;
