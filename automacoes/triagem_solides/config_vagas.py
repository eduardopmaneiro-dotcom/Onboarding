"""
Catálogo de vagas e regras de triagem.

TUDO que define "quem é apto" está neste arquivo, de propósito: o RH pode
ajustar critérios sem mexer na lógica. Cada alteração aqui muda o resultado
da triagem — registre no histórico do git o porquê.

Conceitos:
- EXPERIENCIAS: códigos usados para classificar cada experiência do currículo
  (o Claude ou o extrator heurístico mapeiam o cargo do currículo para 1+ códigos).
- VAGAS: para cada vaga, quais códigos contam como experiência direta, quais
  contam parcialmente (adjacentes, com peso), meses mínimos/ideais, idiomas, etc.
"""

# ---------------------------------------------------------------------------
# Códigos de experiência (o que o candidato JÁ FEZ)
# ---------------------------------------------------------------------------
EXPERIENCIAS = {
    "recepcao": "Recepcionista de hotel/pousada/hostel, front desk, concierge, auditor noturno, guest relations",
    "reservas": "Agente/assistente de reservas, central de reservas, revenue júnior",
    "atendimento": "Atendimento ao cliente fora da hotelaria (loja, call center, consultório, balcão)",
    "camareira": "Camareira(o), arrumadeira(o), auxiliar/assistente de governança, room attendant",
    "governanca_lideranca": "Governanta, supervisora/encarregada de governança, líder de andar",
    "lavanderia": "Lavanderia/rouparia (hotelaria ou hospital)",
    "limpeza": "Auxiliar de serviços gerais, auxiliar de limpeza, faxineira(o), zeladoria, áreas comuns",
    "manutencao": "Manutenção predial/geral, oficial de manutenção, meio oficial, faz-tudo",
    "eletrica": "Eletricista predial/industrial",
    "hidraulica": "Bombeiro hidráulico, encanador",
    "refrigeracao": "Técnico/mecânico de refrigeração e ar-condicionado",
    "manutencao_lideranca": "Supervisor/encarregado/chefe de manutenção, líder de equipe técnica",
    "garcom": "Garçom/garçonete, atendente de salão, room service",
    "cumim": "Cumim, commis de salão, auxiliar de garçom, runner",
    "chefe_fila": "Chefe de fila, chefe de rang, capitão de salão",
    "maitre": "Maître, gerente/supervisor de salão ou de A&B operacional",
    "barman": "Barman/barwoman, bartender, mixologista, auxiliar de bar",
    "mensageiro": "Mensageiro, bellboy, carregador de bagagem",
    "portaria": "Porteiro, controlador de acesso, manobrista, doorman",
    "steward": "Steward, lavador de pratos/panelas, copeiro de cozinha",
    "ajudante_cozinha": "Ajudante de cozinha",
    "auxiliar_cozinha": "Auxiliar de cozinha, preparador, saladeiro, pizzaiolo auxiliar, chapeiro",
    "cozinheiro": "Cozinheiro(a), 2º/3º cozinheiro, cozinheiro de produção, commis de cozinha",
    "cozinheiro_lider": "1º cozinheiro, chef de partida, sous chef, chef de cozinha, chef executivo",
    "outro": "Qualquer outra experiência",
}

NIVEIS_IDIOMA = ["nenhum", "basico", "intermediario", "avancado", "fluente"]

# ---------------------------------------------------------------------------
# Regras gerais
# ---------------------------------------------------------------------------
ESTABILIDADE = {
    # vínculo encerrado com menos que isso = "passagem curta"
    "meses_minimos_por_empresa": 6,
    # passagens curtas toleradas, em proporção dos vínculos encerrados
    "proporcao_max_curtos": 1 / 3,
    # o que "compensa" passagens curtas: pelo menos um vínculo longo...
    "meses_vinculo_longo": 24,
    # ...ou média dos demais vínculos acima disso
    "media_minima_compensacao": 18,
    # vínculos que NÃO contam como instabilidade (temporada, extra, estágio)
    "vinculos_ignorados": ["temporario", "estagio", "freelancer", "extra"],
}

