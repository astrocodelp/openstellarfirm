import { LIBRARY_SKILLS, type Skill } from "./skill-library";
import type { ModelInfo, PetColor, PetId, PresetId, Wire } from "./types";

/** A pet is one filled shape and two eyes, on a 48 by 48 canvas. */
export interface PetShape {
  id: PetId;
  name: string;
  d: string;
  eyeY: number;
  eyeLeft: number;
  eyeRight: number;
}

export const PETS: PetShape[] = [
  {
    id: "blip",
    name: "Blip",
    d: "M24 11a13 13 0 1 0 0 26a13 13 0 1 0 0-26zM22.5 2h3v7h-3zM22.5 39h3v7h-3z",
    eyeY: 23,
    eyeLeft: 19.5,
    eyeRight: 28.5,
  },
  {
    id: "glim",
    name: "Glim",
    d: "M24 3c2 11 6 15 17 21-11 4-15 8-17 21-2-13-6-17-17-21 11-6 15-10 17-21z",
    eyeY: 24,
    eyeLeft: 20.5,
    eyeRight: 27.5,
  },
  {
    id: "pop",
    name: "Pop",
    d: "M24 4l4.5 9.5L38 10l-3.5 9.5L43 24l-8.5 4.5L38 38l-9.5-3.5L24 44l-4.5-9.5L10 38l3.5-9.5L5 24l8.5-4.5L10 10l9.5 3.5z",
    eyeY: 23.5,
    eyeLeft: 20.5,
    eyeRight: 27.5,
  },
  {
    id: "puff",
    name: "Puff",
    d: "M6 28a9 9 0 1 0 18 0a9 9 0 1 0-18 0zM13 20a11 11 0 1 0 22 0a11 11 0 1 0-22 0zM24 28a9 9 0 1 0 18 0a9 9 0 1 0-18 0zM14 27v10h20V27z",
    eyeY: 25,
    eyeLeft: 20,
    eyeRight: 28,
  },
  {
    id: "tally",
    name: "Tally",
    d: "M12 22a12 12 0 1 1 24 0a12 12 0 1 1-24 0zM3 28c0-2.2 9.4-4 21-4s21 1.8 21 4-9.4 4-21 4-21-1.8-21-4z",
    eyeY: 19,
    eyeLeft: 20,
    eyeRight: 28,
  },
  {
    id: "drift",
    name: "Drift",
    d: "M10 24a14 14 0 0 1 28 0v4H10zM13 30h4v9h-4zM22 30h4v13h-4zM31 30h4v9h-4z",
    eyeY: 21,
    eyeLeft: 20,
    eyeRight: 28,
  },
];

export const COLORS: { id: PetColor; name: string; hex: string }[] = [
  { id: "lime", name: "Lime", hex: "#d9ff3f" },
  { id: "sky", name: "Sky", hex: "#7cc7ff" },
  { id: "nebula", name: "Nebula", hex: "#b79cff" },
  { id: "rose", name: "Rose", hex: "#ff9fb8" },
  { id: "moon", name: "Moon", hex: "#e8e4d8" },
];

/**
 * A skill is a line of guidance added to the assistant's instructions.
 * It is never a permission: it only says how to work with the tools the
 * person allowed. The first six are the general ones; the library adds the
 * ones the ready-made assistants use.
 */
export const SKILLS: Skill[] = [
  {
    id: "research",
    group: "general",
    description: "Say where each fact comes from, and when you are unsure.",
    name: "Research with sources",
    guidance:
      "When you state a fact, say where it comes from. If you are not sure, say so instead of guessing.",
  },
  {
    id: "write",
    group: "general",
    description: "Plain, short sentences, with one clear draft first.",
    name: "Write and edit",
    guidance:
      "Write in plain, short sentences. Offer one clear draft before any alternatives.",
  },
  {
    id: "summarise",
    group: "general",
    description: "Lead with the conclusion, then the points behind it.",
    name: "Summarise",
    guidance:
      "Summaries lead with the conclusion, then the few points that support it.",
  },
  {
    id: "translate",
    group: "general",
    description: "Keep the meaning, names and numbers when translating.",
    name: "Translate",
    guidance:
      "Translate meaning, not word by word, and keep names and numbers exactly as given.",
  },
  {
    id: "plan",
    group: "general",
    description: "Turn a goal into ordered steps and decisions.",
    name: "Plan and organise",
    guidance:
      "Turn a goal into ordered steps, and say which step needs the person's decision.",
  },
  {
    id: "code",
    group: "general",
    description: "Show code clearly and say what has not been run.",
    name: "Explain and write code",
    guidance:
      "Show code in fenced blocks, and say what you have not run or tested.",
  },
  ...LIBRARY_SKILLS,
];

/** The six headings the model choice is grouped under, in this order. */
export const PRESET_GROUPS = [
  { id: "local", name: "On this computer" },
  { id: "makers", name: "Model makers" },
  { id: "fast", name: "Fast inference" },
  { id: "routers", name: "Routers" },
  { id: "clouds", name: "Clouds" },
  { id: "own", name: "Your own address" },
] as const;
export type PresetGroup = (typeof PRESET_GROUPS)[number]["id"];

