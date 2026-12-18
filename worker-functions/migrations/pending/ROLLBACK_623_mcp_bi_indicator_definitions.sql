-- ROLLBACK_623_mcp_bi_indicator_definitions.sql — par de rollback da migration 623.
-- Mora em `migrations/pending/`; so roda quando alguem aponta o caminho. Restaura o comentario anterior (NULL onde nao havia).
BEGIN;
COMMENT ON TABLE worker_job_applications IS $c$Candidaturas de workers a vagas - só permitido se documents_status = approved$c$;
COMMENT ON TABLE worker_job_application_stage_history IS NULL;
COMMENT ON TABLE workers IS $c$Workers (Acompañantes Terapéuticos e Cuidadores). Schema simplificado: apenas campos ativamente utilizados.$c$;
COMMENT ON TABLE worker_blocked_applications IS $c$Instrumentação de tentativas de postulação bloqueadas por assertWorkerCanApply. Sem FK para workers/job_postings — tolera merges e soft-deletes. Isolado dos triggers das migrations 183 e 189.$c$;
COMMENT ON TABLE patients IS $c$Uma linha = um paciente; o número do caso é o número do paciente, e a vaga é <paciente>#<ordinal> (nunca o número do paciente). status é o quadro A (paciente/admissão); o paciente sai de Admissão no lançamento da vaga, não no rascunho.$c$;
COMMENT ON TABLE admission_appointments IS $c$A booked admission-interview slot: patient + host + time + Meet/calendar refs. UNIQUE(host_email, slot_start) é a trava anti-corrida do nosso lado (defense-in-depth junto com o re-check ao vivo da agenda). host_email = e-mail da atendente atribuída quando ADMISSION_HOST_ROSTER_ENABLED=true; id da agenda do país quando false. host_display_name é SEMPRE o nome genérico da equipe — é o que o paciente vê, e a identidade da atendente nunca é exposta a ele. Migrations 252/256/283.$c$;
COMMENT ON TABLE job_postings IS $c$Vagas de trabalho disponíveis para workers$c$;
COMMENT ON TABLE enquadre_event_participants IS $c$Uma linha = um prestador na lista de um enquadre (enquadre_events). created_at = hora em que a pessoa entrou na lista (reconvocação conta de novo); added_by_uid = quem do time a adicionou. Para contar colocados: só participantes não removidos.$c$;
COMMENT ON TABLE enquadre_events IS $c$Evento de enquadre (spec 052): uma reunião de uma entrevistadora com N prestadores de uma vaga. O resultado do prestador mora em application_funnel_stage, não aqui.$c$;
COMMENT ON TABLE job_posting_audit_log IS $c$Append-only audit log de mutações em job_postings. NÃO confundir com domain_events (fila de integração) nem outbox (at-least-once delivery). Cada linha é imutável e registra um evento discreto de mudança.$c$;
COMMIT;
