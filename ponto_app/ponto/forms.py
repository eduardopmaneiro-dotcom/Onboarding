from django import forms

from .models import CLASSIFICACAO_GESTOR, STATUS_INCONSISTENCIA, TIPO_IMPORTACAO, Colaborador, Configuracao, Feriado


class MultiFileInput(forms.ClearableFileInput):
    allow_multiple_selected = True


class MultiFileField(forms.FileField):
    def __init__(self, *args, **kwargs):
        kwargs.setdefault("widget", MultiFileInput(attrs={"accept": ".pdf,.xlsx,.xlsm,.xls,.csv,.txt"}))
        super().__init__(*args, **kwargs)

    def clean(self, data, initial=None):
        if isinstance(data, (list, tuple)):
            return [super(MultiFileField, self).clean(d, initial) for d in data]
        return [super().clean(data, initial)]


class ImportacaoForm(forms.Form):
    tipo = forms.ChoiceField(choices=TIPO_IMPORTACAO, label="Tipo de arquivo")
    competencia = forms.CharField(
        required=False, label="Competência (mês de referência)",
        widget=forms.DateInput(attrs={"type": "month"}),
        help_text="Opcional para ponto (detectada pelas datas). Obrigatória para folha de pagamento.",
    )
    arquivos = MultiFileField(label="Arquivos (PDF, XLSX, XLS, CSV — pode selecionar vários)")


class ColaboradorForm(forms.ModelForm):
    class Meta:
        model = Colaborador
        fields = ["nome", "cargo", "unidade", "setor", "escala", "entrada", "saida", "intervalo_min", "horas_mensais",
                  "salario_base", "ativo"]
        widgets = {"entrada": forms.TimeInput(attrs={"type": "time"}), "saida": forms.TimeInput(attrs={"type": "time"})}


class TratativaForm(forms.Form):
    status = forms.ChoiceField(choices=STATUS_INCONSISTENCIA)
    tratativa = forms.CharField(widget=forms.Textarea(attrs={"rows": 3}), required=False, label="Tratativa / justificativa")


class ConfirmacaoGestorForm(forms.Form):
    classificacao = forms.ChoiceField(choices=[("", "— escolha —")] + CLASSIFICACAO_GESTOR)
    horarios = forms.CharField(required=False, help_text="Ex.: 08:00 12:00 13:00 17:00")
    observacao = forms.CharField(required=False, max_length=255)


class ConfiguracaoForm(forms.ModelForm):
    class Meta:
        model = Configuracao
        fields = "__all__"


class FeriadoForm(forms.ModelForm):
    class Meta:
        model = Feriado
        fields = ["data", "nome", "abrangencia"]
        widgets = {"data": forms.DateInput(attrs={"type": "date"})}
