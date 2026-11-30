"""
Transforma o texto bruto de um currículo (página do Sólides, JSON da API
interna ou PDF) em um perfil estruturado.

Dois modos:
- Claude (recomendado): lê currículos bagunçados, datas em formatos variados,
  cargos com nomes diferentes ("room attendant", "arrumadeira") etc.
- Heurístico (sem chave de API): regex simples; útil para teste, mas erra mais.

As extrações com Claude ficam em cache (dados/cache_extracao) — reprocessar o
mesmo currículo não custa de novo.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import date
from pathlib import Path

from config_vagas import EXPERIENCIAS, NIVEIS_IDIOMA, VAGAS

MODELO_PADRAO = os.environ.get("TRIAGEM_MODELO", "claude-opus-5-5")

# ---------------------------------------------------------------------------
# Schema de saída (structured outputs)
# ---------------------------------------------------------------------------
_COD_EXP = list(EXPERIENCIAS)
_COD_VAGAS = list(VAGAS)
_NIVEL = {"type": "string", "enum": NIVEIS_IDIOMA}

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["nome", "cidade_bairro", "telefone", "email", "pretensao_salarial",
                 "pretensao_texto", "escolaridade", "experiencias", "cursos", "idiomas",
                 "observacoes"],
    "properties": {
        "nome": {"type": "string"},
        "cidade_bairro": {"type": "string"},
        "telefone": {"type": "string"},
        "email": {"type": "string"},
        "pretensao_salarial": {"type": ["number", "null"]},
        "pretensao_texto": {"type": "string"},
        "escolaridade": {"type": "string"},
        "experiencias": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["cargo", "empresa", "inicio", "fim", "atual", "vinculo",
                             "hotelaria", "funcoes"],
                "properties": {
                    "cargo": {"type": "string"},
                    "empresa": {"type": "string"},
                    "inicio": {"type": ["string", "null"]},
                    "fim": {"type": ["string", "null"]},
                    "atual": {"type": "boolean"},
                    "vinculo": {"type": "string",
                                "enum": ["clt", "pj", "temporario", "extra", "estagio",
                                         "freelancer", "desconhecido"]},
                    "hotelaria": {"type": "boolean"},
                    "funcoes": {"type": "array", "items": {"type": "string", "enum": _COD_EXP}},
                },
            },
        },
        "cursos": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["nome", "instituicao", "vagas"],
                "properties": {
                    "nome": {"type": "string"},
                    "instituicao": {"type": "string"},
                    "vagas": {"type": "array", "items": {"type": "string", "enum": _COD_VAGAS}},
                },
            },
        },
        "idiomas": {
            "type": "object",
            "additionalProperties": False,
            "required": ["ingles", "espanhol"],
            "properties": {"ingles": _NIVEL, "espanhol": _NIVEL},
        },
        "observacoes": {"type": "string"},
    },
}

_LISTA_EXP = "\n".join(f"- {k}: {v}" for k, v in EXPERIENCIAS.items())
_LISTA_VAGAS = "\n".join(f"- {k}: {v['titulo']}" for k, v in VAGAS.items())

SYSTEM = f"""Você estrutura currículos para o RH de uma rede de hotéis no Rio de Janeiro.
Extraia SOMENTE o que está no currículo; nunca invente dados. Campo ausente: string vazia,
null ou "nenhum" (idiomas).

Regras:
- Datas no formato AAAA-MM. Se só houver o ano, use AAAA-01 (início) / AAAA-12 (fim).
  Emprego atual: fim = null e atual = true. Se só houver a duração ("2 anos"), deixe datas
  null e registre a duração em observacoes.
- funcoes: classifique o cargo e as atividades descritas em 1+ códigos abaixo. Use a
  função real, não o título literal (ex.: "auxiliar operacional" que arrumava quartos =
  camareira). Promoções na mesma empresa = experiências separadas.
- hotelaria = true para hotel, pousada, hostel, resort, flat/apart-hotel, motel, navio de
  cruzeiro. Restaurantes e bares NÃO são hotelaria.
- vinculo: "temporario"/"extra" para temporada, eventos, freelas de garçom; "estagio" para
  estágio/jovem aprendiz; "desconhecido" se não houver indicação.
