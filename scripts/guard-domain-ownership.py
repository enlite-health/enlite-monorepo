#!/usr/bin/env python3
"""Guard de dono de dominio (DEC PR-2B; R-D1, R-D2, R-D5). Chamado por `guard-domain-ownership.sh`.

Fonte unica da tabela de donos: `architecture/ownership.json` (PR-2A). Nao ha copia dela aqui.
  R-D1  escrita (INSERT/UPDATE/DELETE/MERGE/TRUNCATE/COPY) em `worker-functions/src` (sem teste) em tabela com
        `extracted: true`; migration NOVA (`--base`) que cita tabela extraida.
  R-D2  ratchet: escritores (arquivos) FORA do dono, por tabela, nao podem passar de `architecture/ownership-baseline.json`.
        "Fora do dono" = o modulo do arquivo nao tem o dono da tabela em `architecture/ownership-modules.json`
        (heuristica declarada: modulo -> donos que ele pode escrever; fora do mapa = nenhum).
  R-D5  migration NOVA (`--base`) com CREATE TABLE sem dono em `ownership.json` (ausente ou null), ou com dono
        != provider/FORA-DOS-13 cujo servico ja existe (alguma rota do dono com `servedBy` != monolith). A 2a metade
        (dono com servico) e dispensada so para a tabela cuja entrada tem `bornInMonolith` (texto nao vazio: motivo,
        quem autorizou, data); cada excecao usada sai numa linha. Tabela sem dono reprova mesmo com o campo.

Modos:  --all [--base REF]            avalia R-D1, R-D2 (e R-D5 se --base); exit 1 se algo reprova
        --owner X --writers           imprime `writers_outside_owner=N` (arquivos fora de X que escrevem tabela de X); exit 1 se N>0
        --write-baseline              regrava o baseline com a medicao de hoje
        --root DIR                    raiz do repo (default: pai de scripts/)
shortcut: parser de literal TS copiado de specs/decompor-worker-functions/evidencias/sqlscan.py (T103) sem a uniao com
o regex antigo (comentario nao e escrita); concatenacao 'INSERT INTO ' + var e tabela por parametro nao sao resolvidas
(FN conhecido, listado em S23.qa.1).
"""
import argparse, json, os, re, subprocess, sys

ID = r'(?:"?[A-Za-z_]\w*"?\s*\.\s*)?"?[A-Za-z_]\w*"?'
TOK = r'(?:' + ID + r'|\$\{[^}]*\}(?:\s*\.\s*(?:' + ID + r'|\$\{[^}]*\}))?)'
VERB_RX = re.compile(
    r'\b(INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE(?:\s+TABLE)?|COPY|UPDATE)\s+(?:ONLY\s+)?(' + TOK + r')', re.I)
# so para migration (SQL puro): citacao de leitura/DDL
CITE_RX = re.compile(
    r'\b(?:FROM|JOIN|INTO|ALTER\s+TABLE|DROP\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX\b[^;]*?\sON)\s+(?:ONLY\s+)?(?:IF\s+EXISTS\s+)?(' + ID + r')', re.I)
CREATE_RX = re.compile(r'\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(' + ID + r')', re.I)
CONST_RX = re.compile(r"""(?:const|static\s+readonly|readonly|private\s+readonly|private\s+static\s+readonly)\s+([A-Za-z_]\w*)\s*(?::\s*[^=]+)?=\s*(['"`])([A-Za-z_][\w.]*)\2""")
EXTERNOS = ('provider', 'FORA-DOS-13')


