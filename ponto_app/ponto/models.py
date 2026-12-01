"""Modelo de dados da auditoria de ponto.

Princípios:
- O arquivo original importado é guardado com hash SHA-256 (cadeia de custódia):
  toda inconsistência aponta para o(s) dia(s) de origem, que apontam para o
  arquivo, página/linha e posição exata no documento.
- Cálculos ficam no DiaPonto (recalculáveis a qualquer momento).
- Inconsistências têm uma "chave" estável: reprocessar não apaga a tratativa
  (confirmação/justificativa) que o gestor ou o RH já registrou.
"""
from django.conf import settings
from django.db import models


ESCALA_CHOICES = [
    ("A_DEFINIR", "A definir"),
    ("PADRAO", "Padrão (jornada fixa)"),
    ("6X1", "6x1"),
    ("5X2", "5x2"),
    ("12X36", "12x36"),
]

PAPEL_CHOICES = [
    ("ADMIN", "Administrador"),
    ("RH", "RH / Departamento Pessoal"),
    ("GESTOR", "Gestor"),
    ("DIRETORIA", "Diretoria (somente leitura)"),
]


class Unidade(models.Model):
    nome = models.CharField(max_length=120, unique=True)

    class Meta:
        ordering = ["nome"]

    def __str__(self):
        return self.nome


class Setor(models.Model):
    nome = models.CharField(max_length=120)
    unidade = models.ForeignKey(Unidade, on_delete=models.CASCADE, related_name="setores")

    class Meta:
        ordering = ["unidade__nome", "nome"]
        unique_together = [("nome", "unidade")]

    def __str__(self):
        return f"{self.nome} ({self.unidade})"


class Perfil(models.Model):
    """Papel e escopo de acesso do usuário (gestor vê apenas seus setores/unidades)."""

    usuario = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="perfil")
    papel = models.CharField(max_length=20, choices=PAPEL_CHOICES, default="GESTOR")
    unidades = models.ManyToManyField(Unidade, blank=True, help_text="Gestor: unidades inteiras sob sua gestão")
    setores = models.ManyToManyField(Setor, blank=True, help_text="Gestor: setores sob sua gestão")

    def __str__(self):
        return f"{self.usuario} — {self.get_papel_display()}"


class Colaborador(models.Model):
    matricula = models.CharField(max_length=40, unique=True)
    nome = models.CharField(max_length=200)
    cargo = models.CharField(max_length=120, blank=True)
    unidade = models.ForeignKey(Unidade, on_delete=models.PROTECT, null=True, blank=True, related_name="colaboradores")
    setor = models.ForeignKey(Setor, on_delete=models.SET_NULL, null=True, blank=True, related_name="colaboradores")
    escala = models.CharField(max_length=12, choices=ESCALA_CHOICES, default="A_DEFINIR")
    entrada = models.TimeField(null=True, blank=True, help_text="Horário contratual de entrada")
    saida = models.TimeField(null=True, blank=True, help_text="Horário contratual de saída")
    intervalo_min = models.PositiveIntegerField(default=60, help_text="Intervalo intrajornada contratual (min)")
    horas_mensais = models.PositiveIntegerField(default=220, help_text="Divisor para valor-hora (220, 180...)")
    salario_base = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    ativo = models.BooleanField(default=True)

    class Meta:
        ordering = ["nome"]

    def __str__(self):
        return f"{self.nome} ({self.matricula})"

    @property
    def carga_diaria_min(self):
        if not (self.entrada and self.saida):
            return None
        e = self.entrada.hour * 60 + self.entrada.minute
        s = self.saida.hour * 60 + self.saida.minute
        if s <= e:
            s += 24 * 60
        return max(0, s - e - self.intervalo_min)


