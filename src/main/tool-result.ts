/** Shared by native calls and models that request tools in writing. */
export const MAX_RESULT_CHARS = 16_000;

export function limitResult(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  const notice =
    "\n(Partial result. Request a narrower selection for more detail.)";
  return (
    text
      .slice(0, MAX_RESULT_CHARS - notice.length)
      .replace(/[\uD800-\uDBFF]$/, "") + notice
  );
}
