#!/usr/bin/env python3
"""Guard "uma service account por servico" (DEC PR-2B'; R-D3). Chamado por `guard-sa-per-service.sh`.

Le `terraform/environments/*/*.tf` e reprova quando 2+ servicos/jobs do Cloud Run do MESMO ambiente rodam como a mesma SA:
  - `module "x" { source = ".../cloud-run"  service_account_email = EXPR }`
  - `resource "google_cloud_run_v2_service|google_cloud_run_v2_job|google_cloud_run_service" { ... service_account = EXPR }`
    (sem `service_account` o Cloud Run usa a SA default do Compute: chave `<compute-default>`).
Identidade da SA = EXPR normalizado (`module.X.email` -> `module.X`; `local.Y` resolvido na mesma pasta, ate 5 niveis).
Legado declarado em `architecture/sa-per-service-baseline.json` (ambiente + SA + conjunto EXATO de servicos + motivo): grupo
igual ao baseline passa; grupo novo ou com membro a mais reprova (isso cobre "enlite-functions-sa em terceiro servico");
entrada de baseline que ja nao existe na arvore tambem reprova (o ratchet so encolhe, de proposito).
Saida: exit 0 ok · 1 violacao · 2 erro (HCL nao fechou, baseline invalido, 0 servicos lidos = "nao medi", nunca sucesso).
shortcut: SA via `var.x` nao e resolvida (so a igualdade textual da expressao); SA por e-mail literal so casa se o literal for
igual; `roles/cloudsql.client` em SA sem linha no ownership.json (3a clausula do R-D3 do plan.md) nao esta aqui: o
ownership.json nao liga SA a servico. Medido em guard-sa-per-service.test.sh.
"""
import argparse, json, os, re, sys

RUN_RES = ('google_cloud_run_v2_service', 'google_cloud_run_v2_job', 'google_cloud_run_service')
HEAD_RX = re.compile(r'^(module|resource|locals)\b[ \t]*(?:"([^"]+)")?[ \t]*(?:"([^"]+)")?[ \t]*\{', re.M)
DEFAULT_SA = '<compute-default>'


class HclErro(Exception):
    pass


def limpa(t):
    """Troca comentarios por espacos (mantem offsets/linhas); strings e heredocs ficam intactos."""
    out, i, n = [], 0, len(t)

    def pula_str(i):  # i em `"`; devolve indice apos o `"` de fechamento
        j = i + 1
        while j < n:
            c = t[j]
            if c == '\\': j += 2; continue
            if c == '"': return j + 1
            if c == '$' and t[j + 1:j + 2] == '{':
                d, j = 1, j + 2
                while j < n and d:
                    if t[j] == '"': j = pula_str(j); continue
                    d += (t[j] == '{') - (t[j] == '}')
                    j += 1
                continue
            j += 1
        raise HclErro('string nao fechada')

    while i < n:
        c = t[i]
        if c == '"':
            j = pula_str(i); out.append(t[i:j]); i = j; continue
        if c == '#' or (c == '/' and t[i + 1:i + 2] == '/'):
            j = t.find('\n', i); j = n if j < 0 else j
            out.append(' ' * (j - i)); i = j; continue
        if c == '/' and t[i + 1:i + 2] == '*':
            j = t.find('*/', i + 2)
            if j < 0: raise HclErro('comentario /* nao fechado')
            seg = t[i:j + 2]; out.append(re.sub(r'[^\n]', ' ', seg)); i = j + 2; continue
        m = re.compile(r'<<-?([A-Za-z_]\w*)[ \t]*\n').match(t, i)
        if m:
            fim = re.compile(r'^[ \t]*' + m.group(1) + r'[ \t]*$', re.M).search(t, m.end())
            if not fim: raise HclErro('heredoc nao fechado')
            out.append(t[i:fim.end()]); i = fim.end(); continue
        out.append(c); i += 1
    return ''.join(out)


def varre(t, i0, fn):
    """Percorre t a partir de i0 pulando strings/heredocs; chama fn(i, depth) em cada char fora de string. depth 0 = antes do 1o `{`."""
    n, i, d = len(t), i0, 0
    while i < n:
        c = t[i]
        if c == '"':
            j = i + 1
            while j < n and t[j] != '"':
                if t[j] == '\\': j += 1
                elif t[j] == '$' and t[j + 1:j + 2] == '{':
                    k, j = 1, j + 2
                    while j < n and k:
                        if t[j] == '"':
                            j += 1
                            while j < n and t[j] != '"': j += 2 if t[j] == '\\' else 1
                        k += (t[j] == '{') - (t[j] == '}'); j += 1
                    continue
                j += 1
            i = j + 1; continue
        m = re.compile(r'<<-?([A-Za-z_]\w*)[ \t]*\n').match(t, i)
        if m:
            fim = re.compile(r'^[ \t]*' + m.group(1) + r'[ \t]*$', re.M).search(t, m.end())
            i = fim.end() if fim else n; continue
        if c == '{': d += 1
        if c == '}': d -= 1
        if fn(i, d, c): return i
        i += 1
    return -1


