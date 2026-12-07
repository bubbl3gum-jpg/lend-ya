import type { RentalCustody } from "@/lib/rental-custody";
export function RentalProgress({ custody }: { custody: RentalCustody }) {
  const facts = [
    ["Requested", true],
    ["Prepared", custody.prepared],
    ["Collected", Boolean(custody.pickupAt)],
    ["Returned", Boolean(custody.receivedAt)],
    ["Inspected", custody.inspected],
  ] as const;
  return (
    <ol className="task-progress" aria-label="Recorded rental milestones">
      {facts.map(([label, recorded]) => (
        <li key={label} data-recorded={recorded}>
          {recorded && <span aria-hidden="true">✓ </span>}
          {label}
          <span className="sr-only">
            {recorded ? " recorded" : " not recorded"}
          </span>
        </li>
      ))}
    </ol>
  );
}
