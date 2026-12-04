import Link from "next/link";
import { requirePermission } from "@/lib/session";
import { fmtDateTime } from "@/lib/datetime";
import { listAtsBatches } from "@/modules/integrations/solides/ats-import";
import { ActionForm, Submit } from "@/components/forms";
import { Badge, Card, Empty, PageHeader, TableWrap } from "@/components/ui";
import { uploadAtsAction } from "./actions";

export const metadata = { title: "Importar vagas da Sólides" };

const STATUS: Record<string, { l: string; t: "gold" | "green" | "gray" }> = {
  CARREGADO: { l: "Em revisão", t: "gold" }, IMPORTADO: { l: "Importada", t: "green" }, DESCARTADO: { l: "Descartada", t: "gray" },
};

export default async function AtsImportPage() {
  const user = await requirePermission("importacao.executar");
  const batches = await listAtsBatches(user);
  return (
    <>
      <PageHeader title="Importar vagas da Sólides" breadcrumb={{ href: "/vagas", label: "Vagas" }}
        subtitle="O ATS da Sólides (hr.solides.com) não tem API pública: a importação é feita pela planilha exportada de lá. Nada é gravado antes da sua revisão." />
      <div className="grid gap-6 xl:grid-cols-[420px_minmax(0,1fr)]">
        <Card title="1. Envie a planilha exportada">
          <ActionForm action={uploadAtsAction} className="space-y-4">
            <input type="file" name="file" accept=".xlsx" className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-riale-800 file:px-4 file:py-2 file:text-sm file:text-white hover:file:bg-riale-700" />
            <Submit className="btn-gold w-full" pendingText="Lendo a planilha…">Carregar e analisar</Submit>
          </ActionForm>
          <ol className="mt-6 space-y-2 border-t border-stone-100 pt-4 text-sm text-stone-600">
            <li><strong className="text-riale-900">Colunas esperadas:</strong> Código Sólides, Título/Cargo, Unidade, Departamento, Gestor responsável, Quantidade de posições, Status, Data de abertura, Salário previsto, Escala/turno, Tipo de contrato e URL da vaga.</li>
            <li><strong className="text-riale-900">Correspondências:</strong> unidade, departamento, cargo e contrato são sugeridos; você confere. O que não tiver correspondência fica pendente — nada é adivinhado.</li>
            <li><strong className="text-riale-900">Status:</strong> “Em andamento”/“Atrasado” viram vagas abertas; “Concluída” e “Cancelada” entram como histórico.</li>
            <li><strong className="text-riale-900">Sem duplicar:</strong> cada vaga fica ligada ao código da Sólides. Reimportar só atualiza o que mudou; vagas já abertas na plataforma podem ser vinculadas em vez de recriadas.</li>
          </ol>
        </Card>
        <Card title="Importações anteriores">
          {batches.length === 0 ? <Empty>Nenhuma importação ainda.</Empty> : (
            <TableWrap>
              <table className="table">
                <thead><tr><th>Arquivo</th><th>Vagas</th><th>Resultado</th><th>Status</th></tr></thead>
                <tbody>
                  {batches.map((b) => {
                    const s = b.summary as Record<string, number> | null;
                    return (
                      <tr key={b.id}>
                        <td><Link href={`/recrutamento/importar-vagas/${b.id}`} className="font-medium text-riale-900 hover:underline">{b.fileName}</Link><p className="text-xs text-stone-400">{fmtDateTime(b.createdAt)}</p></td>
                        <td>{(b.rows as unknown[]).length}</td>
                        <td className="text-xs">{s ? `${s.CRIAR} criadas (${s.abertas} abertas) · ${s.VINCULAR} vinculadas · ${s.ATUALIZAR} atualizadas · ${s.PENDENTE + s.ERRO + s.IGNORAR} fora` : "—"}</td>
                        <td><Badge tone={STATUS[b.status]?.t ?? "gray"}>{STATUS[b.status]?.l ?? b.status}</Badge></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      </div>
    </>
  );
}