def literals(t):
    """[(linha, texto)] de cada literal ('," ou `) com `${..}` preservado; pula comentarios."""
    out, i, n, line = [], 0, len(t), 1

    def scan_str(i, q):
        j = i + 1
        while j < n:
            c = t[j]
            if c == '\\': j += 2; continue
            if c == q: return j + 1
            if c == '\n' and q != '`': return j
            if q == '`' and c == '$' and t[j + 1:j + 2] == '{':
                d, j = 1, j + 2
                while j < n and d:
                    if t[j] in '\'"`': j = scan_str(j, t[j]); continue
                    d += (t[j] == '{') - (t[j] == '}')
                    j += 1
                continue
            j += 1
        return j

    while i < n:
        c = t[i]
        if c == '\n': line += 1; i += 1; continue
        if c == '/' and t[i + 1:i + 2] == '/':
            j = t.find('\n', i); i = n if j < 0 else j; continue
        if c == '/' and t[i + 1:i + 2] == '*':
            j = t.find('*/', i + 2); j = n if j < 0 else j + 2
            line += t.count('\n', i, j); i = j; continue
        if c in '\'"`':
            j = scan_str(i, c)
            out.append((line, t[i + 1:j - 1])); line += t.count('\n', i, j); i = j; continue
        i += 1
    return out


def norm(tok, consts, names):
    """`"public"."t"` / `public.t` / `${T}` -> chave 'schema.t' de ownership.json, ou None."""
    tok = re.sub(r'\s+', '', tok)
    tok = re.sub(r'\$\{([^}]*)\}', lambda m: consts.get(re.split(r'[.\s?!]', m.group(1).strip())[-1], '?'), tok).replace('"', '')
    if '?' in tok.split('.')[-1]: return None
    if tok.lower() in names['q']: return tok.lower()
    return names['b'].get(tok.split('.')[-1].lower())


def writes(text, names):
    """[(linha, verbo, 'schema.t')] de escritas em literais TS."""
    consts = {m.group(1): m.group(3) for m in CONST_RX.finditer(text)}
    res = []
    for ln, s in literals(text):
        for m in VERB_RX.finditer(s):
            t = norm(m.group(2), consts, names)
            if t: res.append((ln + s.count('\n', 0, m.start()), re.split(r'\s+', m.group(1).upper())[0], t))
    return res


def sql_cites(text, names):
    text = re.sub(r'/\*.*?\*/', ' ', re.sub(r'--[^\n]*', ' ', text), flags=re.S)
    r = {norm(m.group(2), {}, names) for m in VERB_RX.finditer(text)} | {norm(m.group(1), {}, names) for m in CITE_RX.finditer(text)}
    return sorted(x for x in r if x)


def carregar(root):
    own = json.load(open(os.path.join(root, 'architecture/ownership.json')))
    mods = json.load(open(os.path.join(root, 'architecture/ownership-modules.json')))['modules']
    b = {}
    for q in sorted(own['tables']):  # nome solto -> 'public.' ganha; colisao entre outros schemas fica com o 1o em ordem
        b.setdefault(q.split('.')[-1], q)
    b = {k: ('public.' + k if 'public.' + k in own['tables'] else v) for k, v in b.items()}
    return own, mods, {'b': b, 'q': set(own['tables'])}


def varrer(root, names):
    """{arquivo_rel_a_src: [(linha, verbo, tabela)]} para worker-functions/src sem teste."""
    base = os.path.join(root, 'worker-functions/src')
    out = {}
    for d, _, fs in os.walk(base):
        for f in fs:
            p = os.path.join(d, f)
            rel = os.path.relpath(p, base)
            if not f.endswith('.ts') or '__tests__' in rel or re.search(r'\.(test|spec)\.', f): continue
            w = writes(open(p, errors='ignore').read(), names)
            if w: out[rel] = w
    return out


def modulo(rel):
    return re.match(r'(modules/[^/]+|[^/]+)', rel).group(1)


def fora_do_dono(achados, own, mods):
    """{tabela: {arquivo}} arquivos cujo modulo nao tem o dono da tabela na lista de donos do modulo."""
    r = {}
    for rel, ws in achados.items():
        for _, _, t in ws:
            o = own['tables'][t]['owner']
            if o is not None and o not in mods.get(modulo(rel), []):
                r.setdefault(t, set()).add(rel)
    return r


