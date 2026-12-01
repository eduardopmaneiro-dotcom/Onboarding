from pathlib import Path

from django.conf import settings
from django.contrib.auth.models import User
from django.core.files import File
from django.core.management.base import BaseCommand

from ponto import demo, importadores
from ponto.feriados import carregar
from ponto.models import Importacao, Perfil, Setor
from ponto.processamento import processar_todos


def importar(caminho: Path, tipo: str, competencia=None, usuario=None):
    with open(caminho, "rb") as fh:
        f = File(fh, name=caminho.name)
        h = importadores.sha256(f)
        imp = Importacao.objects.create(tipo=tipo, competencia=competencia, arquivo=f, nome_original=caminho.name,
                                        sha256=h, usuario=usuario)
    _, log = importadores.IMPORTADORES[tipo](imp, competencia)
    imp.log = "\n".join(log)
    imp.save()
    return imp, log


class Command(BaseCommand):
    help = "Cria usuários de demonstração e importa arquivos FICTÍCIOS de dez/2025 com inconsistências conhecidas."

    def add_arguments(self, parser):
        parser.add_argument("--senha", default="Ponto@2025", help="Senha dos usuários de demonstração")

    def handle(self, *args, **opts):
        from datetime import date

        carregar()
        pasta = Path(settings.BASE_DIR) / "exemplos"
        pasta.mkdir(exist_ok=True)
        demo.gerar_pdf(str(pasta / "espelho_ponto_copacabana_2025-12.pdf"))
        demo.gerar_xlsx(str(pasta / "ponto_ipanema_2025-12.xlsx"))
        demo.gerar_motivos(str(pasta / "motivos_ajuste_2025-12.csv"))
        demo.gerar_folha(str(pasta / "folha_pagamento_2025-12.csv"))
        demo.gerar_cadastro(str(pasta / "cadastro_colaboradores.csv"))

        admin, criado = User.objects.get_or_create(username="admin", defaults={"is_staff": True, "is_superuser": True})
        if criado:
            admin.set_password(opts["senha"])
            admin.save()
        rh, criado = User.objects.get_or_create(username="rh", defaults={"first_name": "Departamento Pessoal"})
        if criado:
            rh.set_password(opts["senha"])
            rh.save()
        Perfil.objects.update_or_create(usuario=rh, defaults={"papel": "RH"})

        comp = date(2025, 12, 1)
        for nome, tipo, c in [("espelho_ponto_copacabana_2025-12.pdf", "PONTO", None),
                              ("ponto_ipanema_2025-12.xlsx", "PONTO", None),
                              ("motivos_ajuste_2025-12.csv", "MOTIVOS", comp),
                              ("folha_pagamento_2025-12.csv", "FOLHA", comp),
                              ("cadastro_colaboradores.csv", "CADASTRO", None)]:
            _, log = importar(pasta / nome, tipo, c, admin)
            self.stdout.write(f"{nome}: " + " | ".join(log))

        gestor, criado = User.objects.get_or_create(username="gestor.recepcao", defaults={"first_name": "Gestor Recepção"})
        if criado:
            gestor.set_password(opts["senha"])
            gestor.save()
        p, _ = Perfil.objects.update_or_create(usuario=gestor, defaults={"papel": "GESTOR"})
        p.setores.set(Setor.objects.filter(nome="Recepção"))

        n = processar_todos()
        self.stdout.write(self.style.SUCCESS(
            f"{n} apontamento(s). Usuários: admin / rh / gestor.recepcao — senha {opts['senha']}. Arquivos em {pasta}"))
