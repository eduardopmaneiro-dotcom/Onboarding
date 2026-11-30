import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from avaliar import avaliar_candidato, avaliar_estabilidade  # noqa: E402
from extrair_perfil import extrair_heuristico  # noqa: E402

HOJE = date(2026, 11, 30)


def exp(funcoes, inicio, fim=None, atual=False, vinculo="clt", hotelaria=True):
    return {"cargo": "", "empresa": "", "inicio": inicio, "fim": fim, "atual": atual,
            "vinculo": vinculo, "hotelaria": hotelaria, "funcoes": funcoes}


def classe(res, vaga):
    return next(v for v in res["vagas"] if v["vaga"] == vaga)


def test_estavel():
    e = avaliar_estabilidade([exp(["camareira"], "2020-01", "2022-12"),
                              exp(["camareira"], "2023-01", atual=True)], HOJE)
    assert e["status"] == "Estável"


def test_curto_compensado_por_vinculo_longo():
    e = avaliar_estabilidade([exp(["garcom"], "2017-01", "2021-12"),
                              exp(["garcom"], "2022-01", "2022-03"),
                              exp(["garcom"], "2022-04", "2024-06"),
                              exp(["garcom"], "2024-07", atual=True)], HOJE)
    assert e["status"] == "Compensada"


def test_duas_ultimas_saidas_curtas_instavel():
    e = avaliar_estabilidade([exp(["garcom"], "2015-01", "2021-12"),
                              exp(["garcom"], "2022-01", "2022-03"),
                              exp(["garcom"], "2022-04", "2022-07")], HOJE)
    assert e["status"] == "Instável"


def test_temporada_nao_conta_como_instabilidade():
    e = avaliar_estabilidade([exp(["garcom"], "2023-12", "2024-02", vinculo="temporario"),
                              exp(["garcom"], "2024-12", "2025-02", vinculo="temporario"),
                              exp(["garcom"], "2025-03", atual=True)], HOJE)
    assert e["status"] == "Estável"


def test_recepcao_exige_idiomas():
    base = {"experiencias": [exp(["recepcao"], "2021-01", atual=True)], "cursos": []}
    sem = avaliar_candidato({**base, "idiomas": {"ingles": "basico", "espanhol": "nenhum"}}, HOJE)
    com = avaliar_candidato({**base, "idiomas": {"ingles": "avancado", "espanhol": "intermediario"}}, HOJE)
    assert classe(sem, "recepcionista")["classe"] != "Apto"
    assert classe(com, "recepcionista")["classe"] == "Apto"


def test_curso_sem_experiencia_vale_para_operacional_nao_para_lideranca():
    p = {"experiencias": [], "idiomas": {},
         "cursos": [{"nome": "Curso de Governança Hoteleira - Senac", "instituicao": "", "vagas": []}]}
    r = avaliar_candidato(p, HOJE)
    assert classe(r, "camareira")["classe"] == "Potencial"
    assert classe(r, "supervisor_governanca")["classe"] == "Não indicado"


def test_camareira_experiente_e_potencial_supervisora():
    p = {"experiencias": [exp(["camareira"], "2018-01", atual=True)], "cursos": [], "idiomas": {}}
    r = avaliar_candidato(p, HOJE)
    assert classe(r, "camareira")["classe"] == "Apto"
    assert classe(r, "supervisor_governanca")["classe"] == "Potencial"


def test_heuristico_le_curriculo_simples():
    texto = """Maria da Silva
Pretensão salarial: R$ 2.300,00
Experiência
Camareira - Hotel Atlântico
03/2019 - 08/2023
Auxiliar de serviços gerais - Condomínio Sol
09/2023 - atual
Idiomas: Inglês básico
Curso de Camareira em Meios de Hospedagem - SENAC"""
    p = extrair_heuristico(texto)
    assert p["pretensao_salarial"] == 2300.0
    assert p["idiomas"]["ingles"] == "basico"
    assert p["experiencias"][0]["funcoes"] == ["camareira"]
    assert p["experiencias"][0]["hotelaria"] is True
    assert p["experiencias"][1]["atual"] is True
    r = avaliar_candidato(p, HOJE)
    assert classe(r, "camareira")["classe"] == "Apto"