def novas_migrations(root, base):
    cp = subprocess.run(['git', '-C', root, 'diff', '--name-only', '--diff-filter=A', f'{base}...HEAD', '--', 'worker-functions/migrations'],
                        capture_output=True, text=True)
    if cp.returncode: sys.exit(f'git diff {base}...HEAD falhou: {cp.stderr.strip()}')  # fail-closed: sem base nao se avalia
    return sorted(f for f in cp.stdout.split() if f.endswith('.sql'))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--all', action='store_true'); ap.add_argument('--writers', action='store_true')
    ap.add_argument('--write-baseline', action='store_true'); ap.add_argument('--owner'); ap.add_argument('--base')
    ap.add_argument('--root', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
    a = ap.parse_args()
    root = os.path.abspath(a.root)
    own, mods, names = carregar(root)
    achados = varrer(root, names)
    fora = fora_do_dono(achados, own, mods)
    bl_path = os.path.join(root, 'architecture/ownership-baseline.json')

    if a.write_baseline:
        json.dump({'versao': 1, 'writers_outside_owner': {t: len(f) for t, f in sorted(fora.items())}}, open(bl_path, 'w'), indent=1)
        open(bl_path, 'a').write('\n'); print(f'baseline: {len(fora)} tabelas, {sum(len(f) for f in fora.values())} pares (tabela, arquivo)'); return 0

    if a.owner and a.writers:
        fs = sorted({f for t, s in fora.items() if own['tables'][t]['owner'] == a.owner for f in s})
        print('\n'.join(f'  {f}' for f in fs)); print(f'writers_outside_owner={len(fs)}'); return 1 if fs else 0

    if not a.all: ap.error('use --all, --owner X --writers ou --write-baseline')
    falhas = []
    # R-D1: escrita em tabela extraida
    for rel, ws in sorted(achados.items()):
        for ln, verb, t in ws:
            if own['tables'][t].get('extracted'): falhas.append(f'R-D1 {rel}:{ln} {verb} em {t} (extracted=true)')
    # R-D2: ratchet
    bl = json.load(open(bl_path))['writers_outside_owner']
    for t, f in sorted(fora.items()):
        if len(f) > bl.get(t, 0): falhas.append(f'R-D2 {t}: {len(f)} escritores fora do dono > baseline {bl.get(t, 0)} ({", ".join(sorted(f))})')
    # R-D1 (migration) e R-D5: so o que o PR adiciona
    if a.base:
        servicos = {r['owner'] for r in own['routes'] if r.get('servedBy', 'monolith') != 'monolith'}
        for m in novas_migrations(root, a.base):
            txt = open(os.path.join(root, m), errors='ignore').read()
            for t in sql_cites(txt, names):
                if own['tables'][t].get('extracted'): falhas.append(f'R-D1 {m}: cita {t} (extracted=true)')
            for c in CREATE_RX.findall(re.sub(r'--[^\n]*', ' ', txt)):
                t = c.replace('"', '').lower(); t = t if '.' in t else 'public.' + t
                entry = own['tables'].get(t, {})
                o = entry.get('owner')
                if o is None: falhas.append(f'R-D5 {m}: CREATE TABLE {t} sem dono em ownership.json')
                elif o not in EXTERNOS and o in servicos:
                    reason = entry.get('bornInMonolith')
                    if isinstance(reason, str) and reason.strip(): print(f'R-D5 excecao {m}: CREATE TABLE {t} (dono {o}) nasce no monolito: {reason}')
                    else: falhas.append(f'R-D5 {m}: CREATE TABLE {t} com dono {o}, que ja tem servico (nasce la)')
    n = sum(len(f) for f in fora.values())
    print(f'writers_outside_owner={n} (pares tabela/arquivo; baseline={sum(bl.values())}) migrations_novas={"n/a (sem --base)" if not a.base else len(novas_migrations(root, a.base))}')
    print('\n'.join(falhas)); print(f'violacoes={len(falhas)}')
    return 1 if falhas else 0


if __name__ == '__main__':
    sys.exit(main())
