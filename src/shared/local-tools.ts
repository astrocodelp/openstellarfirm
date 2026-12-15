/** Pure text and arithmetic helpers, independent of file or network grants. */
export function localCapabilities(skills: readonly string[] = []) {
  return {
    calculate: skills.some((id) =>
      [
        "check-maths",
        "check-numbers",
        "check-calculations",
        "plan",
        "code",
      ].includes(id),
    ),
    count: skills.some((id) =>
      ["write", "translate", "summarise"].includes(id),
    ),
  };
}
