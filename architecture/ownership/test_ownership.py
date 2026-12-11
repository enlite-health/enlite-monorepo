"""Invariantes de architecture/ownership.json. Rodar da raiz do repo: python3 -I -m unittest discover -s architecture/ownership -v
Morre se: tabela do banco sem entrada (ou entrada sem tabela), tabela/rota sem dono fora da lista de pendencias, dois donos,
dono fora do conjunto conhecido, JSON editado a mao (nao bate com o gerador) ou contagem por dono diferente da D870.
"""
import collections, json, os, subprocess, sys, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
OWNERSHIP = os.path.join(HERE, '..', 'ownership.json')
TREZE = {'patient', 'scheduler', 'payer', 'provider', 'notification', 'permission', 'auth', 'phi', 'audit', 'media', 'profile', 'consent'}
# D870 (T201): por dono, depois da regra. Com `pathology_types` pendente (owner null) o FORA-DOS-13 fecha em 14 e a soma em 217.
ESPERADO_TABELAS = {'patient': 59, 'scheduler': 30, 'payer': 15, 'provider': 26, 'FORA-DOS-13': 14,
                    'notification': 22, 'permission': 12, 'auth': 10, 'phi': 21, 'audit': 2, 'media': 3, 'profile': 2, 'consent': 1, None: 1}
ESPERADO_ROTAS = {'patient': 135, 'scheduler': 104, 'provider': 73, 'notification': 44, 'auth': 33, 'payer': 27, 'phi': 27,
                  'permission': 23, 'media': 3, 'profile': 1, 'luz': 1, None: 36}


def _sem_chave_duplicada(pares):
    # json.load engole chave repetida (fica a ultima) = "dois donos" invisivel; aqui vira erro.
    d = {}
    for k, v in pares:
        if k in d:
            raise ValueError(f'chave duplicada: {k}')
        d[k] = v
    return d


def carregar():
    with open(OWNERSHIP, encoding='utf-8') as f:
        return json.load(f, object_pairs_hook=_sem_chave_duplicada)


class Ownership(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = carregar()
        cls.live = json.load(open(os.path.join(HERE, 'entradas/tabelas-vivas.json')))['live']

    def test_tabelas_batem_com_o_banco_nos_dois_sentidos(self):
        t = set(self.doc['tables'])
        self.assertEqual(sorted(set(self.live) - t), [], 'tabela do banco sem dono')
        self.assertEqual(sorted(t - set(self.live)), [], 'tabela no JSON que nao existe no banco')
        self.assertEqual(len(self.doc['tables']), 218)

    def test_toda_tabela_tem_um_dono_ou_pendencia_registrada(self):
        for nome, e in self.doc['tables'].items():
            if e['owner'] is None:
                self.assertTrue(e.get('pendencia'), f'{nome}: sem dono e sem motivo')
            else:
                self.assertIsInstance(e['owner'], str, f'{nome}: dono deve ser um so')
                self.assertIn(e['owner'], TREZE | {'FORA-DOS-13'}, nome)
            if e['owner'] == 'FORA-DOS-13':
                self.assertIn(e.get('destino'), {'banco-sol', 'banco-luz', 'DROP'}, f'{nome}: FORA-DOS-13 sem destino')

    def test_contagem_de_tabelas_por_dono(self):
        got = collections.Counter(e['owner'] for e in self.doc['tables'].values())
        self.assertEqual(dict(got), ESPERADO_TABELAS)
        self.assertNotEqual(got['FORA-DOS-13'], 32, 'regra D870 nao aplicada')

    def test_toda_rota_tem_um_dono_ou_pendencia_registrada(self):
        for r in self.doc['routes']:
            id_ = f"{r['method']} {r['path']} ({r['declaracao']})"
            if r['owner'] is None:
                self.assertTrue(r.get('pendencia'), f'{id_}: sem dono e sem motivo')
            else:
                self.assertIsInstance(r['owner'], str, f'{id_}: dono deve ser um so')
                self.assertIn(r['owner'], TREZE | {'luz'}, id_)

    def test_rota_nao_tem_dois_donos(self):
        donos = collections.defaultdict(set)
        for r in self.doc['routes']:
            donos[(r['entry'], r['method'], r['path'])].add(r['owner'])
        dois = {k: v for k, v in donos.items() if len(v) > 1}
        self.assertEqual(dois, {}, 'mesma rota, mesmo entry, donos diferentes')

    def test_contagem_de_rotas_por_dono(self):
        got = collections.Counter(r['owner'] for r in self.doc['routes'])
        self.assertEqual(len(self.doc['routes']), 507)
        self.assertEqual(dict(got), ESPERADO_ROTAS)

    def test_json_e_o_que_o_gerador_produz(self):
        gerado = subprocess.run([sys.executable, '-I', os.path.join(HERE, 'gerar-ownership.py')], capture_output=True, text=True, check=True).stdout
        with open(OWNERSHIP, encoding='utf-8') as f:
            atual = f.read()
        self.assertEqual(atual, gerado, 'ownership.json editado a mao: regenere pelo gerador')


if __name__ == '__main__':
    unittest.main()
