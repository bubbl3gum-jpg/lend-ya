"use client";
import { useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { counterFields, type Counter } from "@/lib/meetup/counter";

const subscribe = () => () => {};

export function MeetingCounters({ stationId, entries }: { stationId: number; entries: Counter[] }) {
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const [message, setMessage] = useState("");
  const router = useRouter();
  // A native form must never put review notes into the URL before the
  // authenticated POST handler is attached.
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const title = "Information counters · " + entries.filter((c) => c.active).length + " available";
  if (!ready) return <p className="border-y border-line py-3 font-medium">{title}</p>;
  const point = entries.find((c) => c.code === selected);
  const fields = point?.details;
  const input = "mt-1 w-full rounded-lg border border-line bg-surface p-2";
  return (
    <details className="border-y border-line py-3">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <p className="my-2 text-sm">
        Local pilot only. Verify the unpaid side and the route from both sides of the gates. Changes apply to
        new requests. Existing bookings keep the original location and show a warning if it changes.
      </p>
      <label className="text-sm">
        Meeting point
        <select
          className={input}
          disabled={pending}
          value={selected}
          onChange={(e) => {
            setMessage("");
            setSelected(e.target.value);
          }}
        >
          <option value="">Add a counter</option>
          {entries.map((c) => (
            <option key={c.code} value={c.code}>
              {c.details.name} · {c.code} · v{c.id}
              {!c.active && " · Withdrawn"}
            </option>
          ))}
        </select>
      </label>
      <form
        key={point?.id ?? "new"}
        onSubmit={async (e) => {
          e.preventDefault();
          if (lock.current) return;
          const data = new FormData(e.currentTarget);
          const value = (k: string) => String(data.get(k) ?? "").trim();
          const latitude = value("latitude"),
            longitude = value("longitude");
          if (Boolean(latitude) !== Boolean(longitude)) {
            setMessage("Enter both coordinates or leave both empty.");
            return;
          }
          const active = value("active") === "yes";
          const details = {
            ...Object.fromEntries(Object.keys(counterFields).map((k) => [k, value(k)])),
            pin: latitude ? { latitude: Number(latitude), longitude: Number(longitude) } : null,
            photo: value("photo") || null,
            area: "UNPAID",
          };
          lock.current = true;
          setPending(true);
          setMessage("");
          try {
            const response = await fetch("/api/admin/locations/counters", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                stationId,
                code: value("code"),
                details,
                previous: point?.id ?? null,
                active,
                checked: data.has("checked"),
                reason: value("reason"),
              }),
            });
            const result = await response.json();
            if (!response.ok) {
              setMessage(result.error || "Unable to save the counter.");
              return;
            }
            setMessage("Saved revision " + result.counter.id + ".");
            setSelected(result.counter.code);
            router.refresh();
          } catch {
            setMessage("Reload to check whether the change was saved.");
          } finally {
            lock.current = false;
            setPending(false);
          }
        }}
      >
        <fieldset disabled={pending} className="mt-3 grid gap-3 text-sm">
          <label>
            Stable code
            <input
              className={input}
              name="code"
              defaultValue={point?.code}
              readOnly={!!point}
              pattern="[a-z0-9\-]{1,30}"
              required
            />
          </label>
          {Object.entries(counterFields).map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                className={input}
                name={key}
                required
                maxLength={/^(train|walk)/.test(key) ? 240 : 80}
                defaultValue={fields?.[key as keyof typeof counterFields]}
              />
            </label>
          ))}
          <p>Use a surveyed pin only. Leave both coordinates empty for station directions.</p>
          <div className="grid grid-cols-2 gap-2">
            {(["latitude", "longitude"] as const).map((k) => (
              <label key={k} className="capitalize">
                {k}
                <input className={input} type="number" step="any" name={k} defaultValue={fields?.pin?.[k]} />
              </label>
            ))}
          </div>
          <label>
            Reviewed photo SHA-256 (optional)
            <input className={input} name="photo" pattern="[a-f0-9]{64}" defaultValue={fields?.photo ?? ""} />
          </label>
          {point && (
            <label>
              Availability
              <select className={input} name="active" defaultValue={point.active ? "yes" : "no"}>
                <option value="yes">Available</option>
                <option value="no">Withdrawn</option>
              </select>
            </label>
          )}
          {!point && <input type="hidden" name="active" value="yes" />}
          <label>
            Source and reason for the change (Admin only)
            <textarea className={input} name="reason" required maxLength={500} />
          </label>
          <label>
            <input type="checkbox" required name="checked" /> I checked these details, the unpaid approach and
            any photo rights, or verified the need to withdraw this point.
          </label>
          <button className="action-primary justify-center" type="submit">
            {pending ? "Saving…" : "Save counter revision"}
          </button>
        </fieldset>
      </form>
      <p role="status" className="text-sm">
        {message}
      </p>
    </details>
  );
}