PONTUACAO = {
    "experiencia": 50,  # proporcional a meses equivalentes / meses ideais
    "bonus_hotelaria": 5,  # experiência relevante feita em hotel/pousada
    "curso": 15,
    "estabilidade": {"Estável": 25, "Compensada": 15, "Sem histórico": 10, "Instável": 0},
    "idiomas": 10,
    "corte_apto": 55,
    "corte_potencial": 35,
}

# ---------------------------------------------------------------------------
# Vagas
# ---------------------------------------------------------------------------
# faixa_salarial: (mínimo, máximo) em R$ brutos/mês. Deixe None até o RH
# preencher com a tabela salarial / CCT vigente — o relatório só sinaliza
# "acima da faixa" quando a faixa estiver preenchida.
#
# curso_suficiente: se um curso profissionalizante sozinho (sem experiência)
# basta para considerar o candidato elegível.

def _vaga(titulo, diretas, adjacentes=None, meses_min=6, meses_ideais=24,
          cursos=None, curso_suficiente=True, idiomas_obrigatorios=None,
          idiomas_desejaveis=None, faixa_salarial=None, lideranca=False):
    return {
        "titulo": titulo,
        "diretas": diretas,
        "adjacentes": adjacentes or {},
        "meses_minimos": meses_min,
        "meses_ideais": meses_ideais,
        "cursos": cursos or [],
        "curso_suficiente": curso_suficiente,
        "idiomas_obrigatorios": idiomas_obrigatorios or {},
        "idiomas_desejaveis": idiomas_desejaveis or {},
        "faixa_salarial": faixa_salarial,
        "lideranca": lideranca,
    }


