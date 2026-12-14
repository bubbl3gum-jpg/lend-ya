type Grant = { id: string; kind: "GRANT"; amount: string; createdAt: string };
export type Wallet = { available: string; entries: Grant[] };
export type AdminWallet = {
  available: string;
  entries: (Grant & { actorId: number; reason: string })[];
};

// PostgreSQL returns fixed decimal text. Group the integer part without ever
// rounding a large balance through a floating point number.
export function formatCredits(amount: string, locale = "en") {
  const [units, fraction = ""] = amount.split(".");
  return new Intl.NumberFormat(locale).format(BigInt(units)) + "." + fraction.padEnd(2, "0");
}
