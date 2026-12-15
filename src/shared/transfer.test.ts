import { expect, it } from "vitest";
import { portableServer, serverFile } from "./transfer";
import type { Connection } from "./types";

const notes: Connection = {
  name: "Notes",
  id: "a",
  baseUrl: "https://notes.example.com/mcp",
  hasKey: true,
  preset: "custom",
  checkedAt: "",
  tools: [{ name: "read", description: "private", readOnly: true }],
};
it("exports only reviewed MCP setup fields", () => {
  expect(
    serverFile([notes, { ...notes, id: "b", name: "Other" }], ["a"]),
  ).toEqual({
    format: "stellarfirm-open.mcp",
    version: 1,
    servers: [
      { name: "Notes", url: notes.baseUrl, needsPath: false, auth: "bearer" },
    ],
  });
  expect(() => serverFile([notes], ["missing"])).toThrow();
  expect(() => serverFile([notes], ["a", "a"])).toThrow();
  expect(() => serverFile([notes], [])).toThrow();
});
it("omits private endpoints and rejects embedded credentials", () => {
  expect(
    portableServer({
      ...notes,
      baseUrl: "https://notes.example.com/team/private?user=secret#secret",
    }),
  ).toMatchObject({ url: "https://notes.example.com", needsPath: true });
  expect(() =>
    portableServer({
      ...notes,
      baseUrl: "https://user:pass@notes.example.com",
    }),
  ).toThrow();
});
