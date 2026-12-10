#!/usr/bin/env python3
"""Relatório semanal de enquadres (segunda a domingo, horário de Buenos Aires — a MESMA semana da tela /admin/enquadres) lido do Postgres de PRD.

Só contagens de prestador — nenhum nome, telefone ou texto de prestador sai daqui. Da EQUIPE sai só o primeiro nome
(users.display_name de quem convocou, via enquadre_event_participants.added_by_uid), para o recorte por pessoa.
Uso: relatorio.py [--semana AAAA-MM-DD] [--saida arquivo.html] [--enviar]
  --semana: qualquer dia da semana desejada (padrão: hoje em Buenos Aires). A semana vai de segunda a domingo.
  --enviar: manda o HTML anexo por e-mail (SendGrid) para REPORT_TO (1 a 5 endereços, separados por vírgula).
Imprime na saída padrão um resumo de uma linha por bloco (a Evidência) e grava o HTML.
Conexão: local sobe o cloud-sql-proxy e lê a senha por gcloud; com DB_SOCKET_DIR (Cloud Run Job) usa o socket
/cloudsql e a senha de DB_PASSWORD. O SQL e o HTML são os mesmos nos dois modos.
"""
import argparse, base64, datetime as dt, html, json, os, re, socket, subprocess, sys, time, urllib.error, urllib.request
from zoneinfo import ZoneInfo

TZ = "America/Argentina/Buenos_Aires"
PORTA = 5436  # 5432/5433 são "docker local" para os guards do infra
INSTANCIA = "enlite-prd:southamerica-west1:enlite-ar-db"
DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"]
CANAIS = ["whatsapp", "facebook", "instagram", "linkedin", "site"]