class Feriado(models.Model):
    ABRANGENCIA = [("NACIONAL", "Nacional"), ("ESTADUAL", "Estadual (RJ)"), ("MUNICIPAL", "Municipal (Rio)"), ("OUTRO", "Outro / CCT")]
    data = models.DateField(unique=True)
    nome = models.CharField(max_length=120)
    abrangencia = models.CharField(max_length=12, choices=ABRANGENCIA, default="NACIONAL")

    class Meta:
        ordering = ["data"]

    def __str__(self):
        return f"{self.data:%d/%m/%Y} — {self.nome}"


class Configuracao(models.Model):
    """Parâmetros das regras. Os padrões seguem a CLT; ajuste conforme a CCT vigente."""

    tolerancia_marcacao_min = models.PositiveIntegerField(default=5, help_text="Art. 58 §1º CLT: por marcação")
    tolerancia_diaria_min = models.PositiveIntegerField(default=10, help_text="Art. 58 §1º CLT: máximo diário")
    limite_he_diario_min = models.PositiveIntegerField(default=120, help_text="Art. 59 CLT: máx. 2h extras/dia")
    interjornada_min = models.PositiveIntegerField(default=660, help_text="Art. 66 CLT: 11h entre jornadas")
    intrajornada_min = models.PositiveIntegerField(default=55, help_text="Intervalo mínimo aceito para jornada > 6h")
    intrajornada_curta_min = models.PositiveIntegerField(default=15, help_text="Intervalo mínimo para jornada entre 4h e 6h")
    max_dias_consecutivos = models.PositiveIntegerField(default=6, help_text="Art. 67 CLT / OJ 410 SDI-1")
    max_domingos_consecutivos = models.PositiveIntegerField(
        default=2, help_text="Alerta quando trabalhar MAIS que N domingos seguidos (verificar CCT/Portaria 671)"
    )
    prazo_compensacao_feriado_dias = models.PositiveIntegerField(default=60, help_text="Prazo para folga compensatória (CCT)")
    feriado_12x36_compensado = models.BooleanField(default=True, help_text="Art. 59-A, par. único CLT")
    adicional_noturno_pct = models.DecimalField(max_digits=5, decimal_places=2, default=20)
    he_dia_util_pct = models.DecimalField(max_digits=5, decimal_places=2, default=50)
    he_folga_pct = models.DecimalField(max_digits=5, decimal_places=2, default=100)
    prorrogacao_noturna = models.BooleanField(default=True, help_text="Súmula 60, II TST")
    he_vai_para_banco = models.BooleanField(default=False, help_text="Se marcado, HE 50% e atrasos vão para banco de horas")

    class Meta:
        verbose_name = "Configuração"
        verbose_name_plural = "Configuração"

    @classmethod
    def atual(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj


TIPO_IMPORTACAO = [
    ("PONTO", "Folha de ponto"),
    ("MOTIVOS", "Motivos de ajuste"),
    ("FOLHA", "Folha de pagamento"),
    ("CADASTRO", "Cadastro de colaboradores / escalas"),
]


class Importacao(models.Model):
    tipo = models.CharField(max_length=10, choices=TIPO_IMPORTACAO)
    competencia = models.DateField(null=True, blank=True, help_text="Primeiro dia do mês de referência")
    arquivo = models.FileField(upload_to="importacoes/%Y/%m/")
    nome_original = models.CharField(max_length=255)
    sha256 = models.CharField(max_length=64, db_index=True)
    usuario = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    criado_em = models.DateTimeField(auto_now_add=True)
    status = models.CharField(max_length=12, default="OK")
    registros = models.PositiveIntegerField(default=0)
    log = models.TextField(blank=True)

    class Meta:
        ordering = ["-criado_em"]

    def __str__(self):
        return f"{self.get_tipo_display()} — {self.nome_original}"

    @property
    def is_pdf(self):
        return self.nome_original.lower().endswith(".pdf")


TIPO_DIA = [
    ("TRABALHADO", "Trabalhado"),
    ("FOLGA", "Folga / DSR"),
    ("COMPENSACAO", "Folga compensatória"),
    ("FERIADO", "Feriado (folga)"),
    ("FERIAS", "Férias"),
    ("ATESTADO", "Atestado / afastamento"),
    ("FALTA", "Falta (a confirmar)"),
    ("FALTA_INJUSTIFICADA", "Falta injustificada"),
    ("SEM_REGISTRO", "Sem registro (a confirmar)"),
    ("INCOMPLETO", "Marcação incompleta (a confirmar)"),
]

CLASSIFICACAO_GESTOR = [
    ("FALTA_INJUSTIFICADA", "Falta injustificada (descontar)"),
    ("ATESTADO", "Atestado / falta justificada"),
    ("FOLGA", "Folga / DSR"),
    ("COMPENSACAO", "Folga compensatória (feriado/banco)"),
    ("FERIAS", "Férias"),
    ("TRABALHOU", "Trabalhou — informar horários"),
]


class DiaPonto(models.Model):
    colaborador = models.ForeignKey(Colaborador, on_delete=models.CASCADE, related_name="dias")
    data = models.DateField(db_index=True)
    importacao = models.ForeignKey(Importacao, on_delete=models.SET_NULL, null=True, related_name="dias")

    # Dados de origem
    marcacoes = models.JSONField(default=list, help_text='[{"h": "08:02", "ajustada": false}]')
    ocorrencia = models.CharField(max_length=200, blank=True)
    horario_previsto = models.JSONField(default=list, blank=True, help_text='["08:00","12:00","13:00","18:00"]')
    motivo_ajuste = models.CharField(max_length=255, blank=True)
    origem = models.JSONField(default=dict, blank=True, help_text="arquivo, página, bbox, planilha, linha, texto")

    # Tratativa do gestor (sobrepõe a classificação automática)
    classificacao_gestor = models.CharField(max_length=20, choices=CLASSIFICACAO_GESTOR, blank=True)
    observacao_gestor = models.CharField(max_length=255, blank=True)

    # Calculados
    tipo_dia = models.CharField(max_length=20, choices=TIPO_DIA, default="TRABALHADO")
    sugestao = models.CharField(max_length=120, blank=True)
    previsto_min = models.IntegerField(default=0)
    trabalhado_min = models.IntegerField(default=0)
    atraso_min = models.IntegerField(default=0)
    saida_antecipada_min = models.IntegerField(default=0)
    debito_min = models.IntegerField(default=0, help_text="Horas devidas no dia (previsto − trabalhado), após tolerância")
    he_min = models.IntegerField(default=0)
    he_folga_min = models.IntegerField(default=0)
    feriado_min = models.IntegerField(default=0)
    noturno_min = models.IntegerField(default=0, help_text="Minutos de relógio entre 22h e 5h")
    intervalo_min = models.IntegerField(null=True, blank=True)
    interjornada_min = models.IntegerField(null=True, blank=True)
    eh_feriado = models.BooleanField(default=False)
    eh_domingo = models.BooleanField(default=False)

    class Meta:
        ordering = ["colaborador", "data"]
        unique_together = [("colaborador", "data")]

    def __str__(self):
        return f"{self.colaborador.nome} {self.data:%d/%m/%Y}"

    @property
    def marcacoes_texto(self):
        return " ".join(m["h"] + ("*" if m.get("ajustada") else "") for m in self.marcacoes) or "—"

    @property
    def tipo_efetivo(self):
        return self.classificacao_gestor or self.tipo_dia


TIPO_INCONSISTENCIA = [
    ("HE_ACIMA_LIMITE", "Hora extra acima de 2h no dia"),
    ("HE_12X36", "Hora extra em escala 12x36"),
    ("INTERJORNADA", "Interjornada inferior a 11h"),
    ("INTRAJORNADA", "Intrajornada inferior ao mínimo"),
    ("ATRASOS_MES", "Atrasos no mês (desconto)"),
    ("DOMINGOS_CONSECUTIVOS", "Domingos consecutivos trabalhados"),
    ("DIAS_CONSECUTIVOS", "Mais de 6 dias consecutivos trabalhados"),
    ("FERIADO_PENDENTE", "Feriado trabalhado sem compensação"),
    ("FALTA_CONFIRMAR", "Falta — confirmar com gestor"),
    ("SEM_REGISTRO", "Dia sem registro — confirmar com gestor"),
    ("MARCACAO_INCOMPLETA", "Marcação incompleta — preencher ponto"),
    ("AJUSTE_SEM_MOTIVO", "Ajuste manual sem motivo registrado"),
    ("ESCALA_NAO_CADASTRADA", "Escala/horário contratual não cadastrado"),
]

TIPOS_CONFIRMACAO_GESTOR = {"FALTA_CONFIRMAR", "SEM_REGISTRO", "MARCACAO_INCOMPLETA"}

STATUS_INCONSISTENCIA = [
    ("ABERTA", "Aberta"),
    ("CONFIRMADA", "Confirmada"),
    ("JUSTIFICADA", "Justificada"),
    ("CORRIGIDA", "Corrigida"),
]

BASE_LEGAL = {
    "HE_ACIMA_LIMITE": "Art. 59, caput, CLT — limite de 2 horas extras diárias.",
    "HE_12X36": "Art. 59-A CLT — a prestação habitual de HE descaracteriza a escala 12x36 (Tema 1.046/TST e CCT).",
    "INTERJORNADA": "Art. 66 CLT — mínimo de 11h consecutivas entre jornadas; OJ 355 SDI-1 TST (horas subtraídas pagas como extras).",
    "INTRAJORNADA": "Art. 71 CLT — intervalo mínimo de 1h para jornada > 6h (15 min entre 4h e 6h); §4º: pagamento do período suprimido com 50%.",
    "ATRASOS_MES": "Art. 58 §1º CLT — variações acima de 5 min por marcação / 10 min diários são computadas.",
    "DOMINGOS_CONSECUTIVOS": "Art. 67 CLT, Lei 10.101/2000 art. 6º e Portaria MTP 671/2021 — DSR deve coincidir periodicamente com o domingo.",
    "DIAS_CONSECUTIVOS": "Art. 67 CLT e OJ 410 SDI-1 TST — DSR concedido após o 7º dia consecutivo é pago em dobro.",
    "FERIADO_PENDENTE": "Lei 605/1949 art. 9º e Súmula 146 TST — feriado trabalhado e não compensado é pago em dobro.",
    "FALTA_CONFIRMAR": "Lei 605/1949 — falta injustificada implica perda do DSR da semana; confirmar se houve atestado/folga.",
    "SEM_REGISTRO": "Art. 74 §2º CLT — obrigatoriedade do registro de ponto.",
    "MARCACAO_INCOMPLETA": "Art. 74 §2º CLT e Portaria MTP 671/2021 — registro deve conter todas as marcações.",
    "AJUSTE_SEM_MOTIVO": "Portaria MTP 671/2021 — ajustes manuais devem ser identificados e motivados.",
    "ESCALA_NAO_CADASTRADA": "Sem a jornada contratual não é possível apurar atrasos, HE e banco de horas.",
}


class Inconsistencia(models.Model):
    chave = models.CharField(max_length=200, unique=True)
    colaborador = models.ForeignKey(Colaborador, on_delete=models.CASCADE, related_name="inconsistencias")
    competencia = models.DateField(db_index=True)
    tipo = models.CharField(max_length=30, choices=TIPO_INCONSISTENCIA, db_index=True)
    data_inicio = models.DateField()
    data_fim = models.DateField()
    quantidade = models.IntegerField(default=0, help_text="Minutos, dias ou domingos conforme o tipo")
    descricao = models.TextField()
    dias = models.ManyToManyField(DiaPonto, related_name="inconsistencias", blank=True)
    dias_destaque = models.JSONField(default=list, help_text="Datas (ISO) que violam a regra")
    status = models.CharField(max_length=12, choices=STATUS_INCONSISTENCIA, default="ABERTA")
    tratativa = models.TextField(blank=True)
    tratado_por = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)
    tratado_em = models.DateTimeField(null=True, blank=True)
    ativa = models.BooleanField(default=True, help_text="False se o reprocessamento não encontrou mais a ocorrência")
    criado_em = models.DateTimeField(auto_now_add=True)
    atualizado_em = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["colaborador__nome", "data_inicio", "tipo"]

    def __str__(self):
        return f"{self.get_tipo_display()} — {self.colaborador.nome} — {self.data_inicio:%d/%m/%Y}"

    @property
    def base_legal(self):
        return BASE_LEGAL.get(self.tipo, "")

    @property
    def requer_gestor(self):
        return self.tipo in TIPOS_CONFIRMACAO_GESTOR


