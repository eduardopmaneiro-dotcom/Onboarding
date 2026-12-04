# Integrações — Sólides Gestão

> **Situação nesta entrega: a integração está implementada e testada contra um servidor que segue o
> contrato da API oficial, mas NÃO está ativa em produção.** Faltam o token da Sólides e a
> homologação descrita no fim deste documento. Até lá, use a **exportação estruturada (Excel)**,
> que já funciona.

## 1. O que a API oficial cobre (e o que não cobre)

A Sólides publica a API da **Sólides Gestão** (antigo Tangerino/DP):
`https://app.solides.com/pt-BR/api/v1`, com autenticação `Authorization: Token token=<token>`.
Os endpoints `/externos/*` recebem cadastros de sistemas externos e exigem o cabeçalho
`Target-System` (nome do sistema de origem; aqui `riale-rh`).

| Cadastro pedido na Fase 8 | Endpoint usado | Situação |
|---|---|---|
| Unidades | `POST /externos/unidades` | implementado |
| Departamentos (com gestor) | `POST /externos/departamentos` | implementado; nome enviado como `Departamento — Unidade` |
| Cargos | `POST /externos/cargos` | implementado (CBO, objetivo e atividades do descritivo vigente; piso salarial só se habilitado) |
| Gestores | via departamento (gestor = colaborador vinculado) | implementado |
| Colaboradores / admissões | `POST /externos/colaboradores` | implementado; disparado ao confirmar a admissão ou cadastrar diretamente |
| Desligamentos | `POST /externos/colaboradores/demitir` | implementado; tipo "Outro" bloqueia o envio até ser reclassificado |
| Vínculo de registros já existentes | `POST /externos/vinculo_externo` | implementado (conciliação) |
| Teste de conexão | `GET /cargos` | implementado |
| **Vagas e candidatos (ATS — hr.solides.com)** | **não existe na API pública** | **fora do alcance**: as vagas continuam sendo importadas por planilha (`Vagas_Solides.xlsx`) |

## 2. Como funciona na plataforma

- **Configurações › Integrações** (Admin gerencia; RH visualiza): estado (`não configurada`,
  `não testada`, `falha`, `conectada`), teste de conexão, conciliação, fila de envios e exportação.
- **Conciliação (somente leitura)**: busca na Sólides as unidades, departamentos, cargos e
  colaboradores que já existem e propõe o vínculo por nome (cargos/departamentos/unidades) e por
  CPF, matrícula ou e-mail (colaboradores). Nada é gravado na Sólides sem o Admin confirmar o
  vínculo — isso evita duplicar a base que o DP já mantém lá.
- **Fila de envios (`IntegrationJob`)**: cada alteração vira um item na fila, sem duplicar itens
  pendentes da mesma entidade. A fila respeita dependências (o colaborador só sai depois da
  unidade, do departamento e do cargo estarem vinculados), não reenvia o que não mudou (hash do
  conteúdo), tenta de novo com espera crescente em falhas temporárias, trata 400/422 como erro
  permanente (precisa de correção do cadastro) e para tudo em 401 (token inválido).
- **Envio automático**: desligado por padrão (`integracao.solides.envio_automatico`). Com ele
  desligado, nada é enfileirado sozinho — o Admin usa "Carga completa" ou envia manualmente.
- **Salário**: não é enviado por padrão (`integracao.solides.enviar_salario`). Decisão de LGPD
  e de governança: a folha já está na Sólides; duplicar salário em mais um sistema só aumenta a
  superfície de exposição.
- **CPF**: enviado só com dígitos, apenas pela API (TLS). Colaborador sem CPF ou sem e-mail fica
  bloqueado com o motivo na fila.
- Tudo é auditado (teste, conciliação, vínculo, envio, exportação).

### Correspondência de valores

| Plataforma | Sólides |
|---|---|
| Contrato CLT / Estágio / Aprendiz | `CLT` / `Estagiário` / `Jovem aprendiz` |
| PJ / Temporário | `Contrato` (**revisar na homologação**) |
| Turno Diurno / Noturno / Misto / Administrativo | mesmos nomes |
| Pedido de demissão | `pedido_demissao_funcionario` · `pediu_saida` |
| Dispensa sem / com justa causa | `sem_justa_causa` / `com_justa_causa` · `demitido` |
| Término da experiência | `termino_contrato_termo` · `demitido` |
| Rescisão antecipada (empresa / colaborador) | `antecipada_termo_empregador` · `demitido` / `antecipada_termo_empregado` · `pediu_saida` |
| Acordo | `acordo_entre_partes` · `demitido` |
| Falecimento | `falecimento_empregado` · `demitido` |
| Outro | **sem correspondência — bloqueia o envio** |

## 3. Exportação estruturada (contingência que já funciona)

**Configurações › Integrações › Exportar** gera um Excel com as abas Leia-me, Unidades,
Departamentos, Cargos, Gestores, Colaboradores, Admissões e Desligamentos do período, com o
`externo_id` (o mesmo identificador usado pela API, para reimportar sem duplicar) e as colunas no
vocabulário da Sólides. CPF sai mascarado, a menos que o Admin marque "CPF completo" — a opção é
auditada e o arquivo traz o aviso de LGPD. Só o Admin exporta.

## 4. Ativação — passo a passo

1. Na Sólides Gestão, gerar o **token de API** (perfil administrador da conta).
2. Na Vercel (Settings › Environment Variables, ambiente Production):
   - `SOLIDES_API_TOKEN` = o token (nunca no repositório)
   - `SOLIDES_TARGET_SYSTEM` = `riale-rh` (opcional; é o padrão)
   - `SOLIDES_API_URL` só se a Sólides indicar outra base
3. Redeploy. Em **Configurações › Integrações**: *Testar conexão*.
4. *Conciliar* e vincular o que já existe na Sólides (especialmente os colaboradores).
5. Homologação (abaixo) com 1 unidade, 1 cargo e 1 colaborador de teste.
6. Só então: *Carga completa* e, se aprovado, ligar o envio automático.

## 5. Pendências (não declaradas como concluídas)

| Pendência | Responsável | Impacto se ficar pendente |
|---|---|---|
| Token da API Sólides | Riale (Admin da conta Sólides) | integração inativa; usar a exportação Excel |
| Confirmar com o suporte Sólides os valores de `tipo` em `vinculo_externo` | Riale + Sólides | conciliação de registros existentes pode ser recusada |
| Confirmar o tipo de contrato para PJ/temporário (`Contrato`) | DP | classificação errada do vínculo na Sólides |
| Homologação em ambiente real (1 registro de cada) | RH + TI | risco de duplicar a base do DP |
| Vagas do ATS (hr.solides.com) | Riale | sem API: enviar `Vagas_Solides.xlsx` exportado do ATS para a importação |

Testes: `tests/unit/integrations.test.ts` (mapeamentos) e `tests/integration/consolidation.test.ts`
(servidor HTTP local que valida o contrato: cabeçalhos, CPF só com dígitos, ordem de dependências,
reenvio sem mudança, erro permanente, token inválido).
