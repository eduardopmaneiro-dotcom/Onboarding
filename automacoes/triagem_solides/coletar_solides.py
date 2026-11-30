"""
Coleta de currículos no Banco de Talentos do Sólides (hr.solides.com) com
Playwright, usando o SEU login (o navegador abre visível; você entra com
usuário/senha/2FA normalmente; a sessão fica salva em .perfil_navegador/).

Três fontes de dados, combinadas:
1. Rede: todo JSON que o próprio Sólides baixa (lista e perfil de candidatos)
   é gravado em dados/rede/. É a fonte mais rica e resistente a mudanças de layout.
2. Automático: clica em cada card da lista, lê o painel do perfil e pagina.
   Seletores em SELETORES abaixo — calibre com `python triagem.py diagnostico`.
3. Assistido: se os seletores não acharem os cards, VOCÊ navega/clica nos
   candidatos e o script grava cada perfil aberto. ENTER no terminal encerra.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from pathlib import Path

URL_PADRAO = "https://hr.solides.com/talent-bank?copilot_class_list=copilot_ats"

# Seletores tentados em ordem. O Sólides muda o front com frequência; rode o
# diagnóstico e ajuste aqui se a coleta automática não encontrar os cards.
SELETORES = {
    "card": [
        "[data-testid*='candidate-card']",
        "[data-testid*='talent'] [role='row']",
        "[class*='CandidateCard']",
        "[class*='candidate-card']",
        "[class*='talent-card']",
        "table tbody tr",
        "[role='listitem']",
    ],
    "painel_perfil": [
        "[role='dialog']",
        "[class*='Drawer']",
        "[class*='drawer']",
        "[class*='profile']",
        "[class*='Profile']",
        "main",
    ],
    "proxima_pagina": [
        "button[aria-label*='próxima' i]",
        "button[aria-label*='next' i]",
        "[class*='pagination'] li:last-child button",
        "button:has-text('Próxima')",
        "button:has-text('Carregar mais')",
        "button:has-text('Ver mais')",
    ],
    "fechar_painel": [
        "[role='dialog'] button[aria-label*='fechar' i]",
        "[role='dialog'] button[aria-label*='close' i]",
        "button:has-text('Fechar')",
    ],
}

_CHAVES_NOME = {"name", "nome", "fullname", "full_name", "candidatename", "candidate_name"}
_CHAVES_CV = {"experience", "experiences", "experiencias", "professionalexperiences",
              "professional_experiences", "workexperience", "work_experiences", "jobs",
              "curriculum", "resume", "courses", "cursos", "languages", "idiomas",
              "salaryexpectation", "salary_expectation", "pretensaosalarial"}


def _h(txt: str) -> str:
    return hashlib.sha1(txt.encode("utf-8", "ignore")).hexdigest()[:16]


class Coletor:
    def __init__(self, pasta_dados: Path, url: str = URL_PADRAO, headless: bool = False):
        self.dados = pasta_dados
        self.url = url
        self.headless = headless
        self.pasta_rede = pasta_dados / "rede"
        self.pasta_paginas = pasta_dados / "paginas"
        for p in (self.pasta_rede, self.pasta_paginas):
            p.mkdir(parents=True, exist_ok=True)
        self.perfil_navegador = pasta_dados.parent / ".perfil_navegador"
        self._vistos: set[str] = set()
        self._n_rede = 0

    # -- infraestrutura ------------------------------------------------------
    def _abrir(self, pw):
        ctx = pw.chromium.launch_persistent_context(
            str(self.perfil_navegador), headless=self.headless,
            viewport={"width": 1440, "height": 900}, locale="pt-BR",
            executable_path=os.environ.get("TRIAGEM_CHROMIUM") or None)
        ctx.on("response", self._capturar_resposta)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        return ctx, page

    def _capturar_resposta(self, resp):
        try:
            if "json" not in (resp.headers.get("content-type") or ""):
                return
            if "solides" not in resp.url:
                return
            corpo = resp.text()
            if len(corpo) < 200:
                return
            chave = _h(resp.url + corpo)
            if chave in self._vistos:
                return
            self._vistos.add(chave)
            self._n_rede += 1
            (self.pasta_rede / f"{self._n_rede:05d}_{chave}.json").write_text(
                json.dumps({"url": resp.url, "corpo": corpo}, ensure_ascii=False),
                encoding="utf-8")
        except Exception:
            pass  # respostas de redirect/streams não têm corpo — ignorar

    def _primeiro(self, page, chave, minimo=1):
        for sel in SELETORES[chave]:
            try:
                loc = page.locator(sel)
                if loc.count() >= minimo:
                    return sel, loc
            except Exception:
                continue
        return None, None

    def _garantir_login(self, page):
        page.goto(self.url, wait_until="domcontentloaded")
        page.wait_for_timeout(3000)
        if re.search(r"login|signin|auth|sso", page.url, re.I) or "talent-bank" not in page.url:
            print("\n>> Faça login no navegador que abriu (usuário, senha, 2FA).")
            input(">> Quando a tela do Banco de Talentos aparecer, pressione ENTER aqui... ")
            if "talent-bank" not in page.url:
                page.goto(self.url, wait_until="domcontentloaded")
        try:
            page.wait_for_load_state("networkidle", timeout=20000)
        except Exception:
            pass

    def _salvar_pagina(self, page, origem: str, texto: str) -> bool:
        texto = (texto or "").strip()
        if len(texto) < 150:
            return False
        chave = _h(texto)
        arq = self.pasta_paginas / f"{chave}.json"
        if arq.exists():
            return False
        arq.write_text(json.dumps({"url": page.url, "origem": origem, "texto": texto},
                                  ensure_ascii=False), encoding="utf-8")
        return True

    # -- modos ---------------------------------------------------------------
    def diagnostico(self):
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            ctx, page = self._abrir(pw)
            self._garantir_login(page)
            page.wait_for_timeout(4000)
            diag = self.dados / "diagnostico"
            diag.mkdir(exist_ok=True)
            page.screenshot(path=str(diag / "tela.png"), full_page=True)
            (diag / "pagina.html").write_text(page.content(), encoding="utf-8")
            relatorio = {"url": page.url, "seletores": {}}
            for chave, lista in SELETORES.items():
                relatorio["seletores"][chave] = {}
                for sel in lista:
                    try:
                        relatorio["seletores"][chave][sel] = page.locator(sel).count()
                    except Exception as e:
                        relatorio["seletores"][chave][sel] = f"erro: {e}"
            relatorio["respostas_json_capturadas"] = sorted(
                {json.loads(p.read_text())["url"].split("?")[0]
                 for p in self.pasta_rede.glob("*.json")})
            (diag / "diagnostico.json").write_text(
                json.dumps(relatorio, ensure_ascii=False, indent=2), encoding="utf-8")
            print(json.dumps(relatorio, ensure_ascii=False, indent=2))
            print(f"\nArquivos em {diag}/ (tela.png, pagina.html, diagnostico.json)")
            ctx.close()

    def coletar(self, max_paginas: int = 50, max_candidatos: int = 2000, assistido=False):
        from playwright.sync_api import sync_playwright
        with sync_playwright() as pw:
            ctx, page = self._abrir(pw)
            self._garantir_login(page)
            sel_card, _ = self._primeiro(page, "card", minimo=2)
            if assistido or not sel_card:
                if not sel_card:
                    print("\n!! Não reconheci os cards de candidato automaticamente.")
                self._modo_assistido(page)
            else:
                self._modo_automatico(page, sel_card, max_paginas, max_candidatos)
            ctx.close()
        print(f"\nColeta concluída: {len(list(self.pasta_paginas.glob('*.json')))} perfis "
              f"de tela e {self._n_rede} respostas JSON gravadas em {self.dados}/")

    def _modo_automatico(self, page, sel_card, max_paginas, max_candidatos):
        print(f">> Coleta automática (cards: {sel_card})")
        total = 0
        for n_pag in range(1, max_paginas + 1):
            cards = page.locator(sel_card)
            qtd = cards.count()
            print(f"   página {n_pag}: {qtd} cards")
            for i in range(qtd):
                if total >= max_candidatos:
                    return
                try:
                    card = page.locator(sel_card).nth(i)
                    card.scroll_into_view_if_needed(timeout=5000)
                    url_antes = page.url
                    card.click(timeout=5000)
                    page.wait_for_timeout(1800)
                    try:
                        page.wait_for_load_state("networkidle", timeout=8000)
                    except Exception:
                        pass
                    _, painel = self._primeiro(page, "painel_perfil")
                    texto = painel.first.inner_text(timeout=5000) if painel else page.inner_text("body")
                    if self._salvar_pagina(page, "automatico", texto):
                        total += 1
                    # voltar para a lista
                    if page.url != url_antes:
                        page.go_back(wait_until="domcontentloaded")
                        page.wait_for_timeout(1500)
                    else:
                        sel_fechar, fechar = self._primeiro(page, "fechar_painel")
                        if fechar:
                            fechar.first.click(timeout=3000)
                        else:
                            page.keyboard.press("Escape")
                        page.wait_for_timeout(600)
                except Exception as e:
                    print(f"   ! card {i}: {type(e).__name__}: {str(e)[:120]}")
                    page.keyboard.press("Escape")
            sel_prox, prox = self._primeiro(page, "proxima_pagina")
            if not prox or not prox.first.is_enabled():
                break
            prox.first.click()
            page.wait_for_timeout(2500)
        print(f">> {total} perfis lidos na tela")

    def _modo_assistido(self, page):
        print("\n>> MODO ASSISTIDO: no navegador, filtre o banco de talentos e abra os")
        print("   candidatos um a um (ou role a lista). Cada perfil aberto é gravado.")
        print("   Pressione ENTER aqui quando terminar.\n")
        parar = threading.Event()
        threading.Thread(target=lambda: (input(), parar.set()), daemon=True).start()
        ultimo, n = "", 0
        while not parar.is_set():
            try:
                _, painel = self._primeiro(page, "painel_perfil")
                texto = painel.first.inner_text(timeout=2000) if painel else page.inner_text("body")
                h = _h(texto)
                if h != ultimo and self._salvar_pagina(page, "assistido", texto):
                    n += 1
                    print(f"   + perfil {n} gravado ({page.url[:80]})")
                ultimo = h
            except Exception:
                pass
            page.wait_for_timeout(1500)


# ---------------------------------------------------------------------------
# Conversão do material coletado em "registros de candidato"
# ---------------------------------------------------------------------------
def _parece_candidato(d: dict) -> bool:
    chaves = {re.sub(r"[^a-z_]", "", k.lower()) for k in d}
    return bool(chaves & _CHAVES_NOME) and len(chaves & _CHAVES_CV) >= 1


def _varrer(obj, achados):
    if isinstance(obj, dict):
        if _parece_candidato(obj):
            achados.append(obj)
            return
        for v in obj.values():
            _varrer(v, achados)
    elif isinstance(obj, list):
        for v in obj:
            _varrer(v, achados)


def _nome(d: dict) -> str:
    for k, v in d.items():
        if re.sub(r"[^a-z_]", "", k.lower()) in _CHAVES_NOME and isinstance(v, str):
            return v
    return ""


def _id(d: dict) -> str:
    for k in ("id", "_id", "candidateId", "candidate_id", "uuid", "profileId"):
        if d.get(k):
            return str(d[k])
    return ""


def montar_registros(pasta_dados: Path) -> list[dict]:
    """Junta JSON da rede + textos de tela, deduplicando por id/nome."""
    por_chave: dict[str, dict] = {}

    for arq in sorted((pasta_dados / "rede").glob("*.json")):
        try:
            corpo = json.loads(json.loads(arq.read_text(encoding="utf-8"))["corpo"])
        except Exception:
            continue
        achados: list[dict] = []
        _varrer(corpo, achados)
        for d in achados:
            nome = _nome(d)
            chave = _id(d) or re.sub(r"\s+", " ", nome.lower())
            if not chave:
                continue
            texto = json.dumps(d, ensure_ascii=False, indent=1)
            atual = por_chave.get(chave)
            # o perfil completo costuma ser maior que o item da listagem
            if not atual or len(texto) > len(atual["texto"]):
                por_chave[chave] = {"id": chave, "nome": nome, "link": "",
                                    "fonte": "rede", "texto": texto}

    nomes = {re.sub(r"\s+", " ", r["nome"].lower()): k for k, r in por_chave.items() if r["nome"]}
    for arq in sorted((pasta_dados / "paginas").glob("*.json")):
        reg = json.loads(arq.read_text(encoding="utf-8"))
        texto = reg["texto"]
        primeira = re.sub(r"\s+", " ", texto.strip().splitlines()[0].lower())[:80]
        alvo = next((k for n, k in nomes.items() if n and n in texto.lower()[:400]), None)
        if alvo:
            por_chave[alvo]["texto"] += "\n\n--- Texto da tela ---\n" + texto
            por_chave[alvo]["link"] = por_chave[alvo]["link"] or reg["url"]
            por_chave[alvo]["fonte"] = "rede+tela"
        else:
            chave = "tela_" + arq.stem
            por_chave[chave] = {"id": chave, "nome": primeira, "link": reg["url"],
                                "fonte": "tela", "texto": texto}
    return list(por_chave.values())


def registros_de_pdfs(pasta: Path) -> list[dict]:
    import pdfplumber
    regs = []
    for pdf in sorted(pasta.glob("**/*.pdf")):
        try:
            with pdfplumber.open(pdf) as doc:
                texto = "\n".join(p.extract_text() or "" for p in doc.pages)
        except Exception as e:
            print(f"   ! {pdf.name}: {e}")
            continue
        if texto.strip():
            regs.append({"id": pdf.stem, "nome": "", "link": str(pdf), "fonte": "pdf",
                         "texto": texto})
        else:
            print(f"   ! {pdf.name}: PDF sem texto (imagem escaneada) — ignorado")
    return regs
