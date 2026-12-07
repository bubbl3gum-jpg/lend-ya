import type { ReactNode } from "react";

export function Disclosure({
  title,
  children,
  open,
}: {
  title: string;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details className="disclosure" open={open}>
      <summary>{title}</summary>
      {children}
    </details>
  );
}

export function ContextPanel({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <aside className="context-panel task-stack">
      <h2 className="section-title">{title}</h2>
      {children}
    </aside>
  );
}
