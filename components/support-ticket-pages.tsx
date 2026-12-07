import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { SiteHeader } from "./site-header";
import { ticketContext, TicketDenied } from "@/lib/support/tickets";
import { logOperationalError } from "@/lib/operational-error";
export async function requireTicketPage() {
  try {
    return await ticketContext();
  } catch (e) {
    if (e instanceof TicketDenied) {
      if (e.status === 401) redirect("/login");
      notFound();
    }
    logOperationalError("support_candidate_page", e);
    throw Error(
      "Development ticket service unavailable. Existing help remains available.",
    );
  }
}
export function TicketShell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-screen bg-canvas text-ink">
      <SiteHeader />
      <div className="frame">
        <h1 className="page-title mb-6">{title}</h1>
        <div className="context-grid">
          <section className="task-panel">{children}</section>
          <aside className="context-panel">
            <p className="mb-6 rounded-xl border border-amber-300 bg-caution-surface p-4 text-sm">
              Isolated development ticket pilot. No live replies, staff
              assignment or recovery actions. Production intake remains disabled
              pending policy approval.
            </p>

            <nav
              aria-label="Customer Service"
              className="mt-6 flex flex-wrap gap-5 text-sm"
            >
              <Link className="underline" href="/customer-service">
                Help guidance
              </Link>
              <Link className="underline" href="/customer-service/tickets">
                My tickets
              </Link>
              <Link className="underline" href="/customer-service/tickets/new">
                Create ticket
              </Link>
            </nav>
          </aside>
        </div>
      </div>
    </main>
  );
}

export function failTicketPage(error: unknown): never {
  if (error instanceof TicketDenied) {
    if (error.status === 401) redirect("/login");
    if (error.status === 403 || error.status === 404) notFound();
  }
  const reference = logOperationalError("support_candidate_read", error);
  throw Error(
    `Development ticket service unavailable. Reference: ${reference}`,
  );
}
