from datetime import date, time
from types import SimpleNamespace

from django.test import SimpleTestCase

from ponto import engine


def cfg(**kw):
    base = dict(tolerancia_marcacao_min=5, tolerancia_diaria_min=10, limite_he_diario_min=120, interjornada_min=660,
                intrajornada_min=55, intrajornada_curta_min=15, max_dias_consecutivos=6, max_domingos_consecutivos=2,
                prorrogacao_noturna=True, feriado_12x36_compensado=True)
    base.update(kw)
    return SimpleNamespace(**base)


def colab(escala="PADRAO", e=time(8), s=time(17), iv=60):
    return SimpleNamespace(pk=1, nome="Fulano", escala=escala, entrada=e, saida=s, intervalo_min=iv)


class Dia(SimpleNamespace):
    @property
    def marcacoes_texto(self):
        return " ".join(m["h"] for m in self.marcacoes)

    @property
    def tipo_efetivo(self):
        return self.classificacao_gestor or self.tipo_dia


def dia(d, horas=(), oc="", gestor=""):
    return Dia(data=d, marcacoes=[{"h": h.rstrip("*"), "ajustada": h.endswith("*")} for h in horas], ocorrencia=oc,
               horario_previsto=[], classificacao_gestor=gestor, motivo_ajuste="", pk=d.toordinal())


def calc(d, c=None, conf=None, feriados=()):
    engine.calcular_dia(d, c or colab(), conf or cfg(), set(feriados))
    return d


class CalculoDiaTest(SimpleTestCase):
    def test_jornada_normal_sem_apontamento(self):
        d = calc(dia(date(2025, 12, 1), ["08:03", "12:00", "13:00", "17:02"]))
        self.assertEqual((d.atraso_min, d.he_min, d.debito_min), (0, 0, 0))
        self.assertEqual(d.trabalhado_min, 479)

    def test_atraso_e_debito(self):
        d = calc(dia(date(2025, 12, 1), ["08:30", "12:00", "13:00", "17:00"]))
        self.assertEqual(d.atraso_min, 30)
        self.assertEqual(d.debito_min, 30)

    def test_atraso_compensado_no_dia_nao_gera_debito(self):
        d = calc(dia(date(2025, 12, 1), ["08:30", "12:00", "13:00", "17:30"]))
        self.assertEqual(d.atraso_min, 30)
        self.assertEqual(d.debito_min, 0)

    def test_he(self):
        d = calc(dia(date(2025, 12, 1), ["08:00", "12:00", "13:00", "20:30"]))
        self.assertEqual(d.he_min, 210)

    def test_noturno_com_prorrogacao(self):
        c = colab("12X36", time(19), time(7))
        d = calc(dia(date(2025, 12, 1), ["19:00", "23:00", "00:00", "07:00"]), c)
        self.assertEqual(d.trabalhado_min, 660)
        self.assertEqual(d.noturno_min, 60 + 300 + 120)
        self.assertEqual(d.he_min, 0)

    def test_classificacao_ocorrencias(self):
        self.assertEqual(calc(dia(date(2025, 12, 1), oc="Atestado médico")).tipo_dia, "ATESTADO")
        self.assertEqual(calc(dia(date(2025, 12, 1), oc="FALTA INJUSTIFICADA")).tipo_dia, "FALTA")
        self.assertEqual(calc(dia(date(2025, 12, 1), oc="Férias")).tipo_dia, "FERIAS")
        self.assertEqual(calc(dia(date(2025, 12, 1), oc="Folga compensação feriado")).tipo_dia, "COMPENSACAO")
        self.assertEqual(calc(dia(date(2025, 12, 1))).tipo_dia, "SEM_REGISTRO")
        self.assertEqual(calc(dia(date(2025, 12, 1), ["08:00", "12:00", "13:00"])).tipo_dia, "INCOMPLETO")

    def test_trabalho_em_folga_e_100(self):
        d = calc(dia(date(2025, 12, 1), ["08:00", "12:00"], oc="FOLGA"))
        self.assertEqual(d.he_folga_min, 240)

    def test_feriado(self):
        d = calc(dia(date(2025, 12, 25), ["08:00", "12:00", "13:00", "17:00"]), feriados=[date(2025, 12, 25)])
        self.assertEqual(d.feriado_min, 480)


class RegrasTest(SimpleTestCase):
    def rodar(self, dias, c=None, conf=None):
        c = c or colab()
        for d in dias:
            calc(d, c, conf)
        return engine.detectar_inconsistencias(c, dias, date(2025, 12, 1), conf or cfg(), set())

    def tipos(self, achados):
        return sorted(a.tipo for a in achados)

    def test_dias_consecutivos(self):
        dias = [dia(date(2025, 12, i), ["08:00", "12:00", "13:00", "17:00"]) for i in range(1, 9)]
        a = [x for x in self.rodar(dias) if x.tipo == "DIAS_CONSECUTIVOS"]
        self.assertEqual(len(a), 1)
        self.assertEqual(a[0].destaque, [date(2025, 12, 7), date(2025, 12, 8)])

    def test_domingos_consecutivos(self):
        dias = [dia(date(2025, 12, d), ["08:00", "12:00", "13:00", "17:00"]) for d in (7, 14, 21)]
        self.assertIn("DOMINGOS_CONSECUTIVOS", self.tipos(self.rodar(dias)))

    def test_interjornada_e_intrajornada(self):
        dias = [dia(date(2025, 12, 1), ["08:00", "12:00", "13:00", "23:00"]),
                dia(date(2025, 12, 2), ["08:00", "12:00", "12:20", "17:00"])]
        t = self.tipos(self.rodar(dias))
        self.assertIn("INTERJORNADA", t)
        self.assertIn("INTRAJORNADA", t)
        self.assertIn("HE_ACIMA_LIMITE", t)

    def test_he_12x36(self):
        c = colab("12X36", time(7), time(19))
        dias = [dia(date(2025, 12, 1), ["07:00", "12:00", "13:00", "19:40"])]
        self.assertIn("HE_12X36", self.tipos(self.rodar(dias, c)))

    def test_pendencias_e_ajuste(self):
        dias = [dia(date(2025, 12, 1), oc="FALTA"), dia(date(2025, 12, 2)),
                dia(date(2025, 12, 3), ["08:00", "12:00", "13:00"]),
                dia(date(2025, 12, 4), ["08:00*", "12:00", "13:00", "17:00"])]
        t = self.tipos(self.rodar(dias))
        for esperado in ("FALTA_CONFIRMAR", "SEM_REGISTRO", "MARCACAO_INCOMPLETA", "AJUSTE_SEM_MOTIVO"):
            self.assertIn(esperado, t)

    def test_gestor_classificou_nao_gera_pendencia(self):
        dias = [dia(date(2025, 12, 1), oc="FALTA", gestor="ATESTADO")]
        self.assertNotIn("FALTA_CONFIRMAR", self.tipos(self.rodar(dias)))
