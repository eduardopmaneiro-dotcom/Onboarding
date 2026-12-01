from django.core.management.base import BaseCommand

from ponto.feriados import carregar


class Command(BaseCommand):
    help = "Carrega os feriados nacionais, do estado e do município do Rio de Janeiro (2024–2030)."

    def handle(self, *args, **opts):
        self.stdout.write(self.style.SUCCESS(f"{carregar()} feriado(s) incluído(s)."))