SQL = f"""
WITH r AS (
  SELECT ini, (ini::timestamp AT TIME ZONE '{TZ}') t0, ((ini + 7)::timestamp AT TIME ZONE '{TZ}') t1
    FROM (SELECT :'d'::date - (extract(isodow FROM :'d'::date)::int - 1) AS ini) w
), evs AS (
  -- enquadres REALIZADOS (starts_at) ou CRIADOS (created_at) na semana; o switch do HTML mostra um recorte de cada vez
  SELECT ev.id, ev.starts_at, ev.created_at, ev.event_code, ev.job_posting_id,
         ev.starts_at >= r.t0 AND ev.starts_at < r.t1 realizado, ev.created_at >= r.t0 AND ev.created_at < r.t1 criado
    FROM enquadre_events ev JOIN r ON (ev.starts_at >= r.t0 AND ev.starts_at < r.t1) OR (ev.created_at >= r.t0 AND ev.created_at < r.t1)
), etapas AS (
  -- prestador × vaga que entrou na coluna do Kanban na semana (1ª vez na semana, por coluna); a trilha não guarda quem
  -- moveu. Coluna = deriveKanbanColumn (worker-functions kanbanColumn.ts): INVITED + source 'manual' = Iniciados.
  (SELECT DISTINCT ON (h.application_id, k.e) k.e, h.created_at
     FROM worker_job_application_stage_history h JOIN r ON h.created_at >= r.t0 AND h.created_at < r.t1
     LEFT JOIN worker_job_applications w ON w.id = h.application_id
    CROSS JOIN LATERAL (SELECT CASE WHEN h.new_value = 'COMPLETED' THEN 'completados'
                                    WHEN h.new_value = 'PRE_SCREENING' THEN 'prescreening'
                                    WHEN h.new_value = 'INVITED' AND w.source = 'manual' THEN 'iniciados' END e) k
    WHERE h.field_name = 'application_funnel_stage' AND k.e IS NOT NULL
    ORDER BY h.application_id, k.e, h.created_at)
  UNION ALL
  -- Invitados = INVITED não manual COM mensagem enviada (sem messaged_at fica em Compatíveis): a hora é a do envio.
  -- Medido 07/12: o histórico INVITED não manual dá 2342 em 7 dias, messaged_at dá 977 — o histórico conta Compatíveis.
  SELECT 'invitados', w.messaged_at FROM worker_job_applications w JOIN r ON w.messaged_at >= r.t0 AND w.messaged_at < r.t1
   WHERE w.source IS DISTINCT FROM 'manual'
), conv AS (
  SELECT (p.created_at AT TIME ZONE '{TZ}')::date dia, extract(hour FROM p.created_at AT TIME ZONE '{TZ}')::int h, count(*) n
    FROM enquadre_event_participants p JOIN r ON p.created_at >= r.t0 AND p.created_at < r.t1
   GROUP BY 1, 2
), conv_p AS (
  SELECT (p.created_at AT TIME ZONE '{TZ}')::date dia, extract(hour FROM p.created_at AT TIME ZONE '{TZ}')::int h,
         split_part(coalesce(nullif(u.display_name, ''), '(sem nome)'), ' ', 1) quem, count(*) n
    FROM enquadre_event_participants p JOIN r ON p.created_at >= r.t0 AND p.created_at < r.t1
    LEFT JOIN users u ON u.firebase_uid = p.added_by_uid
   GROUP BY 1, 2, 3
), total AS (
  -- total de convocados a cada hora cheia, como o Marcel anota da tela: parte do total da tela no início da semana e
  -- soma toda convocação feita depois, para encuadre de QUALQUER semana (pedido dele, 03/12), menos as removidas.
  SELECT to_char(g.t AT TIME ZONE '{TZ}', 'YYYY-MM-DD"T"HH24') t,
         (SELECT count(*) FROM enquadre_event_participants p JOIN enquadre_events ev ON ev.id = p.event_id
           WHERE ev.starts_at >= r.t0 AND ev.starts_at < r.t1 AND p.created_at < r.t0
             AND NOT coalesce(p.release_kind = 'removed' AND p.released_at < r.t0, false))
       + (SELECT count(*) FROM enquadre_event_participants p WHERE p.created_at >= r.t0 AND p.created_at < g.t)
       - (SELECT count(*) FROM enquadre_event_participants p
           WHERE p.release_kind = 'removed' AND p.released_at >= r.t0 AND p.released_at < g.t) n
    FROM r, generate_series(r.t0, least(r.t1, date_trunc('hour', now()) + interval '1 hour'), interval '1 hour') g(t)
), lk AS (
  SELECT (a.created_at AT TIME ZONE '{TZ}')::date dia, extract(hour FROM a.created_at AT TIME ZONE '{TZ}')::int h,
         a.changes->'after'->>'channel' canal, a.job_posting_id
    FROM job_posting_audit_log a JOIN r ON a.created_at >= r.t0 AND a.created_at < r.t1
   WHERE a.field_name = 'social_short_links' AND a.changes->'before' = 'null'::jsonb
)
SELECT json_build_object(
  'inicio', (SELECT ini FROM r),
  'gerado', to_char(now() AT TIME ZONE '{TZ}', 'DD/MM/YYYY HH24:MI'),
  'agora', to_char(now() AT TIME ZONE '{TZ}', 'YYYY-MM-DD HH24:MI'),
  'eventos', (SELECT COALESCE(json_agg(x), '[]') FROM (
      SELECT realizado, criado, (starts_at AT TIME ZONE '{TZ}')::date dia_ev, count(*) n FROM evs GROUP BY 1, 2, 3) x),
  -- "depois" = entrou mais de 10 min após a criação do enquadre (medido 04/12: na criação é < 2 min; o resto, > 1 h)
  'participantes', (SELECT COALESCE(json_agg(x), '[]') FROM (
      SELECT e.realizado, e.criado, (e.starts_at AT TIME ZONE '{TZ}')::date dia_ev,
             (p.created_at AT TIME ZONE '{TZ}')::date dia_p, extract(hour FROM p.created_at AT TIME ZONE '{TZ}')::int h,
             p.created_at > e.created_at + interval '10 minutes' depois,
             split_part(coalesce(nullif(u.display_name, ''), '(sem nome)'), ' ', 1) quem, p.outcome, p.release_kind, count(*) n
        FROM evs e JOIN enquadre_event_participants p ON p.event_id = e.id AND p.release_kind IS DISTINCT FROM 'removed'
        LEFT JOIN users u ON u.firebase_uid = p.added_by_uid
       GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9) x),
  -- um item por enquadre: quando acontece, quando foi criado e as entradas de prestador agrupadas por dia e hora
  'por_evento', (SELECT COALESCE(json_agg(x ORDER BY x.inicio), '[]') FROM (
      SELECT e.realizado, e.criado, to_char(e.starts_at AT TIME ZONE '{TZ}', 'YYYY-MM-DD HH24:MI') inicio,
             to_char(e.created_at AT TIME ZONE '{TZ}', 'YYYY-MM-DD HH24:MI') criado_em, e.event_code codigo, jp.vacancy_number vaga,
             (SELECT COALESCE(json_agg(y ORDER BY y.dia, y.h), '[]') FROM (
                 SELECT (p.created_at AT TIME ZONE '{TZ}')::date dia, extract(hour FROM p.created_at AT TIME ZONE '{TZ}')::int h,
                        p.created_at > e.created_at + interval '10 minutes' depois, count(*) n
                   FROM enquadre_event_participants p WHERE p.event_id = e.id AND p.release_kind IS DISTINCT FROM 'removed'
                  GROUP BY 1, 2, 3) y) entradas
        FROM evs e LEFT JOIN job_postings jp ON jp.id = e.job_posting_id) x),
  'etapas', (SELECT COALESCE(json_agg(json_build_object('e', e, 'dia', dia, 'h', h, 'n', n)), '[]') FROM (
      SELECT e, (created_at AT TIME ZONE '{TZ}')::date dia, extract(hour FROM created_at AT TIME ZONE '{TZ}')::int h, count(*) n
        FROM etapas GROUP BY 1, 2, 3) y),
  'convocacoes', (SELECT COALESCE(json_agg(json_build_object('dia', dia, 'h', h, 'n', n)), '[]') FROM conv),
  'conv_pessoa', (SELECT COALESCE(json_agg(json_build_object('dia', dia, 'h', h, 'quem', quem, 'n', n)), '[]') FROM conv_p),
  'total', (SELECT json_agg(json_build_object('t', t, 'n', n) ORDER BY t) FROM total),
  'links', (SELECT COALESCE(json_agg(json_build_object('dia', dia, 'h', h, 'canal', canal, 'n', n, 'vagas', v)), '[]') FROM (
      SELECT dia, h, canal, count(*) n, count(DISTINCT job_posting_id) v FROM lk GROUP BY 1, 2, 3) y),
  'links_vagas', (SELECT count(DISTINCT job_posting_id) FROM lk)
);
"""


def porta_aberta():
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", PORTA)) == 0


def psql(conexao, senha, dia):
    out = subprocess.run(
        ["psql", conexao, "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=terse", "-v", f"d={dia}"],
        input=SQL, capture_output=True, text=True, env={**os.environ, "PGPASSWORD": senha})
    if out.returncode:
        sys.exit("ERRO psql: " + out.stderr.strip().splitlines()[-1])
    return json.loads(out.stdout)


