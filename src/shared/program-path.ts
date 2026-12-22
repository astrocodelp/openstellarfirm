/** The longest program path the app keeps. */
export const PROGRAM_PATH_MAX = 1024;

/**
 * A program path the app may start, or undefined for "look for it". Only a
 * full path whose last part is `name` is taken, so a path typed or sent by a
 * page can never start some other program.
 */
export function checkProgramPath(
  value: unknown,
  name: string,
  bad: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(bad);
  const path = value.trim();
  if (path === "") return undefined;
  if (path.length > PROGRAM_PATH_MAX || /\p{Cc}/u.test(path))
    throw new Error(bad);
  if (!path.startsWith("/")) throw new Error(bad);
  const parts = path.split("/");
  if (parts.at(-1) !== name) throw new Error(bad);
  if (parts.some((part) => part === ".." || part === ".")) throw new Error(bad);
  return path;
}
