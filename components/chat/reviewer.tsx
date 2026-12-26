"use client";
import type { Recommendation } from "@/lib/chat/analysis/provider";
import Link from "next/link";
import { formatRentalTime } from "@/lib/booking-time";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { chatRequest } from "./participant";
const button="rounded border px-3 py-2 disabled:opacity-50";
type QueueRow = {
  id: number;
  kind: string;
  category: string;
  createdAt: string;
  assignedTo: number | null;
  needsOtherReviewer: boolean;
};
type QueuePage = { cases: QueueRow[]; nextBefore: number | null };
const kinds: Record<string, string> = {
  SYSTEM: "Safety flag", REPORT: "Member report", COORDINATION: "Rental coordination", APPEAL: "Appeal",
};

export function ChatQueue({ adminId }: { adminId: number }) {
  const router = useRouter();
  const [page, setPage] = useState<QueuePage | null>(null);
  const [claiming, setClaiming] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState<{ before?: number }>({});

  useEffect(() => {
    const { before } = query;
    const controller = new AbortController();
    const { signal } = controller;
    const url = "/api/admin/chat/cases?limit=20" + (before ? `&before=${before}` : "");
    chatRequest<QueuePage>(url, undefined, signal, adminId)
      .then(result => {
        if (!signal.aborted) setPage(old => before && old
          ? { cases: [...old.cases, ...result.cases], nextBefore: result.nextBefore } : result);
      })
      .catch(e => {
        if (signal.aborted) return;
        setPage(null);
        setError(e instanceof Error ? e.message : "Couldn’t load cases.");
      })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [adminId, query]);

  function refresh(before?: number) {
    setLoading(true);
    setError("");
    setQuery({ before });
  }

  async function claim(id: number) {
    if (claiming || loading) return;
    setClaiming(id);
    setError("");
    try {
      await chatRequest(`/api/admin/chat/cases/${id}/claim`, {}, undefined, adminId);
      setPage(old => old && ({ ...old, cases: old.cases.map(row =>
        row.id === id ? { ...row, assignedTo: adminId } : row) }));
      router.push(`/admin/chat/${id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t claim this case. Refresh the queue.");
    } finally {
      setClaiming(null);
    }
  }

  const busy = loading || !!claiming;
  const next = page?.nextBefore;
  return (
    <section className="surface mb-6" aria-labelledby="queue-title" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="queue-title" className="section-title">Open cases</h2>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <Link className="text-brand underline" href="/admin/chat/logs">Browse chat logs</Link>
          <button className="action-secondary min-h-11" disabled={busy} onClick={() => refresh()}>Refresh queue</button>
        </div>
      </div>
      <p className="my-3 text-sm text-muted">Claim a case to review up to five messages and record a decision. Each evidence view is logged.</p>
      {error && <p role="alert" data-motion="notice" className="text-danger">{error}</p>}
      {loading && <p role="status" data-motion="progress">Loading cases…</p>}
      {!loading && page?.cases.length === 0 && (
        <p className="border-t border-line pt-4" role="status" data-motion="notice">No open cases to review. New reports and safety flags will appear here.</p>
      )}
      <ul className="divide-y divide-line">
        {page?.cases.map(row => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div>
              <p className="font-semibold">Case #{row.id} · {kinds[row.kind] ?? "Chat review"}</p>
              <p className="text-sm text-muted">
                {row.category.replaceAll("_", " ").toLowerCase()} · <time dateTime={row.createdAt}>{formatRentalTime(row.createdAt)}</time>
              </p>
            </div>
            {row.needsOtherReviewer ? <span className="text-sm">Appeal needs a different reviewer</span> :
              row.assignedTo === adminId ? (
                <Link className="action-secondary min-h-11" prefetch={false} href={`/admin/chat/${row.id}`}>Open case #{row.id}</Link>
              ) : row.assignedTo !== null ? <span className="text-sm">Assigned to another reviewer</span> : (
                <button className="action-primary min-h-11" disabled={busy} aria-busy={claiming === row.id} onClick={() => void claim(row.id)}>
                  {claiming === row.id ? "Claiming…" : `Claim case #${row.id}`}
                </button>
              )}
          </li>
        ))}
      </ul>
      {next && (
        <button className="action-secondary min-h-11" disabled={busy} onClick={() => refresh(next)}>Load older cases</button>
      )}
    </section>
  );
}

