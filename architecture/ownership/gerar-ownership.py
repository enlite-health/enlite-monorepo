#!/usr/bin/env python3
"""Gera architecture/ownership.json (tabela -> dono, rota -> dono). Deterministico: so le `entradas/`, sem rede, sem banco.
Uso (da raiz do repo): python3 -I architecture/ownership/gerar-ownership.py > architecture/ownership.json

Entradas (copias das evidencias da change decompor-worker-functions, ebrain specs/decompor-worker-functions/evidencias/):
  entradas/tabelas-vivas.json  <- tables.json (gerar-tables-json.py sobre o oraculo: 523 .sql de worker-functions/migrations aplicadas)
  entradas/rotas-por-dono.md   <- rotas-por-dono.md (T101, origin/main b8709924)
Dono da tabela = regra por nome do classify.py (T103) + D870 por cima (inventario-dominios.md §"Dono D870 das 32").
Dono da rota   = coluna `dono` do inventario T101, sem reinterpretar. `INCERTO` vira owner null + pendencia (nao se inventa dono).
"""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))

# classify.py (T103): primeira regex que casa; sem match = FORA-DOS-13.
RULES = [
    ('phi', r'^public\.(patient_diagnoses|patient_therapeutic_project|patient_tp_|therapeutic_|clickup_diagnosis_labels|daily_report_answer|daily_report_scale)|^terminology\.'),
    ('payer', r'^public\.(insurance_|patient_insurance_verified|axonico_|anacare_patient_month|shift_hours_validation|anacare_sync_run|contracted_service_contract|contracted_service_authorization)'),
    ('permission', r'^(public|iam)\.(permissions|permission_groups|group_permissions|group_country_scopes|user_groups|permission_audit_log)$|^iam\.(country_feature|group_simulations|permission_group_changes|rollout_state|area_membership|permission_audit_log)'),
    ('audit', r'^public\.resource_access_log|^iam\.contact_access_log'),
    ('auth', r'^(public|iam)\.(users|tenants|otp_|account_link_events|webhook_partners|worker_devices|rate_limit_counters)|^iam\.person'),
    ('consent', r'^public\.messaging_opt_out'),
    ('notification', r'^public\.(messaging_|message_template|notification|whatsapp_bulk|funnel_stage_message|worker_reminder_state|worker_message_audit|domain_events|presentation_invite|interview_invite_skips|coordination_alert|itinerary_uncovered_alert)'),
    ('media', r'^public\.(stored_files|patient_photo)'),
    ('patient', r'^public\.(_?patient|patients|admission_|contracted_service|service_shift_template|service_exit_reasons|itinerary_daily_run|daily_reports|ana_care_patient_document|coordinators|coordinator_weekly)'),
    ('scheduler', r'^public\.(calendar_watch_|job_posting|encuadre|enquadre_|interview_|wja_|publications|prescreening_event_receipt|vacancy_|worker_job_application|worker_blocked_applications|worker_placement_audits)'),
    ('provider', r'^public\.(worker|workers|blacklist|dedup_dismissed|talentum_prescreening|talentum_questions)'),
    ('profile', r'^(public|iam)\.(user_departments|staff_presence)'),
]
FORA = 'FORA-DOS-13'

# D870: as 32 tabelas FORA-DOS-13. (dono, destino|None, tabelas). `device_type_aliases` e inferida (D870 nomeia so device_types).
D870 = [
    ('FORA-DOS-13', 'banco-sol', 'avisos_enviados medicoes pedido_atitudes pedido_eventos pedido_origens pedidos reporte_veredictos reportes veredicto_achados veredictos', 'agentes'),
    ('FORA-DOS-13', 'banco-luz', 'luz_prueba_turnos', 'agentes'),
    ('patient', None, 'conversation_message_attachments conversation_message_mentions conversation_messages conversation_read_marks conversations '
                     'device_types device_type_aliases service_types service_team_contact_log tactiq_link_secrets tactiq_links tactiq_oauth_states', 'public'),
    ('scheduler', None, 'ai_prompts ai_prompt_audit_log', 'public'),
    ('payer', None, 'anacare_directory_snapshot', 'public'),
    ('provider', None, 'talentum_webhook_alarm_state talentum_webhook_divergences talentum_webhook_inbox', 'public'),
    ('FORA-DOS-13', 'DROP', 'import_jobs service_type_aliases source_field_map', 'public'),
]
OVERRIDE = {f'{sch}.{t}': (o, dest) for o, dest, ts, sch in D870 for t in ts.split()}

# Tabelas que nenhuma fonte decide. Entram com owner null + motivo; o teste trava a lista (nao cresce em silencio).
PENDENTES_TABELA = {
    'public.pathology_types': 'fora das 32 da D870 e sem regra no classify.py; catalogo depreciado pela migration 418; dono nao decidido',
}


def tabelas(live):
    miss = sorted(set(OVERRIDE) - set(live))
    if miss:
        sys.exit(f'D870 cita tabela que nao existe no oraculo: {miss}')
    out = {}
    for t in live:
        base = next((o for o, rx in RULES if re.search(rx, t)), FORA)
        if t in OVERRIDE:
            o, dest = OVERRIDE[t]
            e = {'owner': o, 'origem': 'D870'}
            if dest:
                e['destino'] = dest
        elif t in PENDENTES_TABELA:
            e = {'owner': None, 'origem': 'pendente', 'pendencia': PENDENTES_TABELA[t]}
        else:
            e = {'owner': base, 'origem': 'classify'}
            if base == FORA:
                sys.exit(f'{t}: FORA-DOS-13 sem D870 nem pendencia')
        e['extracted'] = False
        out[t] = e
    return out


# Rotas que o inventario T101 (origin/main b8709924) ainda lista e que ja saíram de origin/main (verificado: git diff b8709924..origin/main).
REMOVIDAS = {('POST', '/analytics/dedup/run'): '#981 / D923: rotina de dedup automatica removida'}

ROW = re.compile(r'^\| (\d+) \| (\w+) \| `([^`]+)` \| `([^`]+)` \| (.*?) \| (.*) \|$')


def rotas(md):
    out = []
    for ln in md.splitlines():
        m = ROW.match(ln)
        if not m:
            continue
        _, verbo, path, decl, dono, nota = m.groups()
        if (verbo, path) in REMOVIDAS:
            continue
        # jobs-only.ts e outro processo (Cloud Run proprio): mesmo caminho em outro entry nao e "dois donos".
        e = {'entry': 'jobs-only' if 'src/jobs-only.ts:' in decl else 'index', 'method': verbo, 'path': path, 'declaracao': decl}
        if dono.startswith('INCERTO'):
            e.update(owner=None, pendencia=dono[len('INCERTO:'):].strip())
        else:
            e['owner'] = dono
        out.append(e)
    return out


def main():
    d = json.load(open(os.path.join(HERE, 'entradas/tabelas-vivas.json')))
    md = open(os.path.join(HERE, 'entradas/rotas-por-dono.md'), encoding='utf-8').read()
    doc = {
        'versao': 1,
        'fonte': {'migrations_sql': d['migrations_sql'], 'rotas': 'T101 origin/main b8709924', 'gerador': 'architecture/ownership/gerar-ownership.py'},
        'tables': tabelas(sorted(d['live'])),
        'routes': rotas(md),
    }
    json.dump(doc, sys.stdout, indent=1, ensure_ascii=False)
    sys.stdout.write('\n')


if __name__ == '__main__':
    main()
