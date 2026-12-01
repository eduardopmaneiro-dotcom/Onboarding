from datetime import date

from django.contrib.auth.models import User
from django.core.management import call_command
from django.test import TestCase

from ponto.models import CompensacaoFeriado, DiaPonto, Inconsistencia, Perfil


class FluxoCompletoTest(TestCase):
    """Importa os arquivos fictícios (PDF + XLSX + CSV) e confere o resultado ponta a ponta."""

    @classmethod
    def setUpTestData(cls):
        import tempfile
        from django.test import override_settings

        cls._tmp = tempfile.mkdtemp()
        cls._ov = override_settings(MEDIA_ROOT=cls._tmp)
        cls._ov.enable()
        call_command("demo", stdout=open("/dev/null", "w") if __import__("os").name != "nt" else None)

    @classmethod
    def tearDownClass(cls):
        cls._ov.disable()
        super().tearDownClass()

    def tipos(self, mat):
        return set(Inconsistencia.objects.filter(colaborador__matricula=mat, ativa=True).values_list("tipo", flat=True))

    def test_pdf_lido_com_colunas_certas(self):
        d = DiaPonto.objects.get(colaborador__matricula="1001", data=date(2025, 12, 10))
        self.assertEqual([m["h"] for m in d.marcacoes], ["08:00", "12:00", "13:00", "20:30"])  # ignora Normais/Extras
        self.assertEqual(d.origem["pagina"], 1)
        self.assertTrue(DiaPonto.objects.get(colaborador__matricula="1001", data=date(2025, 12, 18)).marcacoes[0]["ajustada"])

    def test_todas_as_regras_disparam(self):
        self.assertTrue({"DIAS_CONSECUTIVOS", "ATRASOS_MES", "INTRAJORNADA", "DOMINGOS_CONSECUTIVOS", "HE_ACIMA_LIMITE",
                         "INTERJORNADA", "SEM_REGISTRO", "FALTA_CONFIRMAR", "MARCACAO_INCOMPLETA", "AJUSTE_SEM_MOTIVO",
                         "FERIADO_PENDENTE"} <= self.tipos("1001"))
        self.assertIn("HE_12X36", self.tipos("1002"))
        # ajuste do dia 19 tem motivo importado → não aponta
        self.assertFalse(Inconsistencia.objects.filter(tipo="AJUSTE_SEM_MOTIVO", data_inicio=date(2025, 12, 19)).exists())

    def test_feriados(self):
        self.assertEqual(CompensacaoFeriado.objects.get(colaborador__matricula="2001").data_compensacao, date(2025, 12, 29))
        self.assertEqual(CompensacaoFeriado.objects.get(colaborador__matricula="1002").status, "ISENTO_12X36")

    def test_paginas_e_exportacoes(self):
        self.client.login(username="admin", password="Ponto@2025")
        for url in ["/", "/importar/", "/inconsistencias/", "/pendencias/", "/feriados/", "/fechamento/",
                    "/colaboradores/", "/relatorios/", "/configuracao/", "/auditoria/"]:
            self.assertEqual(self.client.get(url + "?comp=2025-12").status_code, 200, url)
        c = Inconsistencia.objects.filter(tipo="DOMINGOS_CONSECUTIVOS", colaborador__matricula="1001").first()
        r = self.client.get(f"/inconsistencias/{c.pk}/evidencia.pdf")
        self.assertEqual(r["Content-Type"], "application/pdf")
        from pypdf import PdfReader
        import io
        self.assertGreaterEqual(len(PdfReader(io.BytesIO(r.content)).pages), 2)  # relatório + página original anexada
        for fmt in ("xlsx", "pdf", "zip"):
            self.assertEqual(self.client.get(f"/relatorios/exportar.{fmt}?comp=2025-12").status_code, 200, fmt)
        self.assertEqual(self.client.get("/fechamento.xlsx?comp=2025-12").status_code, 200)

    def test_confirmacao_do_gestor_recalcula(self):
        self.client.login(username="admin", password="Ponto@2025")
        inc = Inconsistencia.objects.get(tipo="MARCACAO_INCOMPLETA", colaborador__matricula="1001")
        r = self.client.post("/pendencias/confirmar/", {"inc": [inc.pk], f"classif_{inc.pk}": "TRABALHOU",
                                                        f"horarios_{inc.pk}": "17:00", f"obs_{inc.pk}": "esqueceu"})
        self.assertEqual(r.status_code, 302)
        d = DiaPonto.objects.get(colaborador__matricula="1001", data=date(2025, 12, 17))
        self.assertEqual([m["h"] for m in d.marcacoes], ["08:00", "12:00", "13:00", "17:00"])
        self.assertEqual(d.tipo_dia, "TRABALHADO")
        inc.refresh_from_db()
        self.assertEqual(inc.status, "CORRIGIDA")

    def test_gestor_ve_apenas_seu_setor(self):
        self.client.login(username="gestor.recepcao", password="Ponto@2025")
        r = self.client.get("/inconsistencias/?comp=2025-12")
        self.assertContains(r, "ANA PAULA SOUZA")
        self.assertNotContains(r, "BRUNO LIMA COSTA")
        self.assertEqual(self.client.get("/importar/").status_code, 403)