- cursos: só cursos profissionalizantes, técnicos, livres ou superiores relevantes
  (Senac, Senai, Sebrae, escolas de gastronomia, hotelaria, NR-10 etc.). Em "vagas",
  indique para quais vagas o curso é diretamente relevante.
- idiomas: nível declarado. "Noções"/"básico" = basico; "conversação"/"intermediário" =
  intermediario; "avançado" = avancado; "fluente"/"nativo" = fluente. Experiência
  comprovada atendendo estrangeiros sem nível declarado: no máximo basico, cite em
  observacoes.
- pretensao_salarial: valor mensal em reais, número puro (ex.: 2500). "A combinar" = null,
  copie o texto original em pretensao_texto.
- observacoes: até 2 frases com o que um recrutador de hotelaria precisa saber e não cabe
  nos campos (ex.: disponibilidade de escala 12x36, mora longe, lacunas grandes).

Códigos de experiência:
{_LISTA_EXP}

Códigos de vaga (para cursos):
{_LISTA_VAGAS}"""


# ---------------------------------------------------------------------------
# Extração com Claude
# ---------------------------------------------------------------------------
class ExtratorClaude:
    def __init__(self, pasta_cache: Path, modelo: str = MODELO_PADRAO):
        import anthropic  # import tardio: modo heurístico não precisa do SDK

        self.anthropic = anthropic
        self.client = anthropic.Anthropic()
        self.modelo = modelo
        self.cache = pasta_cache
        self.cache.mkdir(parents=True, exist_ok=True)

    def extrair(self, texto: str) -> dict:
        chave = hashlib.sha256(f"{self.modelo}\n{SYSTEM}\n{texto}".encode()).hexdigest()[:32]
        arq = self.cache / f"{chave}.json"
        if arq.exists():
            return json.loads(arq.read_text(encoding="utf-8"))

        resp = self.client.beta.messages.create(
            model=self.modelo,
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=[{"type": "text", "text": SYSTEM, "cache_control": {"type": "ephemeral"}}],
            output_config={"effort": "low",
                           "format": {"type": "json_schema", "schema": SCHEMA}},
            messages=[{"role": "user", "content": (
                f"Data de hoje: {date.today():%Y-%m}.\n\nCurrículo:\n<curriculo>\n"
                f"{texto}\n</curriculo>")}],
        )
        if resp.stop_reason == "refusal":
            raise RuntimeError("extração recusada pelo modelo")
        if resp.stop_reason == "max_tokens":
            raise RuntimeError("resposta truncada (max_tokens)")
        bruto = next((b.text for b in resp.content if b.type == "text"), "")
        perfil = json.loads(bruto)
        arq.write_text(json.dumps(perfil, ensure_ascii=False, indent=1), encoding="utf-8")
        return perfil


# ---------------------------------------------------------------------------
# Extração heurística (sem API) — qualidade limitada
# ---------------------------------------------------------------------------
_SINONIMOS = {
    "recepcao": r"recepcion|front ?desk|concierge|auditor noturno|night audit|guest relation",
    "reservas": r"reserva",
    "atendimento": r"atendente|atendimento|operador de caixa|vendedor",
    "camareira": r"camareir|arrumadeir|room attendant|aux\w* de governan|assist\w* de governan",
    "governanca_lideranca": r"governanta|supervisor\w* de governan|encarregad\w* de governan|lider de andar",
    "lavanderia": r"lavanderi|rouparia",
    "limpeza": r"servicos gerais|limpeza|faxin|zelador",
    "manutencao_lideranca": r"(supervisor|encarregad|chefe|coordenador)\w* de manuten",
    "manutencao": r"manuten|oficial de|meio oficial|predial",
    "eletrica": r"eletricist",
    "hidraulica": r"bombeiro hidraul|encanador",
    "refrigeracao": r"refrigera|ar.condicionado",
    "garcom": r"garcom|garconete|room service|atendente de salao",
    "cumim": r"cumim|commis de salao|runner",
    "chefe_fila": r"chefe de fila|chefe de rang|capitao",
    "maitre": r"maitre|gerente de salao",
    "barman": r"barman|barwoman|bartender|barista|mixolog",
    "mensageiro": r"mensageir|bell ?boy",
    "portaria": r"porteir|manobrist|controlador de acesso",
    "steward": r"steward|lavador de|copeir",
    "ajudante_cozinha": r"ajudante de cozinha",
    "auxiliar_cozinha": r"auxiliar de cozinha|aux\. de cozinha|chapeir|saladeir",
    "cozinheiro_lider": r"1. ?cozinheir|primeiro cozinheir|chef de partida|sous.?chef|chef de cozinha|chef executiv",
    "cozinheiro": r"cozinheir",
}
_HOTEL = r"hotel|pousada|hostel|resort|apart|flat|windsor|accor|ibis|novotel|mercure|sheraton|hilton|marriott|copacabana palace|fasano|othon|arena|atlantica"
_DATA = r"(\d{1,2})/(\d{4})"
_RANGE = re.compile(
    rf"{_DATA}\s*(?:-|–|a|ate|até)\s*(?:{_DATA}|(atual|atualmente|o momento|presente|hoje))",
    re.I)
_NIVEIS_TXT = [("fluente", r"fluente|nativo"), ("avancado", r"avancad"),
               ("intermediario", r"intermediari|conversac"), ("basico", r"basic|nocoes|nocao")]


def _norm(t: str) -> str:
    import unicodedata
    return unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode().lower()


def extrair_heuristico(texto: str) -> dict:
    linhas = [l.strip() for l in texto.splitlines() if l.strip()]
    norm = [_norm(l) for l in linhas]
    experiencias = []
    for i, ln in enumerate(norm):
        m = _RANGE.search(ln)
        if not m:
            continue
        contexto = " ".join(norm[max(0, i - 2): i + 1])
        funcoes = []
        for cod, pad in _SINONIMOS.items():
            if re.search(pad, contexto):
                if cod == "cozinheiro" and "cozinheiro_lider" in funcoes:
                    continue
                if cod == "manutencao" and "manutencao_lideranca" in funcoes:
                    continue
                funcoes.append(cod)
        atual = bool(m.group(5))
        experiencias.append({
            "cargo": linhas[i - 1] if i else linhas[i],
            "empresa": "",
            "inicio": f"{m.group(2)}-{int(m.group(1)):02d}",
            "fim": None if atual else f"{m.group(4)}-{int(m.group(3)):02d}",
            "atual": atual,
            "vinculo": "temporario" if re.search(r"tempora|extra|freela", contexto) else "desconhecido",
            "hotelaria": bool(re.search(_HOTEL, contexto)),
            "funcoes": funcoes or ["outro"],
        })

    texto_n = _norm(texto)
    idiomas = {}
    for lang, pad in (("ingles", r"ingles|english"), ("espanhol", r"espanhol|spanish")):
        nivel = "nenhum"
        for m in re.finditer(pad, texto_n):
            janela = texto_n[m.start(): m.start() + 60]
            for cod, p in _NIVEIS_TXT:
                if re.search(p, janela):
                    nivel = cod
                    break
            else:
                nivel = nivel if nivel != "nenhum" else "basico"
        idiomas[lang] = nivel

    cursos = []
    for l, n in zip(linhas, norm):
        if re.search(r"\bcurso\b|senac|senai|tecnico em|gastronomia|bartender|nr.?10", n):
            cursos.append({"nome": l[:120], "instituicao": "", "vagas": []})

    pret, pret_txt = None, ""
    m = re.search(r"pretens\w*[^\n\d]{0,40}?(?:r\$)?\s*([\d.]+(?:,\d{2})?)", texto_n)
    if m:
        pret_txt = m.group(0)
        try:
            pret = float(m.group(1).replace(".", "").replace(",", "."))
        except ValueError:
            pass
    elif re.search(r"pretens\w*.{0,30}combinar", texto_n):
        pret_txt = "a combinar"

    return {
        "nome": linhas[0][:80] if linhas else "",
        "cidade_bairro": "", "telefone": "", "email": "",
        "pretensao_salarial": pret, "pretensao_texto": pret_txt,
        "escolaridade": "", "experiencias": experiencias, "cursos": cursos,
        "idiomas": idiomas, "observacoes": "extração heurística (sem IA) — conferir",
    }
