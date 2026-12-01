from django import template

from ..engine import min_para_hhmm

register = template.Library()


@register.filter
def hhmm(m):
    if m in (None, ""):
        return "—"
    return min_para_hhmm(m)


@register.filter
def hhmm0(m):
    return "" if not m else min_para_hhmm(m)


@register.filter
def reais(v):
    if v in (None, ""):
        return "—"
    s = f"{float(v):,.2f}"
    return "R$ " + s.replace(",", "X").replace(".", ",").replace("X", ".")


@register.filter
def get(d, k):
    return d.get(k) if hasattr(d, "get") else None


@register.simple_tag(takes_context=True)
def qs(context, **kwargs):
    q = context["request"].GET.copy()
    for k, v in kwargs.items():
        q[k] = v
    return q.urlencode()