VAGAS = {
    "recepcionista": _vaga(
        "Recepcionista de Hotel",
        diretas=["recepcao"],
        adjacentes={"reservas": 0.8, "atendimento": 0.4, "portaria": 0.3, "mensageiro": 0.3},
        cursos=["recepção", "recepcionista", "hotelaria", "hospedagem", "turismo", "front office"],
        idiomas_obrigatorios={"ingles": "intermediario", "espanhol": "intermediario"},
    ),
    "camareira": _vaga(
        "Camareira(o)",
        diretas=["camareira"],
        adjacentes={"limpeza": 0.6, "lavanderia": 0.5, "governanca_lideranca": 1.0},
        cursos=["camareira", "governança", "arrumadeira", "hotelaria"],
    ),
    "supervisor_governanca": _vaga(
        "Supervisora de Governança",
        diretas=["governanca_lideranca"],
        adjacentes={"camareira": 0.35, "lavanderia": 0.2},
        meses_min=12, meses_ideais=36,
        cursos=["governança", "governanta", "hotelaria", "liderança"],
        curso_suficiente=False, lideranca=True,
    ),
    "supervisor_manutencao": _vaga(
        "Supervisor de Manutenção",
        diretas=["manutencao_lideranca"],
        adjacentes={"manutencao": 0.35, "eletrica": 0.35, "hidraulica": 0.3, "refrigeracao": 0.35},
        meses_min=12, meses_ideais=36,
        cursos=["manutenção predial", "eletrotécnica", "eletricista", "nr-10", "nr10",
                "refrigeração", "mecânica", "edificações", "liderança"],
        curso_suficiente=False, lideranca=True,
    ),
    # Interpretação: manutenção predial geral (elétrica, hidráulica, pintura,
    # alvenaria, ar-condicionado). Ajuste se o foco for outro.
    "manutencao_geral": _vaga(
        "Manutenção Geral",
        diretas=["manutencao", "manutencao_lideranca"],
        adjacentes={"eletrica": 0.8, "hidraulica": 0.8, "refrigeracao": 0.8},
        cursos=["manutenção predial", "eletricista", "nr-10", "nr10", "hidráulica",
                "refrigeração", "ar-condicionado", "pintura", "pedreiro", "edificações"],
    ),
    "aux_servicos_gerais": _vaga(
        "Auxiliar de Serviços Gerais",
        diretas=["limpeza"],
        adjacentes={"camareira": 0.8, "lavanderia": 0.6, "steward": 0.5},
        meses_ideais=12,
        cursos=["limpeza", "serviços gerais", "zeladoria"],
    ),
    "garcom": _vaga(
        "Garçom/Garçonete",
        diretas=["garcom", "chefe_fila"],
        adjacentes={"cumim": 0.6, "barman": 0.4, "maitre": 1.0},
        cursos=["garçom", "garçonete", "serviço de sala", "alimentos e bebidas", "a&b", "sommelier"],
        idiomas_desejaveis={"ingles": "basico", "espanhol": "basico"},
    ),
    "cumim": _vaga(
        "Cumim",
        diretas=["cumim"],
        adjacentes={"garcom": 1.0, "steward": 0.3, "atendimento": 0.2},
        meses_min=3, meses_ideais=12,
        cursos=["garçom", "cumim", "serviço de sala", "alimentos e bebidas"],
    ),
    "ajudante_cozinha": _vaga(
        "Ajudante de Cozinha",
        diretas=["ajudante_cozinha", "auxiliar_cozinha"],
        adjacentes={"steward": 0.6, "cozinheiro": 1.0},
        meses_min=3, meses_ideais=12,
        cursos=["cozinha", "culinária", "gastronomia", "manipulação de alimentos", "boas práticas"],
    ),
    "auxiliar_cozinha": _vaga(
        "Auxiliar de Cozinha",
        diretas=["auxiliar_cozinha", "ajudante_cozinha"],
        adjacentes={"steward": 0.4, "cozinheiro": 1.0},
        meses_ideais=18,
        cursos=["cozinha", "culinária", "gastronomia", "manipulação de alimentos", "boas práticas"],
    ),
    "cozinheiro_3": _vaga(
        "3º Cozinheiro",
        diretas=["cozinheiro", "cozinheiro_lider"],
        adjacentes={"auxiliar_cozinha": 0.5, "ajudante_cozinha": 0.4},
        meses_min=6, meses_ideais=18,
        cursos=["gastronomia", "cozinheiro", "culinária", "técnico em cozinha"],
    ),
    "cozinheiro_2": _vaga(
        "2º Cozinheiro",
        diretas=["cozinheiro", "cozinheiro_lider"],
        adjacentes={"auxiliar_cozinha": 0.3},
        meses_min=18, meses_ideais=36,
        cursos=["gastronomia", "cozinheiro", "técnico em cozinha"],
        curso_suficiente=False,
    ),
    "cozinheiro_1": _vaga(
        "1º Cozinheiro",
        diretas=["cozinheiro_lider"],
        adjacentes={"cozinheiro": 0.5},
        meses_min=12, meses_ideais=36,
        cursos=["gastronomia", "chef", "técnico em cozinha"],
        curso_suficiente=False, lideranca=True,
    ),
    "maitre": _vaga(
        "Maître",
        diretas=["maitre"],
        adjacentes={"chefe_fila": 0.6, "garcom": 0.3},
        meses_min=12, meses_ideais=36,
        cursos=["alimentos e bebidas", "a&b", "maître", "sommelier", "hotelaria", "liderança"],
        curso_suficiente=False, lideranca=True,
        idiomas_desejaveis={"ingles": "intermediario", "espanhol": "basico"},
    ),
    "chefe_fila": _vaga(
        "Chefe de Fila",
        diretas=["chefe_fila"],
        adjacentes={"garcom": 0.5, "maitre": 1.0},
        meses_min=12, meses_ideais=30,
        cursos=["alimentos e bebidas", "a&b", "garçom", "serviço de sala", "liderança"],
        curso_suficiente=False, lideranca=True,
        idiomas_desejaveis={"ingles": "basico", "espanhol": "basico"},
    ),
    "barman": _vaga(
        "Barman/Barwoman",
        diretas=["barman"],
        adjacentes={"garcom": 0.3},
        cursos=["bartender", "barman", "coquetelaria", "mixologia", "drinks"],
        idiomas_desejaveis={"ingles": "basico", "espanhol": "basico"},
    ),
    "mensageiro": _vaga(
        "Mensageiro",
        diretas=["mensageiro"],
        adjacentes={"portaria": 0.7, "recepcao": 0.6, "atendimento": 0.3},
        meses_min=3, meses_ideais=12,
        cursos=["hotelaria", "hospedagem", "turismo", "recepção"],
        idiomas_desejaveis={"ingles": "basico", "espanhol": "basico"},
    ),
}
