import Link from "next/link";
import { can, requirePermission } from "@/lib/session";
import { fmtDate } from "@/lib/datetime";
import { duplicates, validation } from "@/modules/quality/service";
import { ActionForm, Field, Submit } from "@/components/forms";
import { Badge, Card, Empty, PageHeader, Stat, TableWrap } from "@/components/ui";
import { mergePositionsAction } from "./actions";

export const metadata = { title: "Qualidade de dados" };
export const dynamic = "force-dynamic";

export default async function QualityPage({ searchParams }: { searchParams: Promise<{ aba?: string }> }) {
  const user = await requirePermission("consistencia.view");
  const { aba = "duplicidades" } = await searchParams;
  const [dup, val] = await Promise.all([duplicates(user), validation(user)]);
  const merge = can(user, "consistencia.manage");
  const tabs = [["duplicidades", `Duplicidades (${dup.positions.length + dup.employees.length + dup.managers.length + dup.candidates.length})`], ["validacao", `Validação de cadastros (${val.issues.length})`]];
  return (
    <>
      <PageHeader title="Qualidade de dados" subtitle="Duplicidades e pendências de cadastro. A plataforma aponta; a correção é decisão do RH, com registro na auditoria." breadcrumb={{ href: "/configuracoes", label: "Configurações" }} />
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Cargos possivelmente duplicados" value={dup.positions.length} hint="grupos" />
        <Stat label="Colaboradores possivelmente duplicados" value={dup.employees.length} hint="grupos" />
        <Stat label="Erros de cadastro" value={val.summary.erros} />
        <Stat label="Alertas de cadastro" value={val.summary.alertas} hint={`${val.summary.colaboradores} colaboradores ativos`} />
      </div>
      <nav className="mb-4 flex gap-2">{tabs.map(([k, l]) => <Link key={k} href={`?aba=${k}`} className={aba === k ? "btn-primary" : "btn-ghost"}>{l}</Link>)}</nav>

      {aba === "duplicidades" ? (
        <div className="space-y-6">
          <Card title="Cargos com grafias equivalentes">
            <p className="mb-3 text-xs text-stone-500">Comparação sem acento, abreviações expandidas (Ass., Aux., Sup.…) e flexão de gênero neutralizada (Garçom/Garçonete). Revise: cargos parecidos podem ser legítimos (ex.: níveis diferentes).</p>
            {dup.positions.length === 0 ? <Empty>Nenhuma duplicidade de cargo.</Empty> : (
              <div className="space-y-4">
                {dup.positions.map((g) => (
                  <div key={g.key} className="rounded-lg border border-stone-200 p-3">
                    <ul className="space-y-1 text-sm">{g.items.map((p) => <li key={p.id}><Link href={`/cargos/${p.id}`} className="font-medium text-riale-900 hover:underline">{p.title}</Link> <span className="text-xs text-stone-500">· {p.level} · CBO {p.cbo ?? "—"} · {p.employees} colaborador(es) · {p.openings} vaga(s)</span></li>)}</ul>
                    {merge && (
                      <ActionForm action={mergePositionsAction} className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end">
                        <label className="text-xs text-stone-500">Unificar<select name="fromId" className="input">{g.items.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
                        <label className="text-xs text-stone-500">em<select name="toId" className="input" defaultValue={g.items[g.items.length - 1].id}>{g.items.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
                        <Field name="justification" label="Justificativa" />
                        <Submit className="btn-ghost" pendingText="…">Unificar</Submit>
                      </ActionForm>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card title="Colaboradores ativos com o mesmo nome ou e-mail">
            <p className="mb-3 text-xs text-stone-500">O CPF já é único por vínculo ativo (bloqueado pelo banco). Aqui aparecem cadastros que podem ser a mesma pessoa com CPF diferente ou sem CPF — ou homônimos.</p>
            {dup.employees.length === 0 ? <Empty>Nenhuma duplicidade.</Empty> : dup.employees.map((g, i) => (
              <div key={i} className="mb-3 rounded-lg border border-stone-200 p-3 text-sm"><Badge tone="gold">{g.rule}</Badge>
                <ul className="mt-1">{g.items.map((e) => <li key={e.id}><Link href={`/colaboradores/${e.id}`} className="text-riale-900 hover:underline">{e.name}</Link> <span className="text-xs text-stone-500">· mat. {e.internalId ?? "—"} · {e.where} · admissão {fmtDate(e.admission)}</span></li>)}</ul>
              </div>
            ))}
          </Card>
          <Card title="Gestores com mais de um cadastro">
            {dup.managers.length === 0 ? <Empty>Nenhum.</Empty> : dup.managers.map((g, i) => (
              <ul key={i} className="mb-3 rounded-lg border border-stone-200 p-3 text-sm">{g.items.map((m) => <li key={m.id}>{m.name} <span className="text-xs text-stone-500">· {m.email} · {m.where}</span></li>)}</ul>
            ))}
            <p className="text-xs text-stone-500">O mesmo gestor pode responder por vários departamentos — o alerta aparece só quando os e-mails são diferentes. Corrija em <Link href="/configuracoes/gestores" className="text-gold-600 hover:underline">Gestores</Link>.</p>
          </Card>
          <Card title="Candidatos possivelmente duplicados">
            {dup.candidates.length === 0 ? <Empty>Nenhum.</Empty> : (
              <TableWrap><table className="table"><thead><tr><th>Critério</th><th>Candidatos</th></tr></thead><tbody>
                {dup.candidates.slice(0, 100).map((g, i) => <tr key={i}><td><Badge tone="gold">{g.rule}</Badge></td><td className="text-sm">{g.items.map((c, j) => <span key={c.id}>{j > 0 && " · "}<Link href={`/candidatos/${c.id}`} className="text-riale-900 hover:underline">{c.name}</Link></span>)}</td></tr>)}
              </tbody></table></TableWrap>
            )}
          </Card>
        </div>
      ) : (
        <Card title="Pendências de cadastro">
          {val.issues.length === 0 ? <Empty>Nenhuma pendência.</Empty> : (
            <TableWrap>
              <table className="table">
                <thead><tr><th>Gravidade</th><th>Tipo</th><th>Registro</th><th>Pendência</th></tr></thead>
                <tbody>{val.issues.map((i, k) => <tr key={k}><td><Badge tone={i.severity === "erro" ? "red" : "gold"}>{i.severity}</Badge></td><td className="text-xs">{i.entity}</td><td><Link href={i.href} className="text-riale-900 hover:underline">{i.label}</Link></td><td className="text-sm">{i.problem}</td></tr>)}</tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      )}
    </>
  );
}
