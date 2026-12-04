# Importação do Plano de Carreira e aderência salarial

**Carreira › Trilhas de carreira › Plano de Carreira (importar)** (`/carreira/planos`).

## O que faz

1. **Lê os exemplares** do plano (o `.zip` com as pastas por unidade, ou os `.html` avulsos; os `.docx`
   são ignorados porque o texto é o mesmo). Para cada unidade, lê a categoria e as faixas N0–N7 (seção 4).
   Para cada área, lê a trilha (seção 7) e a situação de cada degrau em cada unidade (seções 7 e 8).
2. **Confere o documento**:
   - Aponta divergências entre exemplares, como a mesma unidade com faixas diferentes ou a mesma
     posição de rede com faixas diferentes. Se houver divergência, a aplicação fica bloqueada.
   - Aponta requisitos que ninguém consegue cumprir, como "18 meses em N4" numa trilha cuja N4
     ainda não existe.
   - O degrau de outra unidade mostra a faixa da unidade onde o cargo existe, e a posição de rede
     mostra uma faixa única. Isso é regra do documento, não divergência.
3. **Correspondências** (RH):
   - Cada cargo do plano é ligado a um cargo do catálogo, e cada unidade do plano a uma unidade da
     plataforma. Tudo é sugerido pelo nome e pelas grafias aprendidas.
   - Quando há ambiguidade, nada é escolhido. O degrau "ainda não existe" não pede correspondência.
   - Se dois cargos do plano de **bandas diferentes** apontam para o mesmo cargo do catálogo (ex.:
     Auxiliar N1 e Ajudante de Cozinha N2), o cargo fica **bloqueado** até o RH decidir.
4. **Aderência** (RH com acesso a remuneração; o RH de unidade vê só a própria unidade):
   - Compara o salário-base vigente com a faixa da banda na categoria da unidade e classifica cada
     pessoa: abaixo do piso, dentro, acima do teto, sem faixa, sem salário, ou PJ (fora da comparação).
   - Mostra os agregados por unidade, área e banda, o custo para levar ao piso e os cargos ocupados
     que não têm faixa no plano.
   - Exporta Excel. A exportação é auditada.
5. **Aplicar** (somente Admin, com data de vigência). Cada parte é opcional:
   - **Nível e família** dos cargos. A banda N0 (formação) não é nível de carreira, então o nível
     desses cargos é mantido.
   - **Faixas na tabela salarial**: uma linha por cargo e unidade, com referência igual ao piso,
     mínimo e máximo. O histórico anterior é preservado.
   - **Trilhas em RASCUNHO**, uma por área. Degraus que não existem ficam de fora e são listados.
     Trilhas vigentes não são alteradas; o RH revisa e publica.

**Nenhum salário de colaborador é alterado.** Reajuste para o piso é decisão da empresa e segue o
registro normal de alteração salarial.

## Regras de cálculo (explícitas)

| Tema | Regra |
|---|---|
| Salário comparado | último registro de alteração salarial vigente; sem ele, o salário de admissão |
| Faixa | banda do cargo × categoria da unidade; posição de rede usa a faixa única impressa no plano |
| PJ | fora da comparação: honorário não é salário CLT |
| Jornada parcial | **não ajustada**: o plano não informa a jornada de referência das faixas; a linha é sinalizada |
| Custo anual | diferença mensal × 13⅓ (12 salários + 13º + ⅓ de férias); estágio × 12 |
| Encargos | alíquotas cadastradas da unidade (Remuneração › Parâmetros); sem alíquota, o campo fica em branco |

## Permissões

- `carreira.planos` (Admin e RH): importar, corresponder e ver a aderência. Ver a aderência exige
  também `remuneracao.view`.
- `carreira.planos.aplicar` (Admin): aplicar.

## Situação

Testado com os 24 exemplares reais, localmente e contra o catálogo de demonstração:
- 3 unidades (Brisa Barra A; Imperial e Vilamar B), 9 áreas e 73 cargos;
- nenhuma divergência entre exemplares;
- 2 requisitos impossíveis apontados.

**Não foi executado em produção.** A aderência real depende de o RH enviar o `.zip` em produção e
confirmar as correspondências com o catálogo real.
