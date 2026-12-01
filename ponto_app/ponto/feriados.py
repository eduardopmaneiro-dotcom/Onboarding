"""Calendário de feriados aplicáveis a hotéis na cidade do Rio de Janeiro.

Revise anualmente: leis estaduais/municipais e a CCT podem alterar a lista.
"""
from datetime import date, timedelta


def pascoa(ano: int) -> date:
    a = ano % 19
    b, c = divmod(ano, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    mes = (h + l - 7 * m + 114) // 31
    dia = ((h + l - 7 * m + 114) % 31) + 1
    return date(ano, mes, dia)


def feriados_rio(ano: int) -> list[tuple[date, str, str]]:
    p = pascoa(ano)
    return [
        (date(ano, 1, 1), "Confraternização Universal", "NACIONAL"),
        (date(ano, 1, 20), "São Sebastião (padroeiro do Rio)", "MUNICIPAL"),
        (p - timedelta(days=47), "Carnaval (terça-feira) — Lei estadual RJ 5.243/2008", "ESTADUAL"),
        (p - timedelta(days=2), "Sexta-feira da Paixão", "NACIONAL"),
        (date(ano, 4, 21), "Tiradentes", "NACIONAL"),
        (date(ano, 4, 23), "São Jorge", "ESTADUAL"),
        (date(ano, 5, 1), "Dia do Trabalho", "NACIONAL"),
        (p + timedelta(days=60), "Corpus Christi", "MUNICIPAL"),
        (date(ano, 9, 7), "Independência do Brasil", "NACIONAL"),
        (date(ano, 10, 12), "Nossa Senhora Aparecida", "NACIONAL"),
        (date(ano, 11, 2), "Finados", "NACIONAL"),
        (date(ano, 11, 15), "Proclamação da República", "NACIONAL"),
        (date(ano, 11, 20), "Dia Nacional de Zumbi e da Consciência Negra", "NACIONAL"),
        (date(ano, 12, 25), "Natal", "NACIONAL"),
    ]


def carregar(anos=range(2024, 2031)) -> int:
    from .models import Feriado

    n = 0
    for ano in anos:
        for d, nome, abr in feriados_rio(ano):
            _, criado = Feriado.objects.get_or_create(data=d, defaults={"nome": nome, "abrangencia": abr})
            n += criado
    return n
