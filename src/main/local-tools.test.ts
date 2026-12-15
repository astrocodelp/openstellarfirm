import { expect, it } from "vitest";
import { planCall } from "./tools";
import { listBody, reasonOf, SseParser } from "./wires/common";

const assistant = {
  skills: ["plan", "write"],
  folders: [],
  web: false,
  sites: [],
};
it("computes only supported operations on finite numbers", async () => {
  const compute = (operation: string, values: unknown[]) =>
    planCall(
      assistant,
      "calculate",
      JSON.stringify({ operation, values }),
    ).run();
  expect(await compute("percent", [15, 200])).toBe("30");
  expect(await compute("average", [1, 2, 3])).toBe("2");
  await expect(compute("quotient", [2, 0])).rejects.toThrow(/zero/);
  await expect(compute("product", ["a"])).rejects.toThrow(/numbers/);
  await expect(compute("unknown", [2])).rejects.toThrow(/supported/);
  expect(() =>
    planCall({ ...assistant, skills: [] }, "calculate", "{}"),
  ).toThrow(/available/);
});
it("counts Unicode text without any file access", async () => {
  const result = await planCall(
    assistant,
    "count_text",
    JSON.stringify({ text: "Hi 🌙\nthere" }),
  ).run();
  expect(JSON.parse(result)).toEqual({ words: 3, characters: 10, lines: 2 });
});
it("bounds incomplete model events, error bodies and model lists", async () => {
  const parser = new SseParser();
  parser.push("data: ");
  expect(() => parser.push("x".repeat(2 * 1024 * 1024))).toThrow(/too large/);
  expect(await reasonOf(new Response("x".repeat(17000)))).toBe("");
  await expect(
    listBody(new Response(`${" ".repeat(4 * 1024 * 1024)}[]`)),
  ).rejects.toThrow(/too large/);
});