type Detail={analysis:{id:number;messageId:number;status:string;recommendation:Recommendation|null}[];case:{id:number;canCorrect:boolean;kind:string;status:string;version:number;targetUserId:number;messageId:number|null;reportReason:string|null;decision:string|null;decisionReason:string|null;bookingId:number|null};messages:{id:number;senderId:number;body:string;status:string;sequence:number;categories:string[];ruleCodes:string[];policyVersion:string;createdAt:string;bookingId:number|null;releaseBlocked:boolean}[]};
export function ChatCase({id,adminId}:{id:number;adminId:number}) {
  const [data,setData]=useState<Detail|null>(null),[error,setError]=useState(""),[reason,setReason]=useState(""),[action,setAction]=useState("DISMISS"),[classification,setClassification]=useState("NO_VIOLATION"),[busy,setBusy]=useState(false);
  const load = useCallback(async () => {
    try {
      const result = await chatRequest<Detail>(`/api/admin/chat/cases/${id}`, undefined, undefined, adminId);
      setError("");
      setData(result);
      const message = result.messages.find(m => m.id === result.case.messageId);
      setAction(message?.status === "HELD" ? (message.releaseBlocked ? "REJECT" : "RELEASE") : "DISMISS");
    } catch (e) {
      setData(null);
      throw e;
    }
  }, [id, adminId]);
  useEffect(()=>{void Promise.resolve().then(()=>load()).catch(e=>setError(e.message));},[load]);
  const target = data?.messages.find(m => m.id === data.case.messageId);
  const canRelease = target && !target.releaseBlocked &&
    (target.status === "HELD" || (target.status === "REJECTED" && data?.case.kind === "APPEAL"));
  const coordination = data?.case.kind === "COORDINATION";
  const decisions = coordination ? ["DISMISS"] : target?.status === "HELD"
    ? [...(canRelease ? ["RELEASE"] : []), "REJECT"]
    : ["DISMISS", "WARN", ...(canRelease ? ["RELEASE"] : []), ...(data?.case.canCorrect ? ["CORRECT"] : [])];
  return <div className="space-y-4"><Link className="underline" href="/admin/chat">Moderation queue</Link><h1 className="text-2xl font-semibold">Chat case #{id}</h1>{error&&<p role="alert" data-motion="notice">{error}</p>}{data&&<><p>{data.case.kind} · {data.case.status}</p><p>Report/appeal: {data.case.reportReason??"System review or structured rental coordination"}</p><p>This case snapshot includes up to five messages. You can read full conversations in Chat logs. Every evidence read is recorded.</p>{data.messages.map(m=><div key={m.id} className="rounded border bg-surface p-3"><p>Message #{m.id} · user #{m.senderId} · {m.status}</p><p><time dateTime={m.createdAt}>{formatRentalTime(m.createdAt, "en-US", "second")}</time>{m.bookingId && <> · Booking #{m.bookingId}</>}</p>{m.releaseBlocked && m.id === data.case.messageId && <p>Links cannot be released to the other participant.</p>}<p className="whitespace-pre-wrap break-words">{m.body}</p><p>{m.categories.join(", ")} · {m.ruleCodes.join(", ")} · {m.policyVersion}</p></div>)}{data.case.bookingId&&<Link className="underline" href={`/admin/bookings/${data.case.bookingId}`}>Review rental coordination booking</Link>}
    {data.analysis.map(a=><div key={a.id} className="rounded border p-3"><h2 className="font-semibold">Unverified shadow analysis · message #{a.messageId}</h2><p>{a.status}. Advisory only; review the original evidence and decide independently. You may disagree.</p>{a.recommendation&&<><p>{a.recommendation.category} · suggested {a.recommendation.suggestedOutcome}</p><p>{a.recommendation.explanation}</p><p>{a.recommendation.reasonCodes.join(", ")}</p><p>{a.recommendation.providerVersion} · {a.recommendation.modelVersion} · {a.recommendation.policyVersion} · {a.recommendation.analysisVersion}</p></>}</div>)}
    {data.case.status==="OPEN"?<form className="grid gap-3" onSubmit={async e=>{e.preventDefault();setBusy(true);setError("");try{await chatRequest(`/api/admin/chat/cases/${id}/decision`,{action,classification:coordination?"NO_VIOLATION":classification,reason,expectedVersion:data.case.version},undefined,adminId);await load();}catch(e){setError(e instanceof Error?e.message:"Cannot save decision.");}finally{setBusy(false);}}}><label htmlFor="chat-decision">Decision</label><select id="chat-decision" className="ml-2 rounded border p-2" value={action} onChange={e=>setAction(e.target.value)}>{decisions.map(v=><option key={v} value={v}>{coordination ? "Close help request" : v}</option>)}</select><label htmlFor="chat-classification">Classification</label><select disabled={coordination} id="chat-classification" className="ml-2 rounded border p-2" value={coordination?"NO_VIOLATION":classification} onChange={e=>setClassification(e.target.value)}>{["NO_VIOLATION","ILLEGAL_GOODS","PROHIBITED_SOLICITATION","SCAMS","THREATS","HARASSMENT","SPAM","OTHER"].map(v=><option key={v}>{v}</option>)}</select><label>Decision explanation<textarea className="block w-full rounded border p-2" maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)} required/></label><p>This explanation is visible to the affected user and reporter. Do not quote private message contents or secrets. A flag does not establish wrongdoing. Review context and language before deciding.</p><button className={button} disabled={busy} aria-busy={busy}>Save moderation decision</button></form>:<p>Decision: {data.case.decision} · {data.case.decisionReason}</p>}
    <Link className="underline" href={`/admin/users/${data.case.targetUserId}`}>Existing account controls (separate human decision and reason required)</Link><p>No chat decision automatically suspends an account, changes public trust, or alters a rental.</p><button className={button} onClick={()=>void load().catch(e=>setError(e.message))}>Refresh evidence (audited)</button></>}</div>;
}
