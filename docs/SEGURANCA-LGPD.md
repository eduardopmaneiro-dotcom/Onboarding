# Segurança, LGPD e consistência de dados (Fase 8)

## 1. Revisão por módulo — dados sensíveis

| Dado | Onde | Proteção |
|---|---|---|
| CPF (usuários, candidatos, colaboradores) | banco | HMAC para busca/unicidade + AES-GCM para exibição; telas mostram mascarado; revelação é auditada (`PII_ACCESS`) |
| Documentos pessoais (admissão, candidatos) | `DocumentBlob` | conteúdo cifrado; download só com permissão do módulo e auditado; gestor não acessa |
| Salários, lançamentos, PPR | Remuneração | permissões `remuneracao.*` (Admin/RH); histórico salarial imutável (trigger); gestor sem acesso |
| Pesquisa salarial | Pesquisa salarial | Admin/RH; fontes registradas; sem valores inventados |
| **Pesquisa social (AGINCO/sindicância)** | candidatura | **corrigido nesta fase:** a observação deixou de ir para a linha do tempo do candidato (que a gestora vê); a migração `20261204130000_lgpd_redacao` apagou a observação dos eventos antigos. O parecer fica só no campo restrito ao RH |
| Planilha original da carga de dados (folha, CPFs) | documento `DataImport` | só Admin; descarte manual ou automático após `lgpd.carga_retencao_dias` |
| Portal do colaborador | `/portal` | perfil `COLABORADOR` só tem `portal.view`; o sistema recusa qualquer outra permissão para esse perfil; vê apenas o próprio cadastro (consulta auditada) |

## 2. Retenção e descarte (Configurações › LGPD — Admin)

- **Candidatos não contratados**: anonimizados após `lgpd.candidate_retention_months` sem atividade
  (ou no `retainUntil` individual). Apaga nome, contatos, CPF, observações, experiências,
  pareceres e anexos; o histórico (somente-inserção) recebe **redação controlada** do texto livre —
  a única alteração permitida pelo banco, liberada só dentro da transação de anonimização. Os
  números do processo (datas, status, valores) ficam para os indicadores.
- **Descarte automático**: desligado por padrão (`lgpd.descarte_automatico`). Liga quando o
  jurídico aprovar o prazo. A rotina roda uma vez por dia junto do `cron/tick`.
- **Documentos de desligados**: **não há descarte automático**. Os prazos legais variam por
  documento (trabalhista, previdenciário, saúde ocupacional) e precisam ser definidos pelo
  jurídico/DP; a tela mostra o inventário (quantidade e o desligamento mais antigo) para a decisão.
- Todo descarte é auditado com justificativa.

## 3. Revisão de acessos

A tela de LGPD lista os usuários ativos com perfil, unidade, último login e quantas permissões
sensíveis o perfil tem, e sinaliza: nunca acessou (conta com mais de 30 dias), sem acesso há mais
de 90 dias, gestor com cadastro inativo, colaborador desligado com login ativo e login de portal sem
cadastro ligado. Mostra também a matriz de permissões sensíveis por perfil — base para a revisão
trimestral de acessos.

## 4. Consistência de dados (Configurações › Qualidade de dados)

- **Duplicidades**: cargos com grafias diferentes (abreviações e gênero — "Garçom"/"Garçonete",
  "Aux."/"Auxiliar"), colaboradores com o mesmo CPF/nome, gestores com e-mails diferentes,
  candidatos repetidos.
- **Validação**: lista de pendências por colaborador, cargo, departamento e gestor (CPF, e-mail,
  CBO, gestor do departamento etc.).
- **Unificação de cargos** (Admin, com justificativa): move colaboradores, gestores, candidatos e
  vagas abertas para o cargo mantido, guarda o nome antigo como sinônimo e desativa o duplicado.
- **Histórico de alterações** nas telas de colaborador e cargo (quem, quando, antes/depois).
- **Auditoria** somente-inserção (trigger no banco), com acessos negados registrados.

## 5. Teste de segurança (executado nesta entrega)

`npm run test:e2e:seguranca`, no navegador real contra o servidor:

- Sem login: todas as páginas protegidas levam ao `/login`; todas as APIs protegidas respondem 401;
  upload de documento recusado; cron exige segredo.
- Cabeçalhos de segurança presentes; `x-powered-by` oculto.
- Gestor: 18 páginas sensíveis (configurações, remuneração, pesquisa salarial, relatório executivo,
  integrações, LGPD, importações) negadas e 3 APIs (usuários, relatório executivo, exportação
  Sólides) com 403; aprovações e entrevistas continuam acessíveis.
- Colaborador: qualquer página interna leva ao `/portal`; nenhuma API interna responde.
- RH: abre relatório executivo e telas de consolidação; LGPD e exportação Sólides restritas ao Admin.

## 6. Backup

| Camada | Situação |
|---|---|
| Backup local (`npm run db:backup`) | pronto e testado (restauração conferida) |
| Backup diário cifrado fora do Neon (`.github/workflows/backup.yml`) | **pronto, mas inativo**: faltam os segredos `DATABASE_URL_UNPOOLED` e `BACKUP_GPG_PUBLIC_KEY` no GitHub. Sem eles o job falha de propósito (nunca guarda dump sem cifra) |
| PITR (restauração a um ponto no tempo) do Neon | **a confirmar** no plano contratado do Neon (o plano gratuito tem janela curta) |
| Teste de restauração trimestral | procedimento descrito no README; primeiro teste em produção pendente |

## 7. Pendências (não declaradas como concluídas)

1. Segredos do backup no GitHub e chave GPG guardada fora do GitHub (com quem pode restaurar).
2. Confirmar a janela de PITR do Neon.
3. Tabela de retenção de documentos de desligados — jurídico/DP.
4. Aprovar o prazo de retenção de candidatos e ligar o descarte automático.
5. E-mail corporativo (SMTP) em produção — sem ele, convites do portal e avisos aos gestores ficam
   na fila (o link do convite aparece na tela para o RH entregar em mãos).
