import Link from "next/link";
import { requirePermission } from "@/lib/session";
import { fmtDate, fmtDateTime } from "@/lib/datetime";
import { ROLE_LABEL } from "@/lib/permissions";
import { retentionOverview } from "@/modules/lgpd/retention";
import { accessReview } from "@/modules/lgpd/access";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, Empty, PageHeader, Stat, TableWrap } from "@/components/ui";
import { discardFileAction, runRetentionAction } from "./actions";

export const metadata = { title: "Segurança e LGPD" };
export const dynamic = "force-dynamic";

export default async function LgpdPage() {
  const user = await requirePermission("lgpd.manage");
  const [r, a] = await Promise.all([retentionOverview(user), accessReview(user)]);
  const flagged = a.rows.filter((u) => u.flags.length);
  return (
    <>
      <PageHeader title="Segurança e LGPD" subtitle="Retenção e descarte de dados pessoais, revisão de acessos e backups." breadcrumb={{ href: "/configuracoes", label: "Configurações" }} />
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label="Candidatos com retenção vencida" value={r.due.length} hint={`regra: ${r.months} meses sem atividade`} />
        <Stat label="Candidatos já anonimizados" value={r.anonymized} />
        <Stat label="Planilhas de carga guardadas" value={r.files.length} hint={r.cargaDays ? `descarte após ${r.cargaDays} dias` : "descarte manual"} />
        <Stat label="Acessos a revisar" value={flagged.length} hint={`${a.admins} administrador(es)`} />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="Retenção de candidatos">
          <p className="text-sm text-stone-600">Candidatos nunca contratados, sem processo em aberto e sem atividade há {r.months} meses (ou com prazo individual vencido) são <b>anonimizados</b>: nome, CPF, e-mail, telefone, observações, experiências, pareceres e currículos são apagados; ficam só os números do processo para os indicadores.</p>
          <p className="mt-2 text-sm">Descarte automático diário: {r.auto ? <Badge tone="green">ligado</Badge> : <Badge>desligado</Badge>} <span className="text-xs text-stone-500">(lgpd.descarte_automatico em <Link href="/configuracoes/sistema" className="text-gold-600 hover:underline">Sistema</Link>)</span></p>
          {r.due.length > 0 ? (
            <ActionForm action={runRetentionAction} className="mt-3"><Submit className="btn-ghost text-red-700" pendingText="Anonimizando…">{`Anonimizar ${r.due.length} candidato(s) agora`}</Submit></ActionForm>
          ) : <p className="mt-3 text-sm text-stone-400">Nenhum candidato com retenção vencida.</p>}
        </Card>
        <Card title="Planilhas originais da carga de dados">
          <p className="mb-3 text-sm text-stone-600">Contêm folha de pagamento e CPFs. Depois de aplicadas, os dados já estão nos cadastros (com o controle de acesso de cada módulo) — o arquivo original pode ser descartado.</p>
          {r.files.length === 0 ? <Empty>Nenhum arquivo guardado.</Empty> : (
            <ul className="space-y-2 text-sm">{r.files.map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-2"><span>{f.originalName} <span className="text-xs text-stone-500">· {fmtDate(f.createdAt)} · {Math.round(f.sizeBytes / 1024)} KB</span></span>
                <ActionForm action={discardFileAction}><input type="hidden" name="id" value={f.id} /><Submit className="btn-ghost text-xs text-red-700" pendingText="…">Descartar</Submit></ActionForm></li>
            ))}</ul>
          )}
        </Card>
        <Card title="Documentos de colaboradores desligados">
          {r.termDocs.length === 0 ? <Empty>Nenhum documento admissional de desligados.</Empty> : <ul className="text-sm">{r.termDocs.map((d) => <li key={d.ownerType}>{d.n} documento(s) admissional(is) · desligamento mais antigo em {d.oldest ? fmtDate(d.oldest) : "—"}</li>)}</ul>}
          <p className="mt-3 text-xs text-stone-500">Sem descarte automático: os prazos de guarda variam por documento (trabalhista, previdenciário, saúde ocupacional) e precisam ser definidos pelo jurídico/DP da empresa. <b>Pendência:</b> tabela de temporalidade documental.</p>
        </Card>
        <Card title="Backups">
          <ul className="space-y-2 text-sm text-stone-600">
            <li>• Banco de produção: Neon (PostgreSQL gerenciado). Restauração para um ponto no tempo depende do plano contratado — <b>confirmar a janela de retenção no painel do Neon</b>.</li>
            <li>• Cópia lógica diária fora do Neon: rotina pronta em <code className="rounded bg-stone-100 px-1 text-xs">.github/workflows/backup.yml</code> (pg_dump cifrado com GPG). <b>Pendência:</b> cadastrar os segredos <code className="text-xs">DATABASE_URL_UNPOOLED</code> e <code className="text-xs">BACKUP_GPG_PUBLIC_KEY</code> no GitHub.</li>
            <li>• Manual: <code className="rounded bg-stone-100 px-1 text-xs">npm run db:backup</code> / <code className="rounded bg-stone-100 px-1 text-xs">npm run db:restore</code>. Documentos ficam cifrados dentro do banco e entram na mesma cópia.</li>
          </ul>
        </Card>
      </div>
      <Card title="Revisão de acessos" className="mt-6">
        <div className="mb-4 grid gap-3 md:grid-cols-4">
          {a.matrix.map((m) => (
            <div key={m.role} className="rounded-lg border border-stone-200 p-3 text-xs">
              <p className="mb-1 font-semibold text-riale-900">{ROLE_LABEL[m.role]} — {m.perms.length} permissão(ões) sensível(is)</p>
              <ul className="space-y-0.5 text-stone-600">{m.perms.map((p) => <li key={p.code}><span className="font-mono">{p.code}</span></li>)}</ul>
            </div>
          ))}
        </div>
        <TableWrap>
          <table className="table">
            <thead><tr><th>Usuário</th><th>Perfil</th><th>Unidade</th><th>Último acesso</th><th>Sensíveis</th><th>Atenção</th></tr></thead>
            <tbody>{a.rows.map((u) => (
              <tr key={u.id}><td>{u.name}</td><td>{ROLE_LABEL[u.role]}</td><td className="text-xs">{u.unit?.name ?? (u.role === "ADMIN" || u.role === "RH" ? "todas" : "—")}</td><td className="text-xs">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "nunca"}</td><td>{u.sensitive}</td><td className="text-xs text-amber-700">{u.flags.join("; ")}</td></tr>
            ))}</tbody>
          </table>
        </TableWrap>
        <p className="mt-3 text-xs text-stone-500">Ajustes: <Link href="/configuracoes/usuarios" className="text-gold-600 hover:underline">Usuários</Link> · <Link href="/configuracoes/permissoes" className="text-gold-600 hover:underline">Permissões</Link> · <Link href="/configuracoes/auditoria" className="text-gold-600 hover:underline">Auditoria</Link>.</p>
      </Card>
    </>
  );
}
