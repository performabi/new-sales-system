export const PASSWORD_MIN = 8;

/** The same rules the server applies, so people see a problem before they press the button. */
export function passwordProblem(p: string): string | null {
  if (p.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (new TextEncoder().encode(p).length > 72) return 'Use 72 characters or fewer';
  if (/^(.)\1*$/.test(p) || /^(password|butcher|performa|12345678|qwerty)/i.test(p)) return 'That password is too easy to guess';
  return null;
}
