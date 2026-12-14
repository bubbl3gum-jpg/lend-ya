"use client";

import { T } from "@/components/i18n/locale";

export default function WalletError({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="surface task-stack">
      <p><T id="wallet.error" /></p>
      <button type="button" className="action-secondary justify-self-start" onClick={retry}>
        <T id="journey.retry" />
      </button>
    </div>
  );
}
