import type { comparisonText } from "@/lib/i18n/face-comparison";

type Words = ReturnType<typeof comparisonText>;
type Result = keyof Words;

// The worker checks the selfie against the close-up first. Detection or framing
// failures stop before any pair is compared. A legacy held result lacks detail.
function pairResults(t: Words, result: Result) {
  switch (result) {
    case "combined":
    case "similar": return [t.similar, t.similar, t.similar];
    case "uncertain":
    case "different": return [t.inconclusive, t.notCompared, t.notCompared];
    case "held-id": return [t.similar, t.inconclusive, t.similar];
    case "held-selfie": return [t.similar, t.similar, t.inconclusive];
    case "held-both": return [t.similar, t.inconclusive, t.inconclusive];
    case "different-held": return [t.similar, t.noResult, t.noResult];
    case "unavailable": return [t.noResult, t.noResult, t.noResult];
    default: return [t.notCompared, t.notCompared, t.notCompared];
  }
}

export function FaceCheckDetails({ t, result }: { t: Words; result: Result }) {
  const [primary, prints, held] = pairResults(t, result);
  const checks = [
    [t.moveTitle, t.passed],
    [t.checkPrimary, primary],
    [t.checkPrints, prints],
    [t.checkHeld, held],
  ];
  if (result === "combined") checks.push([t.checkCombined, t.inconclusive]);
  return <details className="border-y border-line text-sm">
    <summary className="min-h-11 cursor-pointer py-3 font-semibold text-brand">{t.whatChecked}</summary>
    <p className="mb-2 text-muted">{t.checkFrames}</p>
    <dl className="mb-2">
      {checks.map(([label, status]) => <div key={label}
        className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-line py-2">
        <dt>{label}</dt>
        <dd className="font-semibold">{status}</dd>
      </div>)}
    </dl>
  </details>;
}