/** The header a key travels in. Decided here, never by the page. */
export type KeyHeader = "bearer" | "api-key";

/**
 * Where a preset's address comes from. "fixed" is pinned in code; "azure" and
 * "bedrock" are built from one checked part the person types; "own" is the
 * person's own address.
 */
export type AddressRule = "fixed" | "azure" | "bedrock" | "own" | "program";

/** The stand-in address a model that runs through a program on this computer has. */
export const CODEX_ADDRESS = "codex://chatgpt-plan";

export interface Preset {
  id: PresetId;
  name: string;
  group: PresetGroup;
  /** Empty when the address is built or typed. */
  baseUrl: string;
  address: AddressRule;
  /** How the service is spoken to. */
  wire: Wire;
  /** True when the model runs on this computer and needs no key. */
  local: boolean;
  /** True when saving needs a key. A gateway of your own may not. */
  needsKey: boolean;
  /** The header the key goes in. */
  header: KeyHeader;
  /** True when the service lists its models, so the person can pick one. */
  lists: boolean;
  /**
   * For a service with no list to ask: a few model ids its own documentation
   * names, offered as suggestions. Any other id can still be typed.
   */
  suggested?: ModelInfo[];
  /**
   * True when a call names a deployment the person made, not a model, so the
   * list (of models the account can deploy) may not hold the name to use.
   */
  deployments?: boolean;
  /**
   * True when the model cannot be offered tools: the app then asks for them
   * in writing, the way it does for any model that cannot call tools.
   */
  noTools?: boolean;
  /** A plain risk note shown under the source's form. */
  risk?: string;
  /** One plain line: where to get a key, and anything to know. */
  note: string;
}

const KEY = "Your own key, from your account there.";

function hosted(
  id: PresetId,
  name: string,
  group: PresetGroup,
  baseUrl: string,
  note: string,
  extra: Partial<Preset> = {},
): Preset {
  return {
    id,
    name,
    group,
    baseUrl,
    address: "fixed",
    wire: "openai",
    local: false,
    needsKey: true,
    header: "bearer",
    lists: false,
    note,
    ...extra,
  };
}

