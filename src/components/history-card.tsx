import { fmtDateTime } from "@/lib/datetime";
import type { CurrentUser } from "@/lib/session";
import { entityHistory } from "@/modules/quality/service";
import { Card } from "@/components/ui";

/** Histórico de alterações de um registro (trilha de auditoria). Só aparece para quem pode auditar. */
export async function HistoryCard({ user, entityType, entityId, title = "Histórico de alterações" }: { user: CurrentUser; entityType: string; entityId: string; title?: string }) {
  const rows = await entityHistory(user, entityType, entityId, 60);
  if (!rows) return null;
  return (
    <Card title={title}>
      {rows.length === 0 ? <p className="text-sm text-stone-400">Nenhuma alteração registrada.</p> : (
        <ol className="max-h-[480px] space-y-3 overflow-y-auto pr-1 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="border-b border-stone-100 pb-2 last:border-0">
              <p><span className="font-medium text-riale-900">{r.action}</span> <span className="text-xs text-stone-400">· {fmtDateTime(r.at)} · {r.actor}</span></p>
              {r.changes.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-xs text-stone-600">
                  {r.changes.map((c) => <li key={c.field}><span className="font-mono text-stone-500">{c.field}</span>: {c.from && <span className="line-through decoration-stone-300">{c.from.slice(0, 80)}</span>} {c.from && "→"} {c.to.slice(0, 120)}</li>)}
                </ul>
              )}
              {r.justification && <p className="mt-1 text-xs italic text-stone-500">{r.justification}</p>}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
