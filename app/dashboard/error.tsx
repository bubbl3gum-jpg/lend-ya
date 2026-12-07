"use client";
export default function Error() {
  return (
    <div role="alert" className="frame surface task-stack">
      <p>Unable to load your bookings. Please try again.</p>
      <button onClick={() => window.location.reload()} className="action-secondary justify-self-start">
        Try again
      </button>
    </div>
  );
}
