import { localCapabilities } from "../shared/local-tools";
import { FolderError } from "./folders";
import type { ToolSpec } from "./models";
import type { PlannedCall } from "./tools";

const localHints = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const calculate: ToolSpec = {
  name: "calculate",
  annotations: localHints,
  description:
    "Compute a sum, difference, product, quotient, average or percentage of a number locally. For percent, [15,200] gives 30. Uses floating point.",
  parameters: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: [
          "sum",
          "difference",
          "product",
          "quotient",
          "average",
          "percent",
        ],
      },
      values: {
        type: "array",
        items: { type: "number" },
        description:
          "1 to 500 numbers. Difference, quotient and percent take exactly two, in order.",
      },
    },
    required: ["operation", "values"],
  },
};
const count: ToolSpec = {
  name: "count_text",
  annotations: localHints,
  description:
    "Count words, lines and Unicode characters in a draft. Words are separated by whitespace.",
  parameters: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
};

export function localTools(skills: string[] = []) {
  const tools: ToolSpec[] = [];
  const enabled = localCapabilities(skills);
  if (enabled.calculate) tools.push(calculate);
  if (enabled.count) tools.push(count);
  return tools;
}

function compute(operation: unknown, values: unknown): string {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > 500 ||
    !values.every(Number.isFinite)
  )
    throw new FolderError("Provide 1 to 500 finite numbers.");
  const [a, b] = values;
  if (
    ["difference", "quotient", "percent"].includes(String(operation)) &&
    values.length !== 2
  )
    throw new FolderError("Provide exactly two numbers in order.");
  let n: number;
  switch (operation) {
    case "sum":
      n = values.reduce((x, y) => x + y);
      break;
    case "average":
      n = values.reduce((x, y) => x + y) / values.length;
      break;
    case "product":
      n = values.reduce((x, y) => x * y);
      break;
    case "difference":
      n = a - b;
      break;
    case "quotient":
      if (b === 0) throw new FolderError("Cannot divide by zero.");
      n = a / b;
      break;
    case "percent":
      n = (a / 100) * b;
      break;
    default:
      throw new FolderError("Choose a supported calculation.");
  }
  if (!Number.isFinite(n))
    throw new FolderError("The result is outside the supported range.");
  return String(n);
}

export function localCall(
  name: string,
  args: Record<string, unknown>,
): PlannedCall | undefined {
  if (name === calculate.name)
    return {
      label: "Checked a calculation",
      doing: "Calculating",
      run: async () => compute(args.operation, args.values),
    };
  if (name === count.name)
    return {
      label: "Counted words and characters",
      doing: "Counting words and characters",
      run: async () => {
        const text = args.text;
        if (typeof text !== "string" || text.length > 100000)
          throw new FolderError("Send up to 100,000 characters.");
        return JSON.stringify({
          words: text.match(/\S+/gu)?.length ?? 0,
          characters: Array.from(text).length,
          lines: text ? text.split(/\r\n?|\n/).length : 0,
        });
      },
    };
  return undefined;
}
