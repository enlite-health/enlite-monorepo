"""Testes do relatorio.py (spec 112, aceites 1 a 4 e RF-1). Só biblioteca padrão: python3 -m unittest.

Nenhum teste toca banco, gcloud ou SendGrid: consultar() e urlopen() são trocados por dublês.
"""
import contextlib, datetime as dt, io, json, os, pathlib, sys, tempfile, unittest, urllib.error
from unittest import mock

AQUI = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))
import relatorio  # noqa: E402

FIXTURE = json.loads((AQUI / "fixture.json").read_text())
UTC = dt.timezone.utc
# endereços falsos (domínio reservado .test); só servem para provar que não vazam na saída
ENV_ENVIO = {"REPORT_TO": "a@exemplo.test,b@exemplo.test", "SENDGRID_API_KEY": "chave-falsa"}


class Resposta:
    def __init__(self, status=202):
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saida = os.path.join(self.tmp.name, "r.html")
        self.addCleanup(self.tmp.cleanup)
        p = mock.patch.object(relatorio, "consultar", return_value=FIXTURE)
        self.consultar = p.start()
        self.addCleanup(p.stop)
        p = mock.patch.object(relatorio.urllib.request, "urlopen", return_value=Resposta())
        self.http = p.start()
        self.addCleanup(p.stop)

    def rodar(self, *args, env=ENV_ENVIO):
        """Roda main() e devolve (código de saída, tudo que saiu em stdout, stderr e na mensagem de sys.exit)."""
        out, err, codigo = io.StringIO(), io.StringIO(), 0
        with mock.patch.dict(os.environ, env, clear=False), \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            for k in set(ENV_ENVIO) - set(env):
                os.environ.pop(k, None)
            try:
                relatorio.main(["--semana", "2026-12-02", "--saida", self.saida, *args])
            except SystemExit as e:
                codigo = e.code if isinstance(e.code, int) else 1
                err.write(str(e.code))
        return codigo, out.getvalue() + err.getvalue()


class EnvioSoComFlag(Base):
    """Aceite 1 — sem --enviar, 0 chamadas de HTTP."""

    def test_sem_enviar_nao_chama_http(self):
        codigo, _ = self.rodar()
        self.assertEqual(codigo, 0)
        self.assertEqual(self.http.call_count, 0)

    def test_controle_com_enviar_o_espiao_conta(self):
        # prova que o espião mede: com a flag, 1 chamada por destinatário
        codigo, saida = self.rodar("--enviar")
        self.assertEqual(codigo, 0)
        self.assertEqual(self.http.call_count, 2)
        ultima = saida.strip().splitlines()[-1]
        self.assertTrue(ultima.startswith("[reports/enquadres] done "), ultima)
        self.assertTrue(ultima.endswith(" enviados=2"), ultima)
        self.assertNotIn("@", saida)

    def test_corpo_do_pedido(self):
        self.rodar("--enviar")
        req = self.http.call_args_list[0].args[0]
        self.assertEqual(req.full_url, "https://api.sendgrid.com/v3/mail/send")
        self.assertEqual(req.get_header("Authorization"), "Bearer chave-falsa")
        corpo = json.loads(req.data)
        self.assertEqual(corpo["personalizations"], [{"to": [{"email": "a@exemplo.test"}]}])
        self.assertEqual(corpo["from"]["email"], "enlite@enlite.health")
        self.assertEqual(corpo["subject"], "Enquadres — semana 30/11 a 06/12 · 6 convocados")
        anexo = corpo["attachments"][0]
        self.assertEqual(anexo["filename"], "relatorio-enquadres-2026-11-30.html")
        completo = relatorio.base64.b64decode(anexo["content"]).decode()
        self.assertIn("<!DOCTYPE html>", completo)
        self.assertIn("<script>", completo)  # o anexo segue com gráfico e switch

    def test_html_no_corpo_sem_script_nem_switch(self):
        # o Gmail tira <script> e não roda o switch de <input>: o corpo é a versão estática, visão "realizados"
        self.rodar("--enviar")
        corpo = json.loads(self.http.call_args_list[0].args[0].data)
        tipos = [c["type"] for c in corpo["content"]]
        self.assertEqual(tipos, ["text/plain", "text/html"])
        h = corpo["content"][1]["value"]
        for proibido in ("<script", "<input", 'class="modo', "Enquadres CRIADOS"):
            self.assertNotIn(proibido, h)
        for t in ("Enquadres que ACONTECEM", "Encuadres criados por hora", "Completado", "Por enquadre", "anexo"):
            self.assertIn(t, h)