def consultar(dia):
    socket_dir = os.environ.get("DB_SOCKET_DIR")
    if socket_dir:  # Cloud Run Job: volume do Cloud SQL montado, senha injetada por secret
        senha = os.environ.get("DB_PASSWORD")
        if not senha:
            sys.exit("ERRO: DB_SOCKET_DIR definido sem DB_PASSWORD")
        return psql(f"host={socket_dir}/{INSTANCIA} user=enlite_app dbname=enlite_ar", senha, dia)
    proxy = None
    if not porta_aberta():
        proxy = subprocess.Popen(["cloud-sql-proxy", INSTANCIA, "--port", str(PORTA)],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(30):
            if porta_aberta():
                break
            time.sleep(1)
        else:
            proxy.kill()
            sys.exit("ERRO: cloud-sql-proxy não abriu a porta %d em 30s" % PORTA)
    try:
        senha = subprocess.run(["gcloud", "secrets", "versions", "access", "latest",
                                "--secret=enlite-ar-db-password", "--project=enlite-prd"],
                               capture_output=True, text=True, check=True).stdout.strip()
        return psql(f"host=127.0.0.1 port={PORTA} user=enlite_app dbname=enlite_ar sslmode=disable", senha, dia)
    finally:
        if proxy:
            proxy.terminate()


def cor(n, maximo):
    if not n:
        return "#f6f7f9"
    a = 0.15 + 0.85 * n / maximo
    return f"rgba(37,99,235,{a:.2f})"


def dias_ate_hoje(dados, isos):
    """Linhas do mapa: do 1º dia com dado até hoje (semana passada: até o domingo), sem pular dia vazio (Marcel 10/12)."""
    ds = [dt.date.fromisoformat(d) for d in isos]
    ini = min(ds, default=dt.date.fromisoformat(dados["inicio"]))
    fim = max([min(dt.date.fromisoformat(dados["agora"][:10]), dt.date.fromisoformat(dados["inicio"]) + dt.timedelta(6))] + ds)
    return [ini + dt.timedelta(i) for i in range((fim - ini).days + 1)]


def mapa_horas(titulo, sub, celulas, dias, total_col=True):
    """celulas: {(dia_iso, hora): n}. Linhas = dias, colunas = horas com algum dado (mín. 7h–20h)."""
    horas = sorted({h for _, h in celulas} | set(range(7, 21)))
    maximo = max(celulas.values(), default=1)
    cab = "".join(f"<th>{h}h</th>" for h in horas)
    linhas = []
    for d in dias:
        iso = d.isoformat()
        tds = []
        for h in horas:
            n = celulas.get((iso, h), 0)
            branco = n and n / maximo > 0.5
            tds.append(f'<td style="background:{cor(n, maximo)};color:{"#fff" if branco else "#1f2937"}">{n or ""}</td>')
        tot = sum(v for (di, _), v in celulas.items() if di == iso)
        fim = f'<td class="tot">{tot}</td>' if total_col else ""
        linhas.append(f'<tr><th class="dia">{DIAS[(d.weekday() + 1) % 7]} {d:%d/%m}</th>{"".join(tds)}{fim}</tr>')
    cab_tot = "<th>Total</th>" if total_col else ""
    return (f'<h2>{titulo}</h2><p class="sub">{sub}</p><div class="scroll"><table class="mapa">'
            f'<tr><th></th>{cab}{cab_tot}</tr>{"".join(linhas)}</table></div>')


GRAFICO_JS = """
// Linha do tempo por enquadre (forma "tabela + gráfico" e "destaque": azul só para o que importa, cinza para o contexto).
const AZUL = '#1d4ed8', CINZA = '#9ca3af', TEXTO = '#1f2937', SUAVE = '#6b7280', NS = 'http://www.w3.org/2000/svg', DIA = 864e5;
const DS = ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
const utc = (s, h) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return h == null ? Date.UTC(y, m - 1, d, +s.slice(11, 13), +s.slice(14, 16)) : Date.UTC(y, m - 1, d, h); };
const rot = ms => { const d = new Date(ms); return DS[d.getUTCDay()] + ' ' + String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0'); };
const hh = ms => String(new Date(ms).getUTCHours()).padStart(2, '0') + 'h';
const el = (tag, at, pai, txt) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]);
  if (txt != null) e.textContent = txt; pai && pai.appendChild(e); return e; };
function grafico(modo) {
  const D = JSON.parse(document.getElementById('dados-' + modo).textContent), box = document.getElementById('graf-' + modo);
  const agora = utc(D.agora), real = modo === 'realizado';
  const evs = D.evs.map((e, i) => { const ents = e.ent.map(([dia, h, n, dep]) => ({ t: utc(dia, h), n, dep }));
    return { ...e, i, ini: utc(e.inicio), cri: utc(e.criado_em), ents,
             nc: ents.filter(x => !x.dep).reduce((a, x) => a + x.n, 0), nd: ents.filter(x => x.dep).reduce((a, x) => a + x.n, 0) }; });
  const dias = [...new Set(evs.map(e => e.dia))].sort(), fora = new Set();
  const barra = document.createElement('div'); barra.className = 'dias'; box.appendChild(barra);
  const area = document.createElement('div'); box.appendChild(area);
  const tip = document.createElement('div'); tip.className = 'tip'; box.appendChild(tip);
  const linhasTabela = () => [...document.querySelectorAll('.modo-' + modo + ' tr[data-ev]')];
  const mostra = (linhas, ev) => { tip.replaceChildren(); linhas.forEach((t, k) => tip.appendChild(Object.assign(document.createElement(k ? 'span' : 'b'), { textContent: String(t) })));
    tip.style.display = 'block'; posiciona(ev); };
  const posiciona = ev => { const r = box.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    tip.style.left = Math.min(x + 14, r.width - 270) + 'px'; tip.style.top = (y + 16) + 'px'; };
  const foco = (i, on) => { area.querySelectorAll('g.ev[data-ev="' + i + '"]').forEach(g => g.classList.toggle('on', on));
    linhasTabela().forEach(r => +r.dataset.ev === i && r.classList.toggle('on', on)); };
  function desenhar() {
    area.replaceChildren();
    const vis = evs.filter(e => !fora.has(e.dia));
    if (!vis.length) { area.textContent = 'Nenhum dia selecionado.'; return; }
    const W = 940, LAB = real ? 150 : 200, DIR = 100, TOP = 26, LH = 26, GH = 30, R = 9;
    const t0 = Math.floor(Math.min(...vis.map(e => Math.min(e.cri, ...e.ents.map(x => x.t)))) / DIA) * DIA;
    const t1 = Math.ceil(Math.max(...vis.map(e => e.ini)) / DIA) * DIA, X0 = LAB, X1 = W - DIR;
    const x = t => X0 + (t - t0) / (t1 - t0) * (X1 - X0);
    const grupos = dias.filter(d => !fora.has(d)).map(d => vis.filter(e => e.dia === d));
    const H = TOP + grupos.reduce((a, g) => a + GH + g.length * LH, 0) + 6;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Linha do tempo de cada enquadre' }, area);
    for (let t = t0, k = 0; t < t1; t += DIA, k++) {  // faixa de cada dia, alternando fundo
      if (k % 2) el('rect', { x: x(t), y: 0, width: x(t + DIA) - x(t), height: H, fill: '#f6f7f9' }, svg);
      el('text', { x: (x(t) + x(t + DIA)) / 2, y: 16, 'text-anchor': 'middle', 'font-size': 11, fill: SUAVE, 'font-weight': 600 }, svg, rot(t));
    }
    if (agora > t0 && agora < t1) { el('line', { x1: x(agora), x2: x(agora), y1: TOP - 4, y2: H, stroke: SUAVE, 'stroke-dasharray': '3 3' }, svg);
      el('text', { x: x(agora) + 3, y: TOP + 6, 'font-size': 10, fill: SUAVE }, svg, 'agora'); }
    el('text', { x: W - 50, y: 16, 'font-size': 10, fill: SUAVE, 'text-anchor': 'end' }, svg, 'criação');
    el('text', { x: W - 4, y: 16, 'font-size': 10, fill: AZUL, 'text-anchor': 'end', 'font-weight': 700 }, svg, 'depois');
    let y = TOP;
    grupos.forEach(g => {
      const nc = g.reduce((a, e) => a + e.nc, 0), nd = g.reduce((a, e) => a + e.nd, 0);
      el('text', { x: 0, y: y + 20, 'font-size': 13, 'font-weight': 700, fill: TEXTO }, svg,
         `${D.rotulo} ${rot(utc(g[0].dia, 0))} · ${g.length} enquadres · ${nc} na criação · ${nd} adicionados depois`);
      y += GH;
      g.forEach(e => {
        const gy = y + LH / 2, row = el('g', { class: 'ev', 'data-ev': e.i, tabindex: 0 }, svg);
        const resumo = [e.nc + e.nd + ' prestadores', e.rot,
          'Criado ' + rot(e.cri) + ' ' + e.criado_em.slice(11) + ' · acontece ' + rot(e.ini) + ' ' + e.inicio.slice(11),
          e.nc + ' na criação · ' + e.nd + ' adicionados depois'];
        el('rect', { class: 'fundo', x: 0, y, width: W, height: LH, fill: 'transparent' }, row);
        el('text', { x: 0, y: gy + 4, 'font-size': 12, fill: TEXTO }, row, (real ? '' : rot(e.ini) + ' ') + e.inicio.slice(11) + ' · ' + e.rot.split(' · ')[0]);
        el('line', { x1: x(e.cri), x2: x(e.ini), y1: gy, y2: gy, stroke: '#d1d5db', 'stroke-width': 2 }, row);
        const marca = el('rect', { x: x(e.ini) - 2, y: gy - 9, width: 4, height: 18, rx: 1, fill: TEXTO }, row);
        marca.addEventListener('pointerenter', ev => mostra(['Acontece ' + rot(e.ini) + ' ' + e.inicio.slice(11), e.rot], ev));
        marca.addEventListener('pointerleave', ev => mostra(resumo, ev));
        let ult = -1e9;  // bolinhas não se sobrepõem: empurra para a direita mantendo a ordem (posição exata no tooltip)
        e.ents.forEach(p => {
          const cx = Math.max(x(p.t), ult + 2 * R + 1); ult = cx;
          const d = el('g', { class: 'pt' }, row);
          el('circle', { cx, cy: gy, r: R, fill: p.dep ? AZUL : CINZA, stroke: '#fff', 'stroke-width': 2 }, d);
          el('text', { x: cx, y: gy + 4, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: '#fff' }, d, p.n);
          d.addEventListener('pointerenter', ev => mostra([(p.dep ? '+' + p.n + ' adicionado(s) depois' : p.n + ' na criação'),
                                                          rot(p.t) + ' às ' + hh(p.t), e.rot], ev));
          d.addEventListener('pointerleave', ev => mostra(resumo, ev));
        });
        el('text', { x: W - 50, y: gy + 4, 'font-size': 12, fill: SUAVE, 'text-anchor': 'end' }, row, e.nc);
        el('text', { x: W - 4, y: gy + 4, 'font-size': 12, 'font-weight': 700, fill: e.nd ? AZUL : '#d1d5db', 'text-anchor': 'end' }, row, '+' + e.nd);
        row.addEventListener('pointerenter', ev => { foco(e.i, true); mostra(resumo, ev); });
        row.addEventListener('pointermove', posiciona);
        row.addEventListener('pointerleave', () => { foco(e.i, false); tip.style.display = 'none'; });
        y += LH;
      });
    });
  }
  linhasTabela().forEach(r => { r.addEventListener('mouseenter', () => foco(+r.dataset.ev, true)); r.addEventListener('mouseleave', () => foco(+r.dataset.ev, false)); });
  dias.forEach(dia => {
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', 'true');
    b.textContent = D.rotulo + ' ' + rot(utc(dia, 0)) + ' (' + evs.filter(e => e.dia === dia).length + ')';
    b.addEventListener('click', () => {
      fora.has(dia) ? fora.delete(dia) : fora.add(dia); b.setAttribute('aria-pressed', String(!fora.has(dia)));
      linhasTabela().forEach(r => r.style.display = fora.has(r.dataset.dia) ? 'none' : '');
      desenhar();
    });
    barra.appendChild(b);
  });
  desenhar();
}
grafico('realizado'); grafico('criado');
"""


def rot_dia(iso):
    d = dt.date.fromisoformat(iso)
    return f"{DIAS[(d.weekday() + 1) % 7]} {d:%d/%m}"


def tabela(cab, linhas):
    """cab: títulos das colunas; linhas: [(rótulo, [números])]. A última linha soma cada coluna."""
    tot = [sum(c) for c in zip(*(v for _, v in linhas))] or [0] * len(cab)
    tds = lambda v: "".join(f"<td>{n}</td>" for n in v)
    corpo = "".join(f'<tr><th class="dia">{html.escape(r)}</th>{tds(v)}</tr>' for r, v in linhas)
    return (f'<table class="enc"><tr><th></th>{"".join(f"<th>{c}</th>" for c in cab)}</tr>{corpo}'
            f'<tr class="totrow"><th>Total</th>{tds(tot)}</tr></table>')


SAIDAS = ["selected", "quick_response", "rejected", "returned", "aberto", "cancelled"]
SAIDAS_ROT = ["Selecionados", "Resposta rápida", "Rechazados", "Não marcados", "Em aberto", "Cancelados"]


def recorte(dados, modo, email=False):
    """Um recorte do switch (modo = 'realizado' | 'criado'): totais e o HTML dele. Participante removido não entra.
    email=True tira o gráfico (o Gmail remove <script>)."""
    ps = [p for p in dados["participantes"] if p[modo]]
    ev_dia = {}
    for e in dados["eventos"]:
        if e[modo]:
            ev_dia[e["dia_ev"]] = ev_dia.get(e["dia_ev"], 0) + e["n"]

    def por(chave):  # {valor: [na criação, adicionados depois]}
        out = {}
        for p in ps:
            out.setdefault(p[chave], [0, 0])[p["depois"]] += p["n"]
        return out

    saida = {}
    for p in ps:
        k = p["outcome"] or ("cancelled" if p["release_kind"] == "cancelled" else "aberto")
        s = saida.setdefault(p["dia_ev"], {})
        s[k] = s.get(k, 0) + p["n"]
    por_ev, por_dia, por_quem = por("dia_ev"), por("dia_p"), por("quem")
    criacao, depois = sum(v[0] for v in por_dia.values()), sum(v[1] for v in por_dia.values())
    t = {"enc": sum(ev_dia.values()), "colocados": criacao + depois, "criacao": criacao, "depois": depois}
    trio = lambda v: [v[0], v[1], v[0] + v[1]]
    cab3 = ["Na criação", "Adicionados depois", "Total"]

    cards = [("Enquadres", t["enc"]), ("Prestadores colocados", t["colocados"]),
             ("Entraram na criação do enquadre", criacao), ("Adicionados depois (prospecção da semana)", depois)]
    cards_html = "".join(f'<td class="card"><div class="num">{v}</div><div class="rot">{html.escape(r)}</div></td>' for r, v in cards)
    dias_ev = sorted(set(ev_dia) | set(por_ev))
    t_ev = tabela(["Encuadres"] + cab3 + SAIDAS_ROT,
                  [(rot_dia(d), [ev_dia.get(d, 0)] + trio(por_ev.get(d, [0, 0])) + [saida.get(d, {}).get(k, 0) for k in SAIDAS])
                   for d in dias_ev])
    t_dia = tabela(cab3, [(rot_dia(d), trio(por_dia[d])) for d in sorted(por_dia)])
    hora_dep = {}
    for p in ps:
        if p["depois"]:
            hora_dep[(p["dia_p"], p["h"])] = hora_dep.get((p["dia_p"], p["h"]), 0) + p["n"]
    dias_p = dias_ate_hoje(dados, por_dia)
    evs_m = [e for e in dados["por_evento"] if e[modo]]
    enc_h = {}
    # todo enquadre CRIADO na semana, nas duas visões: só os do recorte "realizados" escondia o criado hoje para a semana que vem
    for e in (x for x in dados["por_evento"] if x["criado"]):  # criado_em = 'AAAA-MM-DD HH:MI' em Buenos Aires
        k = (e["criado_em"][:10], int(e["criado_em"][11:13]))
        enc_h[k] = enc_h.get(k, 0) + 1
    dias_c = dias_ate_hoje(dados, {d for d, _ in enc_h})
    mapas = (f'<div class="box">{mapa_horas("Encuadres criados por hora", "Hora em que cada um destes enquadres foi criado na plataforma.", enc_h, dias_c)}</div>'
             f'<div class="box">{mapa_horas("Só os adicionados depois, por hora", "Hora em que o prestador entrou num enquadre que já existia.", hora_dep, dias_p)}</div>')
    t_quem = tabela(cab3, [(q, trio(por_quem[q])) for q in sorted(por_quem, key=lambda q: (-por_quem[q][1], -sum(por_quem[q])))])
    linhas_ev = []
    # no gráfico o "dia" do enquadre é o do recorte: quando acontece (realizados) ou quando foi criado (criados) — ≤ 7 dias
    ancora = "inicio" if modo == "realizado" else "criado_em"
    graf = {"agora": dados["agora"], "rotulo": "Acontece" if modo == "realizado" else "Criado",
            "evs": [{"dia": e[ancora][:10], "inicio": e["inicio"], "criado_em": e["criado_em"], "rot": f'Vacante {e["vaga"] or "?"} · {e["codigo"] or ""}',
                     "ent": [[x["dia"], x["h"], x["n"], x["depois"]] for x in e["entradas"]]} for e in evs_m]}
    for i, e in enumerate(evs_m):
        ent = e["entradas"]
        cri, dep = (sum(x["n"] for x in ent if x["depois"] == k) for k in (False, True))
        chips = "".join(f'<span class="chip{" dep" if x["depois"] else ""}">{rot_dia(x["dia"])} {x["h"]}h: {x["n"]}</span>' for x in ent) or "—"
        linhas_ev.append(f'<tr data-ev="{i}" data-dia="{e[ancora][:10]}"><th class="dia">{rot_dia(e["inicio"][:10])} {e["inicio"][11:]}</th>'
                         f'<td class="esq nw">Vacante {e["vaga"] or "?"} · {html.escape(e["codigo"] or "")}</td>'
                         f'<td class="nw">{rot_dia(e["criado_em"][:10])} {e["criado_em"][11:]}</td><td>{cri}</td><td class="forte">{dep}</td>'
                         f'<td>{cri + dep}</td><td class="esq">{chips}</td></tr>')
    t_por_ev = ('<table class="enc"><tr><th>Acontece</th><th>Enquadre</th><th>Criado</th><th>Na criação</th>'
                '<th>Adicionados depois</th><th>Total</th><th class="esq">Entradas (dia, hora: quantos)</th></tr>'
                + "".join(linhas_ev) + "</table>")
    return t, f"""<div class="box"><table class="cards"><tr>{cards_html}</tr></table></div>
<div class="box"><h2>Prestadores colocados por dia em que entraram no enquadre</h2>
<p class="sub">“Na criação” = entrou junto com a criação do enquadre. “Adicionados depois” = entrou num enquadre que já existia: é o resultado da prospecção ao longo da semana.</p>{t_dia}</div>
{mapas}
<div class="box"><h2>Por pessoa da equipe</h2><p class="sub">Quem colocou o prestador no enquadre. Ordenado por “Adicionados depois”.</p>{t_quem}</div>
<div class="box"><h2>Por dia em que o encuadre acontece</h2>
<p class="sub">“Não marcados” = no fechamento a pessoa não estava como selecionada, resposta rápida nem rechazada e voltou para a fila: inclui quem faltou e quem foi mas não foi marcado. “Em aberto” = encuadre ainda não fechado. “Cancelados” = o encuadre foi cancelado.</p>
<div class="scroll">{t_ev}</div></div>
{"" if email else f"""<div class="box"><h2>Linha do tempo de cada enquadre</h2>
<p class="sub">Uma linha por enquadre, agrupada pelo dia em que ele {graf["rotulo"].lower()}. Cada bolinha é uma entrada de prestadores, na hora em que aconteceu, com o número de quem entrou: <b style="color:#9ca3af">● cinza</b> = na criação, <b style="color:#1d4ed8">● azul</b> = adicionados depois. A barrinha escura é a hora do enquadre. Clique num dia para esconder ou mostrar; passe o mouse para ver dia e hora exatos.</p>
<div class="graf" id="graf-{modo}"></div>
<script type="application/json" id="dados-{modo}">{json.dumps(graf).replace("</", "<\\/")}</script></div>"""}
<div class="box"><h2>Por enquadre</h2>
<p class="sub">Cada linha é um enquadre. Em “Entradas”, quantos prestadores entraram em cada dia e hora: <span class="chip">cinza</span> = na criação, <span class="chip dep">azul</span> = adicionados depois.</p>
<div class="scroll">{t_por_ev}</div></div>"""


def renderizar(dados, email=False):
    """email=True: versão para o corpo do e-mail — sem <script> e sem o switch de <input>, que o Gmail não roda; só a visão "realizados"."""
    ini = dt.date.fromisoformat(dados["inicio"])
    dias = [ini + dt.timedelta(i) for i in range(7)]
    fim = dias[-1]
    conv = {(c["dia"], c["h"]): c["n"] for c in dados["convocacoes"]}
    etapa = {}
    for c in dados["etapas"]:
        etapa.setdefault(c["e"], {})[(c["dia"], c["h"])] = c["n"]
    rodape = " NÃO entra nas contas dos enquadres acima. A trilha não guarda quem moveu, por isso não há recorte por pessoa."
    mapas_etapa = "".join(f'<div class="box">{mapa_horas(t, s + rodape, etapa.get(e, {}), dias)}</div>' for e, t, s in [
        ("invitados", "Foram para Invitados por hora", "Prestador × vaga convidado pelo sistema, na hora em que a mensagem do convite saiu (sem mensagem ele fica em Compatíveis)."),
        ("iniciados", "Foram para Iniciados por hora", "Prestador × vaga em que o prestador clicou em postularse na semana (conta a primeira vez na semana)."),
        ("prescreening", "Foram para PreScreening por hora", "Prestador × vaga que entrou em Pre Screening no Kanban na semana (conta a primeira vez na semana)."),
        ("completados", "Foram para Completado por hora", "Prestador × vaga que entrou em Completado no Kanban na semana (conta a primeira vez na semana). É quem ficou pronto para ser chamado.")])
    t_real, h_real = recorte(dados, "realizado", email)
    t_cri, h_cri = recorte(dados, "criado", email)
    semana = f"entre {ini:%d/%m} (seg) e {fim:%d/%m} (dom)"
    lk = {}
    canal_tot = {}
    for l in dados["links"]:
        lk[(l["dia"], l["h"])] = lk.get((l["dia"], l["h"]), 0) + l["n"]
        canal_tot[l["canal"] or "?"] = canal_tot.get(l["canal"] or "?", 0) + l["n"]

    # total em cada hora cheia e a diferença para a hora seguinte (coluna 8h = total às 9h − total às 8h)
    serie = dados["total"]
    tot_h, dif = {}, {}
    for a, b in zip(serie, serie[1:]):
        k = (a["t"][:10], int(a["t"][11:13]))
        if 7 <= k[1] <= 20 or b["n"] != a["n"]:
            tot_h[k] = a["n"]
        if b["n"] != a["n"]:
            dif[k] = b["n"] - a["n"]
    pessoas = {}
    for c in dados["conv_pessoa"]:
        pessoas.setdefault(c["quem"], {})[(c["dia"], c["h"])] = c["n"]
    ordem = sorted(pessoas, key=lambda q: -sum(pessoas[q].values()))
    mapas_pessoa = "".join(
        f'<div class="box">{mapa_horas(f"Pessoas convocadas por hora — {html.escape(q)}", f"Convocações feitas por {html.escape(q)} na semana: {sum(pessoas[q].values())}.", pessoas[q], dias)}</div>'
        for q in ordem)
    cards = [("Pessoas convocadas na semana (pela hora da convocação, encuadre de qualquer semana)", sum(conv.values())),
             ("Links de publicação criados", sum(lk.values()))]
    cards_html = "".join(f'<td class="card"><div class="num">{v}</div><div class="rot">{html.escape(t)}</div></td>' for t, v in cards)

    canais = " · ".join(f"{c.capitalize()}: <b>{canal_tot[c]}</b>" for c in CANAIS + sorted(set(canal_tot) - set(CANAIS)) if canal_tot.get(c))
    return f"""<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Enquadres — semana {ini:%d/%m} a {fim:%d/%m}</title>
<style>
body{{margin:0;background:#eef1f5;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1f2937}}
.wrap{{max-width:980px;margin:0 auto;padding:24px}}
.box{{background:#fff;border-radius:12px;padding:20px 24px;margin-bottom:16px}}
h1{{font-size:22px;margin:0 0 4px}} h2{{font-size:16px;margin:0 0 4px}}
.sub{{color:#6b7280;font-size:13px;margin:0 0 12px}}
table{{border-collapse:collapse;width:100%}}
.cards td.card{{background:#f6f7f9;border-radius:10px;padding:14px;width:25%;border:4px solid #fff}}
.num{{font-size:30px;font-weight:700;color:#1d4ed8}} .rot{{font-size:12px;color:#4b5563;margin-top:2px}}
.enc th,.enc td{{padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;font-size:14px}}
.enc tr:first-child th{{color:#6b7280;font-weight:600;font-size:12px}}
th.dia{{text-align:left;white-space:nowrap;font-weight:600}}
.forte{{font-weight:700;color:#1d4ed8}} .totrow th,.totrow td{{border-top:2px solid #9ca3af;font-weight:700}}
.scroll{{overflow-x:auto}}
.mapa th,.mapa td{{padding:6px 4px;text-align:center;font-size:12px;min-width:26px}}
.mapa td{{border:2px solid #fff;border-radius:4px}}
.mapa td.tot{{background:#fff;font-weight:700}}
.mapa tr:first-child th{{color:#6b7280;font-weight:500}}
.nota{{color:#6b7280;font-size:12px}}
.enc .esq{{text-align:left}} .enc .nw{{white-space:nowrap}}
.chip{{display:inline-block;padding:2px 6px;margin:2px;border-radius:6px;background:#e5e7eb;font-size:12px;white-space:nowrap}}
.chip.dep{{background:#1d4ed8;color:#fff}}
.graf{{position:relative}} .graf svg{{width:100%;height:auto;display:block}}
.graf .dias{{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}}
.graf .dias button{{font:inherit;font-size:12px;border:1px solid #d1d5db;background:#fff;border-radius:999px;padding:4px 10px;cursor:pointer;color:#1f2937}}
.graf .dias button[aria-pressed=false]{{opacity:.45;text-decoration:line-through}}
.graf g.ev{{cursor:pointer}} .graf g.ev.on rect.fundo{{fill:#e8effd}}
.graf .tip{{position:absolute;pointer-events:none;background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px;font-size:12px;box-shadow:0 4px 12px rgba(0,0,0,.08);display:none;max-width:260px}}
.graf .tip b{{font-size:16px;display:block}} .graf .tip span{{display:block;color:#4b5563}}
tr[data-ev].on{{background:#eff6ff}}
input[name=modo],.modo{{display:none}}
#m-realizado:checked~.modo-realizado,#m-criado:checked~.modo-criado{{display:block}}
.switch{{display:flex;gap:8px;margin-bottom:16px}}
.switch label{{flex:1;text-align:center;padding:10px;border-radius:10px;background:#fff;cursor:pointer;font-weight:600;color:#4b5563}}
#m-realizado:checked~.switch label[for=m-realizado],#m-criado:checked~.switch label[for=m-criado]{{background:#1d4ed8;color:#fff}}
</style></head><body><div class="wrap">
<div class="box"><h1>Enquadres — semana de {ini:%d/%m} (seg) a {fim:%d/%m/%Y} (dom)</h1>
<p class="sub">Horário de Buenos Aires · dados de produção de {dados["gerado"]}</p>
<table class="cards"><tr>{cards_html}</tr></table></div>
{f"""<p class="sub">Enquadres que ACONTECEM {semana}, criados em qualquer dia. A visão “criados na semana” e o gráfico da linha do tempo estão no anexo.</p>{h_real}""" if email else f"""<input type="radio" name="modo" id="m-realizado" checked><input type="radio" name="modo" id="m-criado">
<div class="switch"><label for="m-realizado">Enquadres realizados na semana</label><label for="m-criado">Enquadres criados na semana</label></div>
<div class="modo modo-realizado"><p class="sub">Enquadres que ACONTECEM {semana}, criados em qualquer dia.</p>{h_real}</div>
<div class="modo modo-criado"><p class="sub">Enquadres CRIADOS {semana}, aconteçam quando acontecerem.</p>{h_cri}</div>"""}
{mapas_etapa}
<div class="box">{mapa_horas("Total de convocados em cada hora", "O número que aparece na plataforma naquela hora (ex.: coluna 10h = total às 10h00). Inclui convocações para encuadres de qualquer semana. ", tot_h, dias, total_col=False)}</div>
<div class="box">{mapa_horas("Convocados em cada hora (a diferença)", "Total da hora seguinte menos o total desta hora. Ex.: coluna 10h = total às 11h menos total às 10h. A coluna Total é quantos foram convocados no dia.", dif, dias)}</div>
{mapas_pessoa}
<div class="box">{mapa_horas("Links de publicação de vacantes por hora", f"Links curtos criados por canal, em {dados['links_vagas']} vacante(s). {canais}", lk, dias)}
<p class="nota">O link do canal “site” não fica na trilha de auditoria e por isso não entra nesta contagem.</p></div>
</div>{"" if email else f"<script>{GRAFICO_JS}</script>"}</body></html>"""


def hoje_ba(agora=None):
    """Hoje em Buenos Aires. O container do job roda em UTC: depois das 21h de BA o relógio dele já é o dia seguinte."""
    return (agora or dt.datetime.now(dt.timezone.utc)).astimezone(ZoneInfo(TZ)).date()


def evidencia(dados):
    real, cri = (recorte(dados, m)[0] for m in ("realizado", "criado"))
    fmt = lambda t: "/".join(f"{k}:{v}" for k, v in t.items())
    return (f"semana_inicio={dados['inicio']} realizados={fmt(real)} criados={fmt(cri)} "
            f"{' '.join(f'{e}=' + str(sum(c['n'] for c in dados['etapas'] if c['e'] == e)) for e in ('invitados', 'iniciados', 'prescreening', 'completados'))} convocacoes={sum(c['n'] for c in dados['convocacoes'])} "
            f"links={sum(l['n'] for l in dados['links'])} equipe={'/'.join(f"{q}:{n}" for q, n in sorted(((q, sum(c['n'] for c in dados['conv_pessoa'] if c['quem'] == q)) for q in {c['quem'] for c in dados['conv_pessoa']}), key=lambda x: -x[1]))}")


SENDGRID = "https://api.sendgrid.com/v3/mail/send"
REMETENTE = "enlite@enlite.health"
EMAIL = re.compile(r"[^@\s,]+@[^@\s,]+\.[^@\s,]+")


def destinatarios():
    """REPORT_TO = 1 a 5 endereços separados por vírgula. As mensagens de erro nunca citam o endereço."""
    lista = [e.strip() for e in os.environ.get("REPORT_TO", "").split(",") if e.strip()]
    if not 1 <= len(lista) <= 5:
        sys.exit(f"ERRO: REPORT_TO precisa de 1 a 5 endereços (tem {len(lista)})")
    if not all(EMAIL.fullmatch(e) for e in lista):
        sys.exit("ERRO: REPORT_TO tem endereço inválido")
    return lista


def enviar(dados, documento, lista, corpo_html):
    """Um e-mail por destinatário: corpo_html no corpo, documento completo anexo. Qualquer resposta ≠ 202 encerra com código ≠ 0. Devolve quantos saíram."""
    chave = os.environ.get("SENDGRID_API_KEY")
    if not chave:
        sys.exit("ERRO: falta SENDGRID_API_KEY")
    ini = dt.date.fromisoformat(dados["inicio"])
    convocados = sum(c["n"] for c in dados["convocacoes"])
    assunto = f"Enquadres — semana {ini:%d/%m} a {ini + dt.timedelta(6):%d/%m} · {convocados} convocados"
    corpo = ("Relatório de enquadres da semana até agora (horário de Buenos Aires), gerado em " + dados["gerado"]
             + ".\nAbra o anexo no navegador para ver o gráfico e a visão dos criados na semana.\n\nTotais: " + evidencia(dados))
    anexo = base64.b64encode(documento.encode()).decode()
    enviados = 0
    for para in lista:
        msg = {"personalizations": [{"to": [{"email": para}]}], "from": {"email": REMETENTE, "name": "Enlite"},
               "subject": assunto, "content": [{"type": "text/plain", "value": corpo}, {"type": "text/html", "value": corpo_html}],
               "attachments": [{"content": anexo, "type": "text/html", "disposition": "attachment",
                                "filename": f"relatorio-enquadres-{dados['inicio']}.html"}]}
        req = urllib.request.Request(SENDGRID, data=json.dumps(msg).encode(), method="POST",
                                     headers={"Authorization": f"Bearer {chave}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                status = r.status
        except urllib.error.HTTPError as e:  # o corpo do erro do SendGrid pode citar o destinatário: não sai
            status = e.code
        except urllib.error.URLError as e:
            sys.exit(f"ERRO SendGrid: sem conexão ({type(e.reason).__name__}) enviados={enviados}")
        if status != 202:
            sys.exit(f"ERRO SendGrid: HTTP {status} enviados={enviados}")
        enviados += 1
    return enviados


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--semana")
    ap.add_argument("--saida")
    ap.add_argument("--enviar", action="store_true")
    a = ap.parse_args(argv)
    semana = a.semana or hoje_ba().isoformat()
    dt.date.fromisoformat(semana)  # valida antes de tocar o banco
    lista = destinatarios() if a.enviar else None  # valida antes de tocar o banco
    dados = consultar(semana)
    saida = a.saida or f"relatorio-enquadres-{dados['inicio']}.html"
    documento = renderizar(dados)
    with open(saida, "w") as f:
        f.write(documento)
    linha = evidencia(dados)
    print(f"{linha} html={os.path.abspath(saida)}")
    if a.enviar:
        print(f"[reports/enquadres] done {linha} enviados={enviar(dados, documento, lista, renderizar(dados, email=True))}")


if __name__ == "__main__":
    main()
