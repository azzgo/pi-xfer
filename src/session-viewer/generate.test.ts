/**
 * generate.test.ts — the string logic around pi's export-html renderer.
 *
 * Nothing here imports pi or spawns a process: the exporter resolution and the
 * CLI fallback are both injected, so the suite stays hermetic on a machine with
 * no pi install at all.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  generateSnapshot,
  injectPatches,
  sessionIdFromJsonl,
  type ExporterOptions,
  type SessionExporter,
} from "./generate.ts";

const FIXTURE_HTML = "<!doctype html><html><head><title>session</title></head><body><div id=\"entry-m1\">hi</div></body></html>";

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function workspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-session-view-generate-"));
  tmpDirs.push(dir);
  return dir;
}

function sessionJsonl(id: string): string {
  return [`{"type":"session","id":"${id}","cwd":"/tmp"}\n`, `{"type":"message","id":"m1","parentId":null}\n`].join("");
}

function writeSession(dir: string, id: string): string {
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, sessionJsonl(id), "utf8");
  return file;
}

describe("sessionIdFromJsonl", () => {
  it("returns the session header id", () => {
    assert.equal(sessionIdFromJsonl(sessionJsonl("0193-abc")), "0193-abc");
  });

  it("skips blank and malformed lines before the header", () => {
    assert.equal(sessionIdFromJsonl(`\n\nnot json\n{"type":"message","id":"m1"}\n{"type":"session","id":"xyz"}\n`), "xyz");
  });

  it("returns an empty string when no header is present", () => {
    assert.equal(sessionIdFromJsonl(`{"type":"message","id":"m1"}`), "");
    assert.equal(sessionIdFromJsonl(""), "");
  });

  it("ignores a header-shaped row without a usable id", () => {
    assert.equal(sessionIdFromJsonl(`{"type":"session","id":""}`), "");
  });
});

describe("injectPatches", () => {
  it("puts the theme tweak before </head> when no mermaid block exists", () => {
    const out = injectPatches(FIXTURE_HTML, "sess-1");
    const head = out.indexOf("</head>");
    const theme = out.indexOf("--toolPendingBg");
    assert.ok(theme > 0 && theme < head);
    assert.ok(!out.includes("mermaid.initialize"), "no mermaid runtime without mermaid fences");
  });

  it("inlines the vendored mermaid runtime only when a mermaid block exists", () => {
    const withFence = injectPatches(FIXTURE_HTML.replace("</head>", '<pre><code class="language-mermaid">graph TD</code></pre></head>'), "sess-1");
    const head = withFence.indexOf("</head>");
    const theme = withFence.indexOf("--toolPendingBg");
    assert.ok(theme > 0 && theme < head);
    assert.ok(withFence.includes("mermaid.initialize({ startOnLoad: false, theme: 'neutral' })"));
    assert.ok(withFence.includes("setInterval"));
    assert.ok(withFence.includes("clearInterval"));
    assert.ok(!withFence.includes("cdn.jsdelivr.net"), "no CDN dependency — runtime is vendored");
    assert.ok(withFence.length > 3_000_000, "the vendored runtime is inlined");
  });

  it("puts the picker overlay before </body>", () => {
    const out = injectPatches(FIXTURE_HTML, "sess-1");
    const body = out.indexOf("</body>");
    const overlay = out.indexOf("type: 'annotation.submit'");
    assert.ok(overlay > 0 && overlay < body);
    assert.ok(out.includes(".xfs-hover"));
    assert.equal(out.includes("pick: ON"), false);
    assert.equal(out.includes("pick: OFF"), false);
    for (const fragment of ["#4f8cff", "#f59e0b", "2px solid #4f8cff", "#xfs-fab{position:fixed;top:24px;right:24px"]) {
      assert.ok(out.includes(fragment), fragment);
    }
  });

  it("embeds the sessionId as a JS string literal", () => {
    const out = injectPatches(FIXTURE_HTML, 'id"with"quotes');
    assert.ok(out.includes('var sessionId = "id\\"with\\"quotes";'));
    assert.equal(out.includes("__XFS_SESSION_ID__"), false);
  });

  it("does not let a sessionId break out of the script", () => {
    const out = injectPatches(FIXTURE_HTML, "x</script><script>alert(1)</script>");
    assert.equal(out.includes("<script>alert(1)"), false);
    assert.ok(out.includes("\\u003c/script"));
  });

  it("keeps the original markup intact", () => {
    const out = injectPatches(FIXTURE_HTML, "sess-1");
    assert.ok(out.includes('<div id="entry-m1">hi</div>'));
    assert.ok(out.startsWith("<!doctype html>"));
    assert.ok(out.endsWith("</html>"));
  });

  it("prepends when </head> is missing and appends when </body> is missing", () => {
    const out = injectPatches("<div>bare</div>", "sess-1");
    assert.ok(out.indexOf("--toolPendingBg") < out.indexOf("<div>bare</div>"));
    assert.ok(out.indexOf("annotation.submit") > out.indexOf("<div>bare</div>"));
  });
});

describe("generateSnapshot", () => {
  it("uses the module exporter and injects the patches", async () => {
    const dir = workspace();
    const sessionFile = writeSession(dir, "sess-module");
    const outputPath = path.join(dir, "out.html");
    const seen: ExporterOptions[] = [];
    const exporter: SessionExporter = async (_file, options) => {
      seen.push(options);
      fs.writeFileSync(options.outputPath, FIXTURE_HTML, "utf8");
      return FIXTURE_HTML;
    };

    const result = await generateSnapshot({ sessionFile, outputPath }, { resolveExporter: async () => exporter });

    assert.deepEqual(result, { outputPath });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.themeName, "light");
    const html = fs.readFileSync(outputPath, "utf8");
    assert.ok(html.includes("type: 'annotation.submit'"));
    assert.ok(html.includes('var sessionId = "sess-module";'));
    assert.ok(html.includes('<div id="entry-m1">hi</div>'));
  });

  it("passes an explicit themeName through", async () => {
    const dir = workspace();
    const sessionFile = writeSession(dir, "sess-theme");
    const outputPath = path.join(dir, "out.html");
    let theme = "";
    const exporter: SessionExporter = async (_file, options) => {
      theme = options.themeName;
      fs.writeFileSync(options.outputPath, FIXTURE_HTML, "utf8");
    };

    await generateSnapshot({ sessionFile, outputPath, themeName: "dark" }, { resolveExporter: async () => exporter });

    assert.equal(theme, "dark");
  });

  it("falls back to the CLI when no exporter resolves", async () => {
    const dir = workspace();
    const sessionFile = writeSession(dir, "sess-cli");
    const outputPath = path.join(dir, "out.html");
    const calls: string[] = [];

    await generateSnapshot(
      { sessionFile, outputPath },
      {
        resolveExporter: async () => undefined,
        exportViaCli: async (input, output) => {
          calls.push(`${input}->${output}`);
          fs.writeFileSync(output, FIXTURE_HTML, "utf8");
        },
      },
    );

    assert.deepEqual(calls, [`${sessionFile}->${outputPath}`]);
    assert.ok(fs.readFileSync(outputPath, "utf8").includes('var sessionId = "sess-cli";'));
  });

  it("falls back to the CLI when the exporter throws", async () => {
    const dir = workspace();
    const sessionFile = writeSession(dir, "sess-throw");
    const outputPath = path.join(dir, "out.html");
    let cliCalls = 0;
    const exporter: SessionExporter = async () => {
      throw new Error("pi moved the module");
    };

    await generateSnapshot(
      { sessionFile, outputPath },
      {
        resolveExporter: async () => exporter,
        exportViaCli: async (_input, output) => {
          cliCalls += 1;
          fs.writeFileSync(output, FIXTURE_HTML, "utf8");
        },
      },
    );

    assert.equal(cliCalls, 1);
    assert.ok(fs.readFileSync(outputPath, "utf8").includes("type: 'annotation.submit'"));
  });
});