def blocos(t):
    """[(tipo, rotulo1, rotulo2, corpo)] dos blocos de topo module/resource/locals."""
    res, pos = [], 0
    for m in HEAD_RX.finditer(t):
        if m.start() < pos: continue
        ini = m.end() - 1
        fim = varre(t, ini, lambda i, d, c: c == '}' and d == 0)
        if fim < 0: raise HclErro('bloco %s nao fechou' % m.group(0).strip())
        res.append((m.group(1), m.group(2), m.group(3), t[ini + 1:fim])); pos = fim
    return res


def atributos(corpo):
    """[(profundidade, chave, valor-ate-fim-da-linha)] de cada `chave = valor` do corpo."""
    out, n = [], len(corpo)
    prof = {}

    def marca(i, d, c): prof[i] = d; return False
    varre('{' + corpo + '}', 0, lambda i, d, c: marca(i, d, c))
    for m in re.finditer(r'^[ \t]*([A-Za-z_]\w*)[ \t]*=(?!=)[ \t]*(.*)$', corpo, re.M):
        d = prof.get(m.start(1) + 1, 1) - 1
        out.append((d, m.group(1), m.group(2).strip()))
    return out


def normaliza(v, locais):
    for _ in range(5):
        m = re.fullmatch(r'local\.(\w+)', v)
        if not (m and m.group(1) in locais): break
        v = locais[m.group(1)]
    v = re.sub(r'\.(email|member|name|id)$', '', v)
    return v.strip('"') if re.fullmatch(r'"[^"$]*"', v) else v


def le_ambiente(pasta, rel):
    """-> [(servico, sa_chave, arquivo)] do ambiente; levanta HclErro."""
    locais, cand = {}, []
    for f in sorted(os.listdir(pasta)):
        if not f.endswith('.tf'): continue
        try:
            for tipo, a, b, corpo in blocos(limpa(open(os.path.join(pasta, f), encoding='utf-8').read())):
                at = atributos(corpo)
                if tipo == 'locals':
                    locais.update({k: v for d, k, v in at if d == 0})
                elif tipo == 'module' and re.search(r'cloud-run\b', next((v for d, k, v in at if d == 0 and k == 'source'), '')):
                    nome = next((v.strip('"') for d, k, v in at if d == 0 and k == 'name'), a)
                    sa = next((v for d, k, v in at if d == 0 and k == 'service_account_email'), DEFAULT_SA)
                    cand.append((nome, sa, f))
                elif tipo == 'resource' and a in RUN_RES:
                    nome = next((v.strip('"') for d, k, v in at if d == 0 and k == 'name'), b)
                    sa = next((v for d, k, v in at if k == 'service_account'), DEFAULT_SA)
                    cand.append((nome, sa, f))
        except HclErro as e:
            raise HclErro('%s/%s: %s' % (rel, f, e))
    return [(n, normaliza(sa, locais), f) for n, sa, f in cand]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    a = ap.parse_args()
    env_dir = os.path.join(a.root, 'terraform', 'environments')
    try:
        base = json.load(open(os.path.join(a.root, 'architecture', 'sa-per-service-baseline.json')))
        legado = {}
        for e in base['compartilhadas']:
            if not str(e.get('motivo', '')).strip(): raise ValueError('entrada sem motivo: %s' % e.get('sa'))
            legado[(e['env'], e['sa'])] = sorted(e['servicos'])
    except (OSError, ValueError, KeyError) as e:
        print('ERRO baseline: %s' % e); return 2
    grupos, total = {}, 0
    try:
        for amb in sorted(os.listdir(env_dir)):
            p = os.path.join(env_dir, amb)
            if not os.path.isdir(p): continue
            for nome, sa, f in le_ambiente(p, 'environments/' + amb):
                total += 1; grupos.setdefault(('environments/' + amb, sa), []).append(nome)
    except (HclErro, OSError) as e:
        print('ERRO hcl: %s' % e); return 2
    if total == 0:
        print('ERRO: 0 servicos Cloud Run lidos em terraform/environments (nao medi)'); return 2
    ruim = []
    for (env, sa), svcs in sorted(grupos.items()):
        if len(svcs) > 1 and legado.get((env, sa)) != sorted(svcs):
            ruim.append('%s: SA %s compartilhada por %s (baseline: %s)' % (env, sa, sorted(svcs), legado.get((env, sa), 'nenhum')))
    for (env, sa), svcs in sorted(legado.items()):
        if sorted(grupos.get((env, sa), [])) != svcs:
            ruim.append('%s: baseline obsoleto, SA %s ja nao e compartilhada por %s (remover a entrada)' % (env, sa, svcs))
    print('servicos_cloud_run=%d sa_distintas=%d compartilhadas=%d no_baseline=%d'
          % (total, len(grupos), sum(len(v) > 1 for v in grupos.values()), len(legado)))
    for r in ruim: print('REPROVADO ' + r)
    return 1 if ruim else 0


if __name__ == '__main__':
    sys.exit(main())