class FalhaNaoESilenciosa(Base):
    """Aceite 2 — qualquer falha de envio sai ≠ 0 e sem endereço na saída."""

    def assertFalhaSemEndereco(self, codigo, saida):
        self.assertNotEqual(codigo, 0)
        self.assertNotIn("@", saida)
        self.assertNotIn("[reports/enquadres] done", saida)

    def test_sendgrid_500(self):
        self.http.side_effect = urllib.error.HTTPError(
            "https://api.sendgrid.com/v3/mail/send", 500, "erro", {}, io.BytesIO(b'{"errors":[{"field":"a@exemplo.test"}]}'))
        self.assertFalhaSemEndereco(*self.rodar("--enviar"))

    def test_status_diferente_de_202(self):
        self.http.return_value = Resposta(200)
        self.assertFalhaSemEndereco(*self.rodar("--enviar"))

    def test_rede_fora(self):
        self.http.side_effect = urllib.error.URLError("sem rede")
        self.assertFalhaSemEndereco(*self.rodar("--enviar"))

    def test_sem_chave(self):
        self.assertFalhaSemEndereco(*self.rodar("--enviar", env={"REPORT_TO": ENV_ENVIO["REPORT_TO"]}))
        self.assertEqual(self.http.call_count, 0)

    def test_report_to_vazio(self):
        self.assertFalhaSemEndereco(*self.rodar("--enviar", env={**ENV_ENVIO, "REPORT_TO": " , "}))
        self.assertEqual(self.http.call_count, 0)

    def test_report_to_mais_de_5(self):
        seis = ",".join(f"p{i}@exemplo.test" for i in range(6))
        self.assertFalhaSemEndereco(*self.rodar("--enviar", env={**ENV_ENVIO, "REPORT_TO": seis}))
        self.assertEqual(self.http.call_count, 0)

    def test_report_to_invalido(self):
        self.assertFalhaSemEndereco(*self.rodar("--enviar", env={**ENV_ENVIO, "REPORT_TO": "nao-e-email"}))
        self.assertEqual(self.http.call_count, 0)


class DataEmBuenosAires(Base):
    """Aceite 3 — a data padrão é hoje em BA, não o relógio UTC do container."""

    def test_domingo_21h30_utc_e_domingo(self):
        self.assertEqual(relatorio.hoje_ba(dt.datetime(2026, 12, 6, 21, 30, tzinfo=UTC)), dt.date(2026, 12, 6))

    def test_segunda_02h_utc_ainda_e_domingo_em_ba(self):
        # 02h UTC de segunda = 23h de domingo em BA: pelo relógio do container cairia na semana seguinte
        self.assertEqual(relatorio.hoje_ba(dt.datetime(2026, 12, 7, 2, 0, tzinfo=UTC)), dt.date(2026, 12, 6))

    def test_main_sem_semana_usa_hoje_ba(self):
        with mock.patch.object(relatorio, "hoje_ba", return_value=dt.date(2026, 12, 6)), \
             contextlib.redirect_stdout(io.StringIO()):
            relatorio.main(["--saida", self.saida])
        self.consultar.assert_called_once_with("2026-12-06")


class RenderEstavel(unittest.TestCase):
    """Aceite 4 — os títulos dos mapas estão no HTML da fixture."""

    def test_titulos(self):
        h = relatorio.renderizar(FIXTURE)
        for t in ("Encuadres criados", "Invitados", "Iniciados", "PreScreening", "Completado", "Só os adicionados depois"):
            self.assertIn(t, h)

    def test_mapa_de_criados_vai_ate_hoje_sem_pular_dia(self):
        """Marcel 10/12: o mapa vai até o dia de hoje, inclusive dia sem dado (fixture: agora = 02/12, nada criado em 01/12)."""
        h = relatorio.renderizar(FIXTURE)
        mapa = h.split("Encuadres criados por hora", 1)[1].split("</table>", 1)[0]
        self.assertEqual([d for d in ("30/11", "01/12", "02/12", "03/12") if d in mapa], ["30/11", "01/12", "02/12"])


    def test_mapa_de_criados_conta_todo_enquadre_criado_na_semana_nas_duas_visoes(self):
        """10/12: na visão "realizados" o mapa só contava os enquadres que ACONTECEM na semana — o criado hoje para a
        semana que vem sumia (prd: 43 criados em 09-10/12, mapa do e-mail com 0). Fixture: o de 02/12 só é "criado"."""
        mapa = lambda modo: relatorio.recorte(FIXTURE, modo)[1].split("Encuadres criados por hora", 1)[1].split("</table>", 1)[0]
        self.assertEqual(mapa("realizado"), mapa("criado"))
        self.assertIn('<td class="tot">1</td></tr>', mapa("realizado").split("02/12", 1)[1])


class ModoJob(unittest.TestCase):
    """RF-1 — com DB_SOCKET_DIR: socket do Cloud SQL, senha do env, sem proxy e sem gcloud."""

    def test_conecta_por_socket(self):
        ok = mock.Mock(returncode=0, stdout=json.dumps(FIXTURE), stderr="")
        env = {"DB_SOCKET_DIR": "/cloudsql", "DB_PASSWORD": "senha-falsa"}
        with mock.patch.dict(os.environ, env), \
             mock.patch.object(relatorio.subprocess, "run", return_value=ok) as run, \
             mock.patch.object(relatorio.subprocess, "Popen") as popen:
            self.assertEqual(relatorio.consultar("2026-12-02"), FIXTURE)
        popen.assert_not_called()
        self.assertEqual(run.call_count, 1)  # só o psql: gcloud não é chamado
        cmd, kw = run.call_args.args[0], run.call_args.kwargs
        self.assertEqual(cmd[0], "psql")
        self.assertIn("host=/cloudsql/enlite-prd:southamerica-west1:enlite-ar-db", cmd[1])
        self.assertIn("user=enlite_app", cmd[1])
        self.assertEqual(kw["env"]["PGPASSWORD"], "senha-falsa")

    def test_sem_senha_falha(self):
        with mock.patch.dict(os.environ, {"DB_SOCKET_DIR": "/cloudsql"}), \
             mock.patch.object(relatorio.subprocess, "run") as run:
            os.environ.pop("DB_PASSWORD", None)
            with self.assertRaises(SystemExit) as cm:
                relatorio.consultar("2026-12-02")
        self.assertNotEqual(cm.exception.code, 0)
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
