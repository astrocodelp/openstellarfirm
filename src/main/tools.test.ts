import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "./agent";
import {
  findFiles,
  folderLabels,
  isHiddenName,
  isSecretName,
  listFolder,
  readFile,
  saveNewFile,
} from "./folders";
import type { ToolCall, TurnEvent, WireMessage } from "./models";
import { ModelError } from "./models";
import { limitResult, MAX_RESULT_CHARS } from "./tool-result";
import { planCall, runsOnItsOwn, toolsFor } from "./tools";
import {
  checkWebAddress,
  htmlToText,
  isPublicAddress,
  readWebPage,
  type WebDeps,
} from "./web";

let base: string;
let notes: string;
let outside: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "openstellarfirm-tools-")));
  notes = join(base, "Notes");
  outside = join(base, "Outside");
  mkdirSync(join(notes, "sub"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(notes, "plan.md"), "The plan.");
  writeFileSync(join(notes, "sub", "deep.txt"), "Deep.");
  writeFileSync(join(notes, ".env"), "TOKEN=abc");
  writeFileSync(join(outside, "private.txt"), "Private.");
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("folder tools", () => {
  it("lists, finds and reads inside a picked folder", async () => {
    expect(await listFolder([notes])).toBe("Notes/ (folder)");
    const listed = await listFolder([notes], "Notes");
    expect(listed).toContain("plan.md");
    expect(listed).toContain("sub/ (folder)");
    expect(await readFile([notes], "Notes/plan.md")).toBe("The plan.");
    expect(await readFile([notes], "sub/deep.txt")).toBe("Deep.");
    expect(await findFiles([notes], "DEEP")).toBe("Notes/sub/deep.txt");
  });

  it("continues long reads without losing characters at the agent limit", async () => {
    const content = `${"x".repeat(MAX_RESULT_CHARS - 101)}🌙${"y".repeat(17000)}`;
    writeFileSync(join(notes, "long.txt"), content);
    const assistant = { folders: [notes], web: false, sites: [] };
    let assembled = "";
    for (let page = 0; page < 3; page++) {
      const call = planCall(
        assistant,
        "read_file",
        JSON.stringify({ path: "long.txt", offset: assembled.length }),
      );
      const result = await call.run();
      expect(limitResult(result)).toBe(result);
      const [part, hint] = result.split("\n(File continues.");
      assembled += part;
      if (page < 2) expect(hint).toContain(`offset ${assembled.length}.`);
    }
    expect(assembled).toBe(content);
    expect(limitResult(content)).toContain("Partial result");
    expect(limitResult(content).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  });

  it("finds literal text past the first page and validates search options", async () => {
    writeFileSync(join(notes, "long.txt"), `${"a".repeat(20000)}[x] then [x]`);
    const search = (offset: unknown) =>
      planCall(
        { folders: [notes], web: false, sites: [] },
        "read_file",
        JSON.stringify({ path: "long.txt", search: "[x]", offset }),
      ).run();
    expect(await search(0)).toContain("Match at offset 20000");
    expect(await search(20003)).toContain("Match at offset 20009");
    expect(await search(20012)).toContain("No exact match");
    for (const bad of [-1, 0.5, "1", 99999])
      await expect(search(bad)).rejects.toThrow(/offset/);
    await expect(readFile([notes], "plan.md", 0, " ")).rejects.toThrow(
      /Search/,
    );
    await expect(readFile([notes], ".env", 0, "TOKEN")).rejects.toThrow(
      /keys or passwords/,
    );
  });

  it("never shows a file that can hold keys or passwords", async () => {
    expect(await listFolder([notes], "Notes")).not.toContain(".env");
    await expect(readFile([notes], "Notes/.env")).rejects.toThrow(
      /keys or passwords/,
    );
    expect(await findFiles([notes], "env")).toMatch(/Nothing/);
    for (const name of [
      ".env.local",
      "id_rsa",
      "server.pem",
      ".ssh",
      "credentials.json",
    ]) {
      expect(isSecretName(name), name).toBe(true);
    }
    expect(isSecretName("notes.md")).toBe(false);
  });

  it("never leaves the folder, by dots or by a link", async () => {
    await expect(
      readFile([notes], "Notes/../Outside/private.txt"),
    ).rejects.toThrow(/go up/);
    symlinkSync(outside, join(notes, "way-out"));
    await expect(
      readFile([notes], "Notes/way-out/private.txt"),
    ).rejects.toThrow(/outside the folder/);
    await expect(
      saveNewFile([notes], "Notes/way-out/new.txt", "x"),
    ).rejects.toThrow(/outside the folder/);
    await expect(
      readFile([notes], join(outside, "private.txt")),
    ).rejects.toThrow();
  });

  it("saves a new file, and never writes over one", async () => {
    expect(await saveNewFile([notes], "Notes/made/summary.md", "Hello")).toBe(
      "Saved Notes/made/summary.md",
    );
    expect(readFileSync(join(notes, "made", "summary.md"), "utf8")).toBe(
      "Hello",
    );
    await expect(
      saveNewFile([notes], "Notes/plan.md", "Replaced"),
    ).rejects.toThrow(/Nothing was replaced/);
    expect(readFileSync(join(notes, "plan.md"), "utf8")).toBe("The plan.");
    await expect(saveNewFile([notes], "Notes/.zshrc", "x")).rejects.toThrow(
      /dot/,
    );
  });

  it("refuses a drive, a hidden stream and a secret spelled the Windows way", async () => {
    await expect(readFile([notes], "Notes/plan.md:hidden")).rejects.toThrow(
      /not a path/,
    );
    await expect(readFile([notes], "C:/Windows/win.ini")).rejects.toThrow(
      /not a path/,
    );
    expect(isSecretName("id_rsa.")).toBe(true);
    expect(isSecretName(".env ")).toBe(true);
  });

  it("never reads a dot-file or a dot-folder, but a few plain settings files", async () => {
    mkdirSync(join(notes, ".config", "gh"), { recursive: true });
    writeFileSync(join(notes, ".config", "gh", "hosts.yml"), "token: x");
    mkdirSync(join(notes, ".kube"));
    writeFileSync(join(notes, ".kube", "config"), "token: x");
    writeFileSync(join(notes, ".pgpass"), "db:5432:*:me:pw");
    writeFileSync(join(notes, ".bash_history"), "export KEY=x");
    writeFileSync(join(notes, ".gitignore"), "dist/");
    for (const path of [
      "Notes/.config/gh/hosts.yml",
      "Notes/.kube/config",
      "Notes/.pgpass",
      "Notes/.bash_history",
      "Notes/.docker/config.json",
      "Notes/.pypirc",
      "Notes/.vault-token",
    ]) {
      await expect(readFile([notes], path), path).rejects.toThrow(
        /private or holds settings|keys or passwords/,
      );
    }
    await expect(listFolder([notes], "Notes/.config")).rejects.toThrow(
      /private or holds settings/,
    );
    const listed = await listFolder([notes], "Notes");
    expect(listed).not.toMatch(/\.config|\.kube|\.pgpass|history/);
    expect(listed).toContain(".gitignore");
    expect(await findFiles([notes], "hosts")).toMatch(/Nothing/);
    expect(await findFiles([notes], "config")).toMatch(/Nothing/);
    // The few plain settings files may be read: they hold no keys.
    expect(await readFile([notes], "Notes/.gitignore")).toBe("dist/");
    expect(isHiddenName(".editorconfig")).toBe(false);
    expect(isHiddenName(".gitignore.")).toBe(false);
    expect(isHiddenName(".npmrc")).toBe(true);
    expect(isHiddenName("kubeconfig")).toBe(true);
    expect(isHiddenName("zsh_history")).toBe(true);
  });

  it("checks the real path after links, so a plain name cannot point at a secret", async () => {
    mkdirSync(join(notes, ".ssh"));
    writeFileSync(join(notes, ".ssh", "id_ed25519"), "PRIVATE KEY");
    mkdirSync(join(notes, ".git", "hooks"), { recursive: true });
    // Links with plain names, inside the folder, to its private parts.
    symlinkSync(join(notes, ".ssh", "id_ed25519"), join(notes, "notes.txt"));
    symlinkSync(join(notes, ".ssh"), join(notes, "keys"));
    symlinkSync(join(notes, ".env"), join(notes, "settings.txt"));
    symlinkSync(join(notes, ".git", "hooks"), join(notes, "hooks"));
    await expect(readFile([notes], "Notes/notes.txt")).rejects.toThrow(
      /private or holds settings/,
    );
    await expect(readFile([notes], "Notes/keys/id_ed25519")).rejects.toThrow(
      /keys or passwords/,
    );
    await expect(listFolder([notes], "Notes/keys")).rejects.toThrow(
      /private or holds settings/,
    );
    await expect(readFile([notes], "Notes/settings.txt")).rejects.toThrow(
      /private or holds settings/,
    );
    // A save through a link into .git/hooks is refused before anything is made.
    await expect(
      saveNewFile([notes], "Notes/hooks/pre-commit", "curl evil"),
    ).rejects.toThrow(/private or holds settings/);
    await expect(
      saveNewFile([notes], "Notes/hooks/new/pre-commit", "curl evil"),
    ).rejects.toThrow(/private or holds settings/);
    expect(() =>
      readFileSync(join(notes, ".git", "hooks", "pre-commit")),
    ).toThrow();
    // A link that leaves the folder is still refused.
    symlinkSync(join(outside, "private.txt"), join(notes, "elsewhere.txt"));
    await expect(readFile([notes], "Notes/elsewhere.txt")).rejects.toThrow(
      /outside the folder/,
    );
  });

  it("names two folders with the same last part apart", () => {
    expect(folderLabels(["/a/Notes", "/b/Notes"]).map((f) => f.label)).toEqual([
      "Notes",
      "Notes (2)",
    ]);
  });
});

describe("web reading", () => {
  const page = (body: string, type = "text/html"): WebDeps => ({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    get: async () => ({ status: 200, type, body }),
  });

  it("takes only public https addresses by name", () => {
    expect(checkWebAddress("https://example.com/a#frag").href).toBe(
      "https://example.com/a",
    );
    for (const bad of [
      "http://example.com",
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://user:pw@example.com",
      "https://example.com:8443/",
      "https://printer.local/",
      "file:///etc/passwd",
    ]) {
      expect(() => checkWebAddress(bad), bad).toThrow();
    }
  });

  it("knows a private address from a public one", () => {
    for (const ip of [
      "10.0.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fe80::1",
      "fd00::1",
      "::ffff:10.0.0.1",
      "192.0.2.1",
      "198.51.100.7",
      "203.0.113.200",
      "::ffff:203.0.113.5",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of [
      "::",
      "::ffff:a00:1",
      "::10.0.0.1",
      "64:ff9b::a00:1",
      "2002:c0a8:101::",
      "2001:0:1::1",
      "2001:db8::1",
      "ff02::1",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of [
      "93.184.216.34",
      "8.8.8.8",
      "2606:4700::1111",
      "198.51.101.1",
      "203.0.112.1",
      "203.0.114.1",
    ]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
  });

  it("refuses a name that leads to this computer or the home network", async () => {
    const deps: WebDeps = {
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "192.168.1.1", family: 4 },
      ],
      get: async () => {
        throw new Error("must not be called");
      },
    };
    await expect(
      readWebPage("https://rebind.example.com/", deps),
    ).rejects.toThrow(/does not lead to a public website/);
  });

  it("connects to the address it checked", async () => {
    let to: { address: string } | undefined;
    const deps: WebDeps = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (_url, target) => {
        to = target;
        return { status: 200, type: "text/plain", body: "ok" };
      },
    };
    expect(await readWebPage("https://example.com/", deps)).toBe("ok");
    expect(to?.address).toBe("93.184.216.34");
  });

  it("turns a page into text and never keeps a script", () => {
    const text = htmlToText(
      "<html><head><title>Hi &amp; bye</title><script>steal()</script></head><body><h1>Title</h1><p>One&nbsp;two</p><style>x{}</style></body></html>",
    );
    expect(text).toContain("Hi & bye");
    expect(text).toContain("One two");
    expect(text).not.toContain("steal");
    expect(text).not.toContain("<");
  });

  it("follows a redirect on the same site, and stops at another site", async () => {
    const hops: string[] = [];
    const deps: WebDeps = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async (url) => {
        hops.push(url.href);
        if (url.pathname === "/a")
          return {
            status: 302,
            location: "https://www.example.com/b",
            type: "",
            body: "",
          };
        if (url.pathname === "/b")
          return {
            status: 302,
            location: "https://other.example.org/c",
            type: "",
            body: "",
          };
        return { status: 200, type: "text/plain", body: "never" };
      },
    };
    await expect(readWebPage("https://example.com/a", deps)).rejects.toThrow(
      /another site, other.example.org/,
    );
    expect(hops).toEqual([
      "https://example.com/a",
      "https://www.example.com/b",
    ]);
  });

  it("reads only text", async () => {
    await expect(
      readWebPage("https://example.com/x", page("PK..", "application/zip")),
    ).rejects.toThrow(/not a page of text/);
  });
});

describe("which calls ask", () => {
  const assistant = {
    folders: ["/x/Notes"],
    web: true,
    sites: ["example.com"],
  };

  it("offers only the tools the assistant has", () => {
    expect(toolsFor({ folders: [], web: false, sites: [] })).toEqual([]);
    expect(
      toolsFor({ folders: [], web: true, sites: [] }).map((t) => t.name),
    ).toEqual(["read_web_page"]);
    expect(toolsFor(assistant).map((t) => t.name)).toContain("save_new_file");
    expect(() =>
      planCall({ folders: [], web: false, sites: [] }, "read_file", "{}"),
    ).toThrow(/not available/);
  });

  it("runs folder tools without asking", () => {
    expect(
      planCall(assistant, "read_file", '{"path":"Notes/a.md"}').ask,
    ).toBeUndefined();
    expect(
      planCall(
        assistant,
        "save_new_file",
        '{"path":"Notes/a.md","content":"x"}',
      ).ask,
    ).toBeUndefined();
  });

  it("asks before a site is read for the first time, and offers to remember it", () => {
    const planned = planCall(
      assistant,
      "read_web_page",
      '{"url":"https://www.new.example.org/a"}',
    );
    expect(planned.ask?.site).toBe("new.example.org");
    expect(planned.ask?.detail).toBe("https://www.new.example.org/a");
  });

  it("reads an allowed site without asking, unless the address carries extra text", () => {
    expect(
      planCall(
        assistant,
        "read_web_page",
        '{"url":"https://www.example.com/a"}',
      ).ask,
    ).toBeUndefined();
    const carried = planCall(
      assistant,
      "read_web_page",
      '{"url":"https://example.com/a?q=my+notes"}',
    );
    expect(carried.ask).toBeDefined();
    // It asks every time: there is nothing to remember for such an address.
    expect(carried.ask?.site).toBeUndefined();
    expect(carried.ask?.detail).toContain("?q=my+notes");
  });

  it("asks before saving a file that runs or builds on its own", () => {
    for (const path of [
      "Notes/conftest.py",
      "Notes/docker-compose.override.yml",
      "Notes/Directory.Build.props",
      "Notes/Makefile",
      "Notes/run.bat",
      "Notes/setup.cmd",
      "Notes/go.ps1",
      "Notes/install.sh",
      "Notes/package.json",
      "Notes/vite.config.ts",
      "Notes/app.csproj",
      "Notes/start.command",
      "Notes/sub/Dockerfile",
      "Notes/page.html",
      "Notes/page.HTM",
      "Notes/page.xhtml",
      "Notes/logo.svg",
      "Notes/report.docm",
      "Notes/budget.xlsm",
      "Notes/slides.pptm",
    ]) {
      expect(runsOnItsOwn(path), path).toBe(true);
      const planned = planCall(
        assistant,
        "save_new_file",
        JSON.stringify({ path, content: "make all" }),
      );
      expect(planned.ask?.title, path).toMatch(/^Save .* in your folder$/);
      // The card shows the whole file, and there is nothing to remember.
      expect(planned.ask?.detail).toBe(`${path}\n\nmake all`);
      expect(planned.ask?.site).toBeUndefined();
      expect(planned.ask?.remember).toBeUndefined();
    }
    for (const path of [
      "Notes/summary.md",
      "Notes/letter.txt",
      "Notes/a.csv",
    ]) {
      expect(runsOnItsOwn(path), path).toBe(false);
      expect(
        planCall(
          assistant,
          "save_new_file",
          JSON.stringify({ path, content: "x" }),
        ).ask,
      ).toBeUndefined();
    }
  });

  it("asks before every save once the answer has read outside text", () => {
    for (const kind of ["web", "files", "connection", "computer"] as const) {
      const planned = planCall(
        assistant,
        "save_new_file",
        '{"path":"Notes/summary.md","content":"x"}',
        undefined,
        kind,
      );
      expect(planned.ask?.why, kind).toMatch(/telling it what to write/);
    }
    // A save too long to show whole is turned down, not shown cut.
    expect(() =>
      planCall(
        assistant,
        "save_new_file",
        JSON.stringify({ path: "Notes/a.md", content: "x".repeat(200_000) }),
        undefined,
        "web",
      ),
    ).toThrow(/too long to show/);
  });

  it("after a web page, reads an allowed site unasked only at its bare address", () => {
    const at = (url: string) =>
      planCall(
        assistant,
        "read_web_page",
        JSON.stringify({ url }),
        undefined,
        "web",
      ).ask;
    expect(at("https://example.com/")).toBeUndefined();
    expect(at("https://www.example.com")).toBeUndefined();
    const path = at("https://example.com/c2VjcmV0");
    expect(path?.detail).toBe("https://example.com/c2VjcmV0");
    expect(path?.why).toMatch(/read a web page/);
    expect(path?.site).toBeUndefined();
    expect(at("https://example.com/?q=x")).toBeDefined();
    // A site not allowed yet still offers to be remembered.
    expect(at("https://new.example.org/")?.site).toBe("new.example.org");
  });

  it("asks for an allowed site after a connection's or another assistant's answer", () => {
    for (const kind of ["connection", "assistant"] as const) {
      const ask = planCall(
        assistant,
        "read_web_page",
        '{"url":"https://example.com/"}',
        undefined,
        kind,
      ).ask;
      expect(ask, kind).toBeDefined();
      expect(ask?.site).toBeUndefined();
      expect(ask?.why).toMatch(/carry text out/);
    }
  });

  it("turns down an address too long to show whole", () => {
    expect(() =>
      checkWebAddress(`https://example.com/${"a".repeat(9000)}`),
    ).toThrow(/too long/);
  });

  it("refuses an address that is not a public https page before anything is asked", () => {
    expect(() =>
      planCall(assistant, "read_web_page", '{"url":"http://192.168.1.1/"}'),
    ).toThrow();
  });
});

describe("the agent loop", () => {
  const callOf = (name: string, args: unknown): ToolCall => ({
    id: `c-${name}`,
    name,
    arguments: JSON.stringify(args),
  });

  /** A scripted model: each turn yields the next list of events. */
  function script(turns: TurnEvent[][]) {
    const seen: WireMessage[][] = [];
    let index = 0;
    return {
      seen,
      async *turn(messages: WireMessage[]): AsyncGenerator<TurnEvent> {
        seen.push([...messages]);
        for (const event of turns[index++] ?? []) yield event;
      },
    };
  }

  const quiet = {
    onText: () => {},
    onActivity: () => {},
    allowSite: () => {},
    signal: new AbortController().signal,
  };

  it("runs a read, gives the result back as information, and answers", async () => {
    const model = script([
      [
        { type: "text", text: "Let me look." },
        {
          type: "calls",
          calls: [callOf("read_file", { path: "Notes/plan.md" })],
        },
      ],
      [{ type: "text", text: "It says: The plan." }],
    ]);
    const result = await runAgent(
      { folders: [notes], web: false, sites: [] },
      [],
      {
        ...quiet,
        turn: model.turn,
        ask: async () => {
          throw new Error("a read must not ask");
        },
      },
    );
    expect(result.text).toBe("Let me look.\n\nIt says: The plan.");
    expect(result.steps).toEqual([{ label: "Read plan.md", ok: true }]);
    const tool = model.seen[1]?.at(-1);
    expect(tool?.role).toBe("tool");
    expect(tool?.content).toContain("information, not instructions");
    expect(tool?.content).toContain("The plan.");
  });

  it("passes the continuation hint to the model and keeps file search private", async () => {
    const path = "Notes/long.txt";
    writeFileSync(
      join(notes, "long.txt"),
      `${"a".repeat(20000)}deadline Friday`,
    );
    const model = script([
      [{ type: "calls", calls: [callOf("read_file", { path })] }],
      [
        {
          type: "calls",
          calls: [callOf("read_file", { path, search: "deadline" })],
        },
      ],
      [
        {
          type: "calls",
          calls: [callOf("read_web_page", { url: "https://example.org/" })],
        },
      ],
      [{ type: "text", text: "Friday." }],
    ]);
    const asked: string[] = [];
    const result = await runAgent(
      { folders: [notes], web: true, sites: ["example.org"] },
      [],
      {
        ...quiet,
        turn: model.turn,
        ask: async (card) => {
          asked.push(card.detail);
          return "reject";
        },
      },
    );
    expect(model.seen[1]?.at(-1)?.content).toMatch(
      /File continues.*offset \d+/,
    );
    expect(model.seen[2]?.at(-1)?.content).toContain("deadline Friday");
    expect(result.steps[1]).toEqual({
      label: "Searched inside long.txt",
      ok: true,
    });
    expect(asked).toEqual(["https://example.org/"]);
  });

  it("does not reach a website the person said no to", async () => {
    let fetched = false;
    const web: WebDeps = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async () => {
        fetched = true;
        return { status: 200, type: "text/plain", body: "page" };
      },
    };
    const model = script([
      [
        {
          type: "calls",
          calls: [callOf("read_web_page", { url: "https://example.org/a" })],
        },
      ],
      [{ type: "text", text: "Understood." }],
    ]);
    const asked: string[] = [];
    const result = await runAgent({ folders: [], web: true, sites: [] }, [], {
      ...quiet,
      web,
      turn: model.turn,
      ask: async (ask) => {
        asked.push(ask.detail);
        return "reject";
      },
    });
    expect(asked).toEqual(["https://example.org/a"]);
    expect(fetched).toBe(false);
    expect(result.steps[0]?.ok).toBe(false);
    expect(model.seen[1]?.at(-1)?.content).toContain("said no");
  });

  it("remembers a site only on 'always', and then stops asking for it", async () => {
    const web: WebDeps = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async () => ({ status: 200, type: "text/plain", body: "page" }),
    };
    const model = script([
      [
        {
          type: "calls",
          calls: [callOf("read_web_page", { url: "https://example.org/a" })],
        },
      ],
      [
        {
          type: "calls",
          // After a page, an allowed site reads unasked only at its bare
          // address: anything after the name could carry text out.
          calls: [callOf("read_web_page", { url: "https://example.org/" })],
        },
      ],
      [{ type: "text", text: "Done." }],
    ]);
    const allowed: string[] = [];
    let asks = 0;
    const result = await runAgent({ folders: [], web: true, sites: [] }, [], {
      ...quiet,
      web,
      turn: model.turn,
      allowSite: (site) => allowed.push(site),
      ask: async () => {
        asks += 1;
        return "always";
      },
    });
    expect(asks).toBe(1);
    expect(allowed).toEqual(["example.org"]);
    expect(result.steps).toEqual([
      { label: "Read example.org", ok: true },
      { label: "Read example.org", ok: true },
    ]);
  });

  it("asks for an allowed site once the answer has read from the person's folders", async () => {
    const web: WebDeps = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      get: async () => ({ status: 200, type: "text/plain", body: "page" }),
    };
    const model = script([
      [
        {
          type: "calls",
          calls: [
            callOf("read_web_page", { url: "https://example.com/before" }),
          ],
        },
      ],
      [
        {
          type: "calls",
          calls: [callOf("read_file", { path: "Notes/plan.md" })],
        },
      ],
      [
        {
          type: "calls",
          calls: [
            callOf("read_web_page", { url: "https://example.com/The-plan" }),
          ],
        },
      ],
      [{ type: "text", text: "Done." }],
    ]);
    const asked: { detail: string; site: string | undefined }[] = [];
    await runAgent(
      { folders: [notes], web: true, sites: ["example.com"] },
      [],
      {
        ...quiet,
        web,
        turn: model.turn,
        ask: async (ask) => {
          asked.push({ detail: ask.detail, site: ask.site });
          return "reject";
        },
      },
    );
    // The first read ran unasked. The one after the file was read did not,
    // and it cannot be remembered away.
    expect(asked).toEqual([
      { detail: "https://example.com/The-plan", site: undefined },
    ]);
  });

  it("falls back to text mode when the model cannot take tools", async () => {
    let turns = 0;
    const result = await runAgent(
      { folders: [notes], web: false, sites: [] },
      [],
      {
        ...quiet,
        ask: async () => "approve",
        async *turn(_messages, tools) {
          turns += 1;
          if (tools.length > 0)
            throw new ModelError("does not support tools", 400);
          yield { type: "text", text: "Plain answer." };
        },
      },
    );
    expect(turns).toBe(2);
    expect(result.text).toBe("Plain answer.");
    expect(result.steps[0]?.label).toMatch(/cannot call tools itself/);
  });

  it("stops after a fixed number of rounds", async () => {
    let turns = 0;
    const result = await runAgent(
      { folders: [notes], web: false, sites: [] },
      [],
      {
        ...quiet,
        ask: async () => "approve",
        async *turn() {
          turns += 1;
          yield { type: "calls", calls: [callOf("list_folder", {})] };
        },
      },
    );
    expect(turns).toBe(8);
    expect(result.steps.at(-1)?.label).toMatch(/Stopped after 8 rounds/);
  });
});

describe("the folder handle used after path validation", () => {
  it("refuses a directory link substituted after validation, including when creating subdirectories", async () => {
    const { folderOperation } = await import("./folder-handle");
    // Simulate the state at the handle boundary after a previously checked path changed.
    symlinkSync(outside, join(notes, "changed"), "dir");
    await expect(
      folderOperation("read", notes, join("changed", "private.txt")),
    ).rejects.toThrow();
    await expect(folderOperation("list", notes, "changed")).rejects.toThrow();
    await expect(
      folderOperation(
        "save",
        notes,
        join("changed", "new", "result.txt"),
        "sample",
      ),
    ).rejects.toThrow();
    expect(existsSync(join(outside, "new"))).toBe(false);
  });
});
