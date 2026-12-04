import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { can, requirePermission } from "@/lib/session";
import { fmtDateTime } from "@/lib/datetime";
import { RECON_KEY, integrationStatus, type ReconcileItem } from "@/modules/integrations/solides/service";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, Empty, PageHeader, Stat, TableWrap } from "@/components/ui";
import { fullLoadAction, jobAction, linkAction, processAction, reconcileAction, testConnectionAction } from "./actions";

export const metadata = { title: "Integrações" };
export const dynamic = "force-dynamic";

const STATE: Record<string, { label: string; tone: "green" | "gold" | "red" | "gray"; text: string }> = {
  NAO_CONFIGURADA: { label: "Não configurada", tone: "gray", text: "Falta a credencial: o token da API (SOLIDES_API_TOKEN) ainda não foi definido no ambiente de produção. Nada é enviado nem lido da Sólides." },
  NAO_TESTADA: { label: "Configurada — não testada", tone: "gold", text: "Há um token configurado, mas a conexão ainda não foi testada." },
  FALHA: { label: "Falha na conexão", tone: "red", text: "O último teste de conexão falhou. Verifique o token e se a API está ativada na Sólides." },
  CONECTADA: { label: "Conectada", tone: "green", text: "O último teste de conexão foi bem-sucedido." },
};
const OP: Record<string, string> = { UNIDADE: "Unidade", DEPARTAMENTO: "Departamento", CARGO: "Cargo", COLABORADOR: "Colaborador", DESLIGAMENTO: "Desligamento" };
const ENT: Record<string, string> = { Position: "Cargo", Department: "Departamento", Employee: "Colaborador", Unit: "Unidade" };
const SAFE = new Set(["CPF", "nome do cargo", "nome + unidade", "nome (único no grupo)"]);

