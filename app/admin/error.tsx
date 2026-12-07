"use client";
export default function Error({ reset }: { reset: () => void }) {
  return (
    <div role="alert" className="surface task-stack">
      <p>Unable to load administration records. Please try again.</p>
      <button
        className="mt-4 rounded-xl bg-action px-4 py-2 text-white"
        onClick={reset}
      >
        Retry
      </button>
    </div>
  );
}
