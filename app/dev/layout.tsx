import type { ReactNode } from "react";

export default function DevelopmentLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div className="pilot-shell">
      <p className="pilot-label">Development workspace</p>
      {children}
    </div>
  );
}
