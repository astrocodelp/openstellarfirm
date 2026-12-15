import { describe, expect, it } from "vitest";
import { COMPUTER_TOOLS } from "./computer/tools";
import { annotationsOf } from "./connections";
import { upstreamHints } from "./mcp";
import { REMEMBER_TOOL } from "./memory";
import { SCREEN_TOOL } from "./screen";
import { buildTeam } from "./team";
import { toolsFor } from "./tools";
import type { ToolSpec } from "./wires/common";

const KEYS = [
  "readOnlyHint",
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
] as const;

const assistant = {
  folders: [{ name: "Notes", path: "/n", write: true }],
  skills: ["plan", "write"],
  web: true,
  screen: true,
} as unknown as Parameters<typeof toolsFor>[0];

const team = buildTeam([{ name: "Ann", brief: "helps" } as never], async () => {
  throw new Error("not run");
});

const ALL: ToolSpec[] = [
  ...COMPUTER_TOOLS,
  ...toolsFor(assistant),
  SCREEN_TOOL,
  REMEMBER_TOOL,
  ...(team ? [team.spec] : []),
];

describe("tool annotations", () => {
  it("covers a real set of tools", () => {
    expect(ALL.length).toBeGreaterThanOrEqual(12);
  });

  it.each(ALL.map((t) => [t.name, t] as const))(
    "%s states all four hints as booleans",
    (_name, tool) => {
      for (const key of KEYS)
        expect(typeof tool.annotations[key], key).toBe("boolean");
      if (tool.annotations.readOnlyHint)
        expect(tool.annotations.destructiveHint).toBe(false);
    },
  );

  it("passes a server's own boolean hints on and is cautious otherwise", () => {
    const base = {
      name: "x",
      description: "",
      inputSchema: { type: "object" },
      readOnly: false,
    };
    expect(annotationsOf(base)).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
    const told = annotationsOf({
      ...base,
      hints: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    });
    expect(told).toMatchObject({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(
      annotationsOf({
        ...base,
        readOnly: true,
        hints: { destructiveHint: true },
      }),
    ).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("keeps only boolean hints from a server", () => {
    expect(upstreamHints({ readOnlyHint: true, openWorldHint: "yes" })).toEqual(
      {
        readOnlyHint: true,
      },
    );
    expect(upstreamHints(undefined)).toEqual({});
  });
});