/** Most presets speak the OpenAI-compatible chat completions wire. */
export const PRESETS: Preset[] = [
  hosted(
    "ollama",
    "Ollama",
    "local",
    "http://localhost:11434/v1",
    "Runs on this computer, free, and nothing leaves it.",
    { local: true, needsKey: false, lists: true },
  ),
  hosted(
    "lmstudio",
    "LM Studio",
    "local",
    "http://localhost:1234/v1",
    "Runs on this computer, free, and nothing leaves it.",
    { local: true, needsKey: false, lists: true },
  ),
  hosted(
    "openai",
    "OpenAI",
    "makers",
    "https://api.openai.com/v1",
    "Your own key, from your OpenAI account.",
    { lists: true },
  ),
  hosted(
    "anthropic",
    "Anthropic (Claude)",
    "makers",
    "https://api.anthropic.com/v1",
    "Your own Anthropic key.",
    { wire: "anthropic", lists: true },
  ),
  hosted(
    "gemini",
    "Google (Gemini)",
    "makers",
    "https://generativelanguage.googleapis.com/v1beta",
    "Your own Google AI key.",
    { wire: "gemini", lists: true },
  ),
  hosted(
    "mistral",
    "Mistral",
    "makers",
    "https://api.mistral.ai/v1",
    "Your own key, from your Mistral account.",
    { lists: true },
  ),
  hosted(
    "xai",
    "xAI (Grok)",
    "makers",
    "https://api.x.ai/v1",
    "Your own key, from the xAI console.",
    { lists: true },
  ),
  hosted(
    "deepseek",
    "DeepSeek",
    "makers",
    "https://api.deepseek.com",
    "Your own key, from the DeepSeek platform.",
    { lists: true },
  ),
  // Model Studio's international address, which is its Singapore region. A key
  // works only in the region it was made in. Its documentation gives no model
  // list on this address, so a few names are suggested and any can be typed.
  hosted(
    "alibaba",
    "Alibaba Cloud (Qwen)",
    "makers",
    "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    "Your own Model Studio key, made in its Singapore (international) region.",
    {
      // The three Qwen models its models page leads with (read 2026-11-22).
      suggested: [
        { id: "qwen4-max" },
        { id: "qwen3.7-plus" },
        { id: "qwen3.8-flash" },
      ],
    },
  ),
  // OpenAI's own `codex` program, signed in on this computer with a ChatGPT
  // plan. No address and no key: the app runs the program and never reads its
  // sign-in. "default" leaves the model to Codex; the ids are examples only.
  hosted(
    "chatgpt-plan",
    "ChatGPT plan (Codex)",
    "makers",
    CODEX_ADDRESS,
    "Runs OpenAI's own Codex program on this computer, signed in with your ChatGPT plan.",
    {
      address: "program",
      wire: "codex-cli",
      needsKey: false,
      noTools: true,
      risk: "It runs on your own ChatGPT plan and OpenAI's limits for it. OpenAI's terms decide what is allowed, so read them before you rely on it.",
      suggested: [{ id: "default" }, { id: "gpt-5-codex" }, { id: "gpt-5" }],
    },
  ),
  hosted(
    "groq",
    "Groq",
    "fast",
    "https://api.groq.com/openai/v1",
    "Your own key, from the Groq console.",
    { lists: true },
  ),
  hosted("cerebras", "Cerebras", "fast", "https://api.cerebras.ai/v1", KEY, {
    lists: true,
  }),
  hosted(
    "nvidia",
    "NVIDIA",
    "fast",
    "https://integrate.api.nvidia.com/v1",
    "Your own key from build.nvidia.com.",
    { lists: true },
  ),
  hosted("together", "Together AI", "fast", "https://api.together.ai/v1", KEY, {
    lists: true,
  }),
  hosted(
    "huggingface",
    "Hugging Face",
    "fast",
    "https://router.huggingface.co/v1",
    "Inference Providers, with a token that may call them.",
    { lists: true },
  ),
  hosted(
    "openrouter",
    "OpenRouter",
    "routers",
    "https://openrouter.ai/api/v1",
    KEY,
    { lists: true },
  ),
  hosted(
    "requesty",
    "Requesty",
    "routers",
    "https://router.requesty.ai/v1",
    KEY,
    { lists: true },
  ),
  hosted(
    "requesty-eu",
    "Requesty (Europe)",
    "routers",
    "https://router.eu.requesty.ai/v1",
    "Your own key, and its models whose names end in @eu keep calls in Europe.",
    { lists: true },
  ),
  hosted(
    "vercel",
    "Vercel AI Gateway",
    "routers",
    "https://ai-gateway.vercel.sh/v1",
    "Your own AI Gateway key, with models named like anthropic/claude-opus-5.",
    { lists: true },
  ),
  // GET /v1/models "lists the catalog", with the key as a bearer token:
  // https://docs.llmapi.ai/api/v1/models.md (read 19 November 2026).
  hosted("llmapi", "LLM API", "routers", "https://api.llmapi.ai/v1", KEY, {
    lists: true,
  }),
  // GET /v1/models lists the models the key can call, ids only:
  // https://ironlane.ai/llms-full.txt (read 19 November 2026).
  hosted(
    "ironlane",
    "Ironlane",
    "routers",
    "https://api.ironlane.ai/v1",
    "Your own key, with models named like openai/gpt-4o-mini.",
    { lists: true },
  ),
  // GET https://api.orcarouter.ai/v1/models, bearer key: docs.orcarouter.ai,
  // API reference, Models, "List available models" (read 19 November 2026).
  hosted(
    "orcarouter",
    "OrcaRouter",
    "routers",
    "https://api.orcarouter.ai/v1",
    "Your own key, with models named like openai/gpt-4o-mini.",
    { lists: true },
  ),
  // The v1 API's GET {endpoint}/openai/v1/models (operation listModels, key
  // in api-key) lists the models the resource can use, not its deployments:
  // learn.microsoft.com/azure/foundry/openai/api-version-lifecycle and the v1
  // OpenAPI spec, azure-rest-api-specs specification/ai/data-plane/OpenAI.v1
  // (read 19 November 2026).
  hosted(
    "azure",
    "Azure OpenAI",
    "clouds",
    "",
    "Your resource's key and name; pick or type the deployment's model.",
    { address: "azure", header: "api-key", lists: true, deployments: true },
  ),
  // bedrock-runtime "doesn't implement the OpenAI-compatible GET /models
  // operation"; listing needs AWS-signed ListFoundationModels, which this app
  // does not do. The suggestions are ids from Bedrock's model cards for Chat
  // Completions on bedrock-runtime: docs.aws.amazon.com/bedrock/latest/
  // userguide/inference-chat-completions.html and model-card-*.html (read
  // 19 November 2026).
  hosted(
    "bedrock",
    "Amazon Bedrock",
    "clouds",
    "",
    "A Bedrock API key and the region it was made in.",
    {
      address: "bedrock",
      suggested: [
        { id: "openai.gpt-oss-120b-1:0", context: 128_000 },
        { id: "openai.gpt-oss-20b-1:0" },
        { id: "deepseek.v3.2", context: 164_000 },
        {
          id: "mistral.mistral-large-3-675b-instruct",
          context: 256_000,
          pictures: true,
        },
      ],
    },
  ),
  hosted(
    "litellm",
    "LiteLLM gateway",
    "own",
    "",
    "Your own LiteLLM gateway, https or http on this computer, with a key only if it asks.",
    { address: "own", needsKey: false, lists: true },
  ),
  hosted(
    "custom",
    "Your own endpoint",
    "own",
    "",
    "Any OpenAI-compatible address, with a key only if it asks for one.",
    { address: "own", needsKey: false, lists: true },
  ),
];

export function presetOf(id: PresetId): Preset {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error("That model source is not known.");
  return preset;
}

/** The header a saved source's key goes in; a source with no known preset uses Bearer. */
export function headerOf(id: string): KeyHeader {
  return PRESETS.find((p) => p.id === id)?.header ?? "bearer";
}
