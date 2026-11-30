"""
Pontuação determinística: recebe um perfil estruturado e devolve, para cada
vaga, classificação (Apto / Potencial / Não indicado), nota 0-100 e motivos.

O Claude só ESTRUTURA o currículo; a decisão é feita aqui, por regras
explícitas e auditáveis (importante para consistência entre recrutadores e
para a revisão humana exigida pela LGPD, art. 20).
"""
from __future__ import annotations

import unicodedata
from datetime import date

from config_vagas import ESTABILIDADE, NIVEIS_IDIOMA, PONTUACAO, VAGAS


# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------
def normalizar(txt: str) -> str:
    txt = unicodedata.normalize("NFKD", txt or "").encode("ascii", "ignore").decode()
    return txt.lower().strip()


def _mes(valor: str | None) -> tuple[int, int] | None:
    """'2023-04' -> (2023, 4)."""
    if not valor:
        return None
    try:
        ano, mes = valor[:7].split("-")
        return int(ano), max(1, min(12, int(mes)))
    except (ValueError, AttributeError):
        return None


def duracao_meses(exp: dict, hoje: date | None = None) -> int | None:
    hoje = hoje or date.today()
    ini = _mes(exp.get("inicio"))
    if not ini:
        return exp.get("meses") if isinstance(exp.get("meses"), int) else None
    fim = _mes(exp.get("fim"))
    if not fim:
        if not exp.get("atual"):
            return exp.get("meses") if isinstance(exp.get("meses"), int) else None
        fim = (hoje.year, hoje.month)
    meses = (fim[0] - ini[0]) * 12 + (fim[1] - ini[1]) + 1
    return max(meses, 0)


def nivel_idx(nivel: str | None) -> int:
    nivel = normalizar(nivel or "nenhum")
    return NIVEIS_IDIOMA.index(nivel) if nivel in NIVEIS_IDIOMA else 0


# ---------------------------------------------------------------------------
# Estabilidade (independe da vaga)
# ---------------------------------------------------------------------------
def avaliar_estabilidade(experiencias: list[dict], hoje: date | None = None) -> dict:
    cfg = ESTABILIDADE
    ignorar = set(cfg["vinculos_ignorados"])
    encerrados, atuais = [], []
    for e in experiencias:
        if normalizar(e.get("vinculo")) in ignorar:
            continue
        m = duracao_meses(e, hoje)
        if m is None:
            continue
        (atuais if e.get("atual") else encerrados).append((e, m))

    todos = encerrados + atuais
    if not todos:
        return {"status": "Sem histórico", "media_meses": None, "curtos": 0,
                "detalhe": "Sem vínculos com datas para avaliar"}

    minimo = cfg["meses_minimos_por_empresa"]
    curtos = [(e, m) for e, m in encerrados if m < minimo]
    longos = [m for _, m in todos if m >= minimo]
    media = round(sum(m for _, m in todos) / len(todos), 1)
    maior = max(m for _, m in todos)

    if not curtos:
        return {"status": "Estável", "media_meses": media, "curtos": 0,
                "detalhe": f"Todos os vínculos ≥ {minimo} meses (média {media}m)"}

    # Padrão recente pesa mais: as duas últimas saídas curtas = instável
    encerrados_ord = sorted(encerrados, key=lambda x: x[0].get("fim") or "", reverse=True)
    ultimos_curtos = len(encerrados_ord) >= 2 and all(m < minimo for _, m in encerrados_ord[:2])

    # proporção sobre TODOS os vínculos: o emprego atual longo também é evidência
    proporcao = len(curtos) / len(todos)
    media_demais = (sum(longos) / len(longos)) if longos else 0
    compensa = (maior >= cfg["meses_vinculo_longo"]
                or media_demais >= cfg["media_minima_compensacao"])

    if proporcao <= cfg["proporcao_max_curtos"] and compensa and not ultimos_curtos:
        return {"status": "Compensada", "media_meses": media, "curtos": len(curtos),
                "detalhe": (f"{len(curtos)} passagem(ns) < {minimo}m, compensada(s) por "
                            f"vínculo de {maior}m / média dos demais {media_demais:.0f}m")}

    motivo = "duas últimas saídas curtas" if ultimos_curtos else \
        f"{len(curtos)} de {len(todos)} vínculos < {minimo}m"
    return {"status": "Instável", "media_meses": media, "curtos": len(curtos),
            "detalhe": motivo}


# ---------------------------------------------------------------------------
# Avaliação por vaga
# ---------------------------------------------------------------------------
def _meses_por_codigo(perfil: dict, hoje: date | None) -> tuple[dict, set]:
    meses: dict[str, int] = {}
    em_hotel: set[str] = set()
    for e in perfil.get("experiencias", []):
        m = duracao_meses(e, hoje) or 0
        for cod in set(e.get("funcoes") or []):
            meses[cod] = meses.get(cod, 0) + m
            if e.get("hotelaria"):
                em_hotel.add(cod)
    return meses, em_hotel


def _curso_relevante(perfil: dict, vaga_cod: str, vaga: dict) -> str | None:
    chaves = [normalizar(k) for k in vaga["cursos"]]
    for c in perfil.get("cursos", []):
        if vaga_cod in (c.get("vagas") or []):
            return c.get("nome")
        nome = normalizar(f"{c.get('nome', '')} {c.get('instituicao', '')}")
        if any(k in nome for k in chaves):
            return c.get("nome")
    return None


