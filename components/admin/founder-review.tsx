"use client";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import type { FounderRevision } from "@/lib/admin/founder-decisions";

const subscribeHydration = () => () => {};
const clientReady = () => true;
const serverNotReady = () => false;

export function FounderReview({ endpoint, decision, slot }: { endpoint: string; decision: FounderRevision; slot: number }) {
  const hydrated = useSyncExternalStore(subscribeHydration,clientReady,serverNotReady);
  const router = useRouter();
  const [message,setMessage] = useState("");
  const [busy,setBusy] = useState(false);
  const approved = decision.votes.some(v => v.slot===slot && v.choice==="APPROVE");
  return <form method="post" className="mt-4 grid gap-3" onSubmit={async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const operation = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement).value;
    const data = new FormData(form);
    const body = operation === "EXECUTE" ? {operation,revision:decision.id} :
      {operation,revision:decision.id,password:data.get("password"),reason:data.get("reason")};
    setBusy(true);
    try {
      const response = await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      const result = await response.json();
      setMessage(response.ok ? (operation==="EXECUTE" ? "Rental decision executed." : "Founder review recorded.") :
        result.error || "The decision could not be recorded.");
      form.reset();
      router.refresh();
    } catch {setMessage("The response was interrupted. Refresh the case to check its history.");}
    finally {setBusy(false);}
  }}>
    <fieldset disabled={!hydrated || busy} className="grid gap-2">
      <label>Review reason<textarea name="reason" required maxLength={2000} className="block w-full rounded-lg border p-2"/></label>
      <label>Current password<input name="password" required autoComplete="current-password" type="password" className="block rounded-lg border p-2"/></label>
      <div className="flex flex-wrap gap-3">
        {!approved && <button value="APPROVE" className="rounded-lg border px-3 py-2">Approve this revision</button>}
        <button value="REJECT" className="rounded-lg border px-3 py-2">{approved ? "Withdraw approval" : "Reject this revision"}</button>
        {decision.state==="READY" && <button value="EXECUTE" formNoValidate className="rounded-lg bg-slate-900 px-3 py-2 text-white">Execute approved decision</button>}
      </div>
    </fieldset>
    <p role="status">{message}</p>
  </form>;
}
