export function parsePassword(
  value: unknown,
  minLength: number,
  maxLength = 128,
): string | null {
  return typeof value === "string" && value.length >= minLength && value.length <= maxLength
    ? value
    : null;
}

export const newPasswordRequirements = "Use a password between 8 and 128 characters.";

export function parseNewPassword(value: unknown): string | null {
  return parsePassword(value, 8);
}