def avaliar_vaga(perfil: dict, vaga_cod: str, estab: dict, hoje: date | None = None) -> dict:
    vaga = VAGAS[vaga_cod]
    p = PONTUACAO
    meses, em_hotel = _meses_por_codigo(perfil, hoje)
    motivos, alertas = [], []

    diretos = sum(meses.get(c, 0) for c in vaga["diretas"])
    adj = sum(meses.get(c, 0) * peso for c, peso in vaga["adjacentes"].items())
    equivalentes = diretos + adj

    # 1. Experiência
    pts_exp = min(equivalentes / vaga["meses_ideais"], 1) * p["experiencia"]
    relevantes = set(vaga["diretas"]) | set(vaga["adjacentes"])
    if em_hotel & relevantes:
        pts_exp += p["bonus_hotelaria"]
        motivos.append("experiência em hotelaria")
    if diretos:
        motivos.append(f"{diretos}m na função")
    if adj:
        motivos.append(f"{adj:.0f}m equivalentes em funções correlatas")

    # 2. Curso
    curso = _curso_relevante(perfil, vaga_cod, vaga)
    pts_curso = p["curso"] if curso else 0
    if curso:
        motivos.append(f"curso: {curso}")

    # 3. Estabilidade
    pts_estab = p["estabilidade"].get(estab["status"], 0)

    # 4. Idiomas
    idiomas = perfil.get("idiomas") or {}
    idiomas_ok, idiomas_parcial, pts_idioma = True, True, 0.0
    obrig = vaga["idiomas_obrigatorios"]
    desej = vaga["idiomas_desejaveis"]
    if obrig:
        atingidos = 0.0
        for lang, minimo in obrig.items():
            tem, precisa = nivel_idx(idiomas.get(lang)), nivel_idx(minimo)
            if tem >= precisa:
                atingidos += 1
            else:
                idiomas_ok = False
                alertas.append(f"{lang}: {idiomas.get(lang) or 'não informado'} (exige {minimo})")
                if tem >= 1:
                    atingidos += 0.5
                else:
                    idiomas_parcial = False
        pts_idioma = p["idiomas"] * atingidos / len(obrig)
    elif desej:
        hits = sum(1 for lang, m in desej.items() if nivel_idx(idiomas.get(lang)) >= nivel_idx(m))
        pts_idioma = p["idiomas"] * hits / len(desej)
        if hits:
            motivos.append("idioma como diferencial")

    nota = round(min(pts_exp + pts_curso + pts_estab + pts_idioma, 100), 1)

    # Elegibilidade
    base_direta = diretos >= vaga["meses_minimos"]
    base_curso = bool(curso) and vaga["curso_suficiente"]
    base_adjacente = equivalentes >= vaga["meses_minimos"]
    tem_base = base_direta or base_curso

    if not (tem_base or base_adjacente or curso):
        alertas.append("sem experiência ou curso na área")
    elif not tem_base:
        alertas.append("sem experiência direta suficiente" +
                       ("" if not curso else " (curso sozinho não basta para esta vaga)"))
    if vaga["lideranca"] and diretos < vaga["meses_minimos"]:
        alertas.append("sem liderança comprovada — avaliar como promoção/desenvolvimento")
    if estab["status"] == "Instável":
        alertas.append(f"instabilidade: {estab['detalhe']}")

    if tem_base and idiomas_ok and estab["status"] != "Instável" and nota >= p["corte_apto"]:
        classe = "Apto"
    elif ((tem_base or base_adjacente or (curso and vaga["curso_suficiente"]))
          and idiomas_parcial and (nota >= p["corte_potencial"] or base_curso)
          and (estab["status"] != "Instável" or base_direta)):
        classe = "Potencial"
    else:
        classe = "Não indicado"

    # Pretensão salarial x faixa
    pret = perfil.get("pretensao_salarial")
    faixa = vaga.get("faixa_salarial")
    if pret and faixa:
        if pret > faixa[1]:
            alertas.append(f"pretensão acima da faixa (R$ {faixa[1]:,.0f})".replace(",", "."))
        elif pret < faixa[0]:
            alertas.append("pretensão abaixo da faixa — checar senioridade/expectativa")

    return {
        "vaga": vaga_cod,
        "titulo": vaga["titulo"],
        "classe": classe,
        "nota": nota,
        "meses_diretos": diretos,
        "meses_equivalentes": round(equivalentes),
        "curso": curso,
        "motivos": "; ".join(motivos),
        "alertas": "; ".join(alertas),
    }


def avaliar_candidato(perfil: dict, hoje: date | None = None) -> dict:
    estab = avaliar_estabilidade(perfil.get("experiencias", []), hoje)
    resultados = [avaliar_vaga(perfil, cod, estab, hoje) for cod in VAGAS]
    ordem = {"Apto": 0, "Potencial": 1, "Não indicado": 2}
    resultados.sort(key=lambda r: (ordem[r["classe"]], -r["nota"]))
    return {"estabilidade": estab, "vagas": resultados}