class CompensacaoFeriado(models.Model):
    STATUS = [
        ("COMPENSADO", "Compensado"),
        ("PENDENTE", "Pendente (no prazo)"),
        ("VENCIDO", "Vencido — pagar em dobro"),
        ("ISENTO_12X36", "Compensado pela escala 12x36 (art. 59-A)"),
        ("PAGO", "Pago em dobro na folha"),
    ]
    colaborador = models.ForeignKey(Colaborador, on_delete=models.CASCADE, related_name="feriados")
    feriado = models.ForeignKey(Feriado, on_delete=models.CASCADE)
    dia_trabalhado = models.ForeignKey(DiaPonto, on_delete=models.CASCADE, related_name="+")
    minutos_trabalhados = models.IntegerField(default=0)
    prazo = models.DateField()
    data_compensacao = models.DateField(null=True, blank=True)
    dia_compensacao = models.ForeignKey(DiaPonto, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    origem = models.CharField(max_length=12, default="AUTOMATICO")
    status = models.CharField(max_length=14, choices=STATUS, default="PENDENTE")

    class Meta:
        ordering = ["feriado__data", "colaborador__nome"]
        unique_together = [("colaborador", "feriado")]


class AjustePonto(models.Model):
    """Motivo de ajuste importado (por colaborador/dia) ou catálogo (sem colaborador)."""

    colaborador = models.ForeignKey(Colaborador, on_delete=models.CASCADE, null=True, blank=True, related_name="ajustes")
    data = models.DateField(null=True, blank=True)
    codigo = models.CharField(max_length=30, blank=True)
    motivo = models.CharField(max_length=255)
    detalhe = models.CharField(max_length=255, blank=True)
    importacao = models.ForeignKey(Importacao, on_delete=models.CASCADE, related_name="ajustes")

    class Meta:
        ordering = ["data", "codigo"]


class FolhaItem(models.Model):
    """Rubrica da folha de pagamento importada (para salário base e conferência ponto x folha)."""

    colaborador = models.ForeignKey(Colaborador, on_delete=models.CASCADE, related_name="folha")
    competencia = models.DateField(db_index=True)
    codigo = models.CharField(max_length=30, blank=True)
    descricao = models.CharField(max_length=200)
    referencia = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    valor = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    tipo = models.CharField(max_length=10, default="PROVENTO")
    importacao = models.ForeignKey(Importacao, on_delete=models.CASCADE, related_name="itens_folha")

    class Meta:
        ordering = ["colaborador__nome", "codigo"]


class Auditoria(models.Model):
    usuario = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    acao = models.CharField(max_length=60)
    objeto = models.CharField(max_length=200)
    detalhe = models.TextField(blank=True)
    criado_em = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-criado_em"]


def registrar(usuario, acao, objeto, detalhe=""):
    Auditoria.objects.create(usuario=usuario, acao=acao, objeto=str(objeto)[:200], detalhe=detalhe)
