import { catalogEntry, catalogIdOf } from "./connection-catalog";
import type { Connection } from "./types";

/** Never include query strings, account-specific paths, tool schemas or grants.
 * Tools are discovered from the server after the owner reconnects in cloud. */
export function portableServer(
  c: Pick<Connection, "name" | "baseUrl" | "preset" | "hasKey">,
) {
  const catalog = catalogEntry(catalogIdOf(c.preset) ?? "");
  const url = new URL(catalog?.url ?? c.baseUrl);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error(
      "Only HTTPS connections without embedded credentials can be transferred.",
    );
  const standard =
    !!catalog ||
    (/^\/(?:mcp|sse|v[1-9]\/mcp)?\/?$/.test(url.pathname) &&
      !url.search &&
      !url.hash);
  return {
    name: c.name,
    url: standard ? url.href : url.origin,
    needsPath: !standard,
    auth: !c.hasKey
      ? "none"
      : c.preset === "composio"
        ? "x-consumer-api-key"
        : (catalog?.keyStyle ?? "bearer"),
  };
}

export function serverFile(connections: Connection[], ids: unknown) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 50 ||
    new Set(ids).size !== ids.length
  )
    throw new Error("Choose up to 50 distinct connections.");
  const servers = ids.map((id) => {
    const c = connections.find((c) => c.id === id);
    if (!c) throw new Error("A connection changed. Reopen this window.");
    return portableServer(c);
  });
  return { format: "stellarfirm-open.mcp", version: 1, servers };
}