export default async function IntegrationsPage() {
  const user = await requirePermission("integracoes.view");
  const s = await integrationStatus(user);
  const manage = can(user, "integracoes.manage");
  const recon = manage ? ((await prisma.setting.findUnique({ where: { key: RECON_KEY } }))?.value as { at: string; by: string; remote: { positions: number; departments: number; employees: number }; items: ReconcileItem[] } | null) : null;
  const st = STATE[s.state];
  const year = new Date().getFullYear();
  const toLink = recon?.items.filter((i) => i.remoteId && !i.alreadyLinked) ?? [];
  return (
    <>
      <PageHeader title="Integrações" subtitle="Sólides Gestão (API oficial): colaboradores, cargos, departamentos, gestores, admissões e desligamentos." breadcrumb={{ href: "/configuracoes", label: "Configurações" }} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-6">
          <Card title="Sólides Gestão" actions={<Badge tone={st.tone}>{st.label}</Badge>}>
            <p className="text-sm text-stone-600">{st.text}</p>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-xs text-stone-500">Endereço da API</dt><dd className="break-all font-mono text-xs">{s.config.baseUrl}</dd></div>
              <div><dt className="text-xs text-stone-500">Token</dt><dd className="font-mono text-xs">{s.config.tokenHint ?? "não definido"}</dd></div>
              <div><dt className="text-xs text-stone-500">Sistema (Target-System)</dt><dd className="font-mono text-xs">{s.config.targetSystem}</dd></div>
              <div><dt className="text-xs text-stone-500">Último teste</dt><dd>{s.lastTest ? `${fmtDateTime(s.lastTest.at)} — ${s.lastTest.message}` : "nunca"}</dd></div>
              <div><dt className="text-xs text-stone-500">Envio automático</dt><dd>{s.autoSend ? <Badge tone="green">ligado</Badge> : <Badge>desligado</Badge>}</dd></div>
              <div><dt className="text-xs text-stone-500">Salário nos envios</dt><dd>{s.sendSalary ? "sim" : "não"}</dd></div>
            </dl>
            {manage && s.config.configured && (
              <div className="mt-4 flex flex-wrap gap-2">
                <ActionForm action={testConnectionAction}><Submit className="btn-ghost" pendingText="Testando…">Testar conexão</Submit></ActionForm>
                <ActionForm action={reconcileAction}><Submit className="btn-ghost" pendingText="Lendo a Sólides…">Conciliar (somente leitura)</Submit></ActionForm>
                <ActionForm action={fullLoadAction}><Submit className="btn-ghost" pendingText="…">Enfileirar carga completa</Submit></ActionForm>
                <ActionForm action={processAction}><Submit className="btn-primary" pendingText="Enviando…">Processar fila agora</Submit></ActionForm>
              </div>
            )}
            <details className="mt-4 text-sm text-stone-600">
              <summary className="cursor-pointer font-medium text-riale-900">Como ativar</summary>
              <ol className="mt-2 list-decimal space-y-1 pl-5">
                <li>Na Sólides (app.solides.com), um administrador acessa <b>Configurações › Ativar API de Integração › Ativar API</b> e copia o token.</li>
                <li>Na Vercel (projeto riale-rh › Settings › Environment Variables, ambiente Production): <code>SOLIDES_API_TOKEN</code> = token; opcional <code>SOLIDES_TARGET_SYSTEM</code> (padrão riale-rh). Faça um novo deploy.</li>
                <li>Aqui: <b>Testar conexão</b> → <b>Conciliar</b> → revisar e <b>vincular</b> o que já existe na Sólides (evita duplicar) → <b>Enfileirar carga completa</b> → <b>Processar fila</b>.</li>
                <li>Conferido o resultado na Sólides, ligue <code>integracao.solides.envio_automatico</code> em Sistema e LGPD: admissões, desligamentos, movimentações e cadastros passam a ser enviados sozinhos.</li>
              </ol>
              <p className="mt-2 text-xs text-stone-500">Vagas do recrutamento (hr.solides.com) não fazem parte da API de Gestão — não há integração oficial documentada para elas. Elas entram pela <Link href="/recrutamento/importar-vagas" className="text-gold-600 underline">importação da planilha exportada do ATS</Link>.</p>
            </details>
          </Card>

          {recon && (
            <Card title="Última conciliação" actions={<span className="text-xs text-stone-500">{fmtDateTime(new Date(recon.at))} · {recon.by}</span>}>
              <p className="mb-3 text-sm text-stone-600">Na Sólides: {recon.remote.positions} cargo(s), {recon.remote.departments} departamento(s), {recon.remote.employees} colaborador(es). Marcados: correspondências seguras (CPF ou nome exato). Matrícula/e-mail exigem conferência.</p>
              {toLink.length === 0 ? <Empty>Nada a vincular.</Empty> : (
                <ActionForm action={linkAction}>
                  <TableWrap>
                    <table className="table">
                      <thead><tr><th></th><th>Tipo</th><th>Na plataforma</th><th>Na Sólides</th><th>Critério</th></tr></thead>
                      <tbody>
                        {toLink.map((i) => (
                          <tr key={`${i.entityType}:${i.entityId}`}>
                            <td><input type="checkbox" name="pair" value={`${i.entityType}|${i.entityId}|${i.remoteId}`} defaultChecked={SAFE.has(i.how)} /></td>
                            <td className="text-xs">{ENT[i.entityType]}</td><td>{i.label}</td><td>{i.remoteName ?? `#${i.remoteId}`}</td>
                            <td>{SAFE.has(i.how) ? <Badge tone="green">{i.how}</Badge> : <Badge tone="gold">{i.how}</Badge>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                  <div className="mt-3"><Submit pendingText="Vinculando…">Vincular selecionados</Submit></div>
                </ActionForm>
              )}
              <p className="mt-3 text-xs text-stone-500">Não encontrados na Sólides (serão criados no envio): {recon.items.filter((i) => !i.remoteId).length}.</p>
            </Card>
          )}

          <Card title="Fila de envios (últimos 40)">
            {s.recent.length === 0 ? <Empty>Nenhum envio.</Empty> : (
              <TableWrap>
                <table className="table">
                  <thead><tr><th>Quando</th><th>Operação</th><th>Registro</th><th>Situação</th><th>Detalhe</th><th></th></tr></thead>
                  <tbody>
                    {s.recent.map((j) => (
                      <tr key={j.id}>
                        <td className="whitespace-nowrap text-xs">{fmtDateTime(j.createdAt)}</td>
                        <td className="text-xs">{OP[j.operation] ?? j.operation}</td>
                        <td>{j.label}</td>
                        <td><Badge tone={j.status === "ENVIADO" ? "green" : j.status === "FALHOU" ? "red" : j.status === "PENDENTE" ? "gold" : "gray"}>{j.status.toLowerCase()}</Badge></td>
                        <td className="max-w-xs text-xs text-stone-500">{j.lastError ?? (j.httpStatus ? `HTTP ${j.httpStatus}` : "")}{j.attempts > 1 && ` · ${j.attempts} tentativas`}</td>
                        <td>{manage && ["FALHOU", "PENDENTE"].includes(j.status) && (
                          <div className="flex gap-1">
                            <ActionForm action={jobAction}><input type="hidden" name="id" value={j.id} /><input type="hidden" name="op" value="retry" /><Submit className="btn-ghost text-xs" pendingText="…">Reenviar</Submit></ActionForm>
                            <ActionForm action={jobAction}><input type="hidden" name="id" value={j.id} /><input type="hidden" name="op" value="cancel" /><Submit className="btn-ghost text-xs" pendingText="…">Cancelar</Submit></ActionForm>
                          </div>
                        )}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card title="Resumo">
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Pendentes" value={s.counts.PENDENTE ?? 0} />
              <Stat label="Enviados" value={s.counts.ENVIADO ?? 0} />
              <Stat label="Com falha" value={s.counts.FALHOU ?? 0} />
              <Stat label="Vínculos" value={s.links.reduce((a, l) => a + l.n, 0)} />
            </div>
            {s.links.length > 0 && <ul className="mt-3 text-xs text-stone-500">{s.links.map((l) => <li key={l.entityType + l.origin}>{ENT[l.entityType] ?? l.entityType}: {l.n} ({l.origin === "VINCULADO" ? "já existiam na Sólides" : "criados pela plataforma"})</li>)}</ul>}
          </Card>
          {manage && (
            <Card title="Exportação estruturada (Excel)">
              <p className="text-sm text-stone-600">Unidades, departamentos com gestor, cargos, gestores, colaboradores ativos, admissões e desligamentos — com os campos e valores da API oficial. Serve como contingência e para conferência.</p>
              <form action="/api/integracoes/solides/exportar" method="get" className="mt-3 space-y-2 text-sm">
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs text-stone-500">De<input type="date" name="de" defaultValue={`${year}-01-01`} className="input" /></label>
                  <label className="text-xs text-stone-500">Até<input type="date" name="ate" defaultValue={new Date().toISOString().slice(0, 10)} className="input" /></label>
                </div>
                <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="cpf" value="1" /> incluir CPF completo (necessário para importar na Sólides; acesso auditado)</label>
                <button className="btn-primary w-full">Baixar planilha</button>
              </form>
            </Card>
          )}
          <Card title="Outras importações">
            <ul className="space-y-1 text-sm">
              <li><Link href="/configuracoes/importar-dados" className="text-gold-600 hover:underline">Carga de dados da empresa</Link> — cargos, quadro, salários, folha e encargos.</li>
              <li><Link href="/recrutamento/importar" className="text-gold-600 hover:underline">Planilha de recrutamento</Link> — histórico de vagas e candidatos.</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
