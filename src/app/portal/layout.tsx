import { redirect } from "next/navigation";
import Link from "next/link";
import { signOut } from "@/lib/auth";
import { requireUser } from "@/lib/session";
import { recordAudit } from "@/lib/audit";
import { RialeLogo } from "@/components/brand";

export const metadata = { title: "Portal do colaborador" };
export const dynamic = "force-dynamic";

/** Área do colaborador: layout próprio, sem o menu da plataforma de RH. */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  if (user.mustChangePassword) redirect("/trocar-senha");
  async function logout() {
    "use server";
    await recordAudit({ entityType: "User", entityId: user.id, action: "LOGOUT", actorId: user.id, actorRole: user.role });
    await signOut({ redirectTo: "/login" });
  }
  return (
    <div className="min-h-screen bg-[#F5EFE6]/40">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <RialeLogo />
          <div className="flex items-center gap-3 text-sm">
            <span className="hidden text-stone-600 sm:inline">{user.name}</span>
            {user.role !== "COLABORADOR" && <Link href="/dashboard" className="btn-ghost">Plataforma de RH</Link>}
            <Link href="/trocar-senha" className="btn-ghost">Senha</Link>
            <form action={logout}><button className="btn-ghost">Sair</button></form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
