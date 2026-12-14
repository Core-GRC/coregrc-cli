"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const {
  openBrowserArgs,
  bindCallbackServer,
  listenLoopback,
} = require("../src/auth");
const { parseModuleFlag, toolNameFromModuleCommand, readJsonArgs, usage, run } = require("../src/main");
const { DEFAULTS, resolveSessionUrls } = require("../src/config");
const {
  toolCallFailed,
  filterToolsByModule,
  printToolResult,
  printableToolPayload,
  mcpHeaders,
  buildInitializeParams,
  MCP_PROTOCOL_VERSION,
  resetMcpSession,
  ensureInitialized,
  prefixesFromTools,
  assertListedModuleTool,
  parseToolArgs,
  parseMcpHttpBody,
  isUnknownToolResult,
  plainToolDescription,
} = require("../src/mcp");

const OK_RESULT = { structuredContent: { success: true } };
const unknownToolResult = (name) => ({
  isError: true,
  structuredContent: { success: false, error: `Unknown tool: ${name}` },
});

describe("defaults", () => {
  it("uses cli.core-grc.com, not cloudfunctions.net", () => {
    assert.equal(DEFAULTS.mcpUrl, "https://cli.core-grc.com/mcpHttp");
    assert.equal(DEFAULTS.oauthUrl, "https://cli.core-grc.com/mcpOauthHttp");
    assert.equal(DEFAULTS.mcpUrl.includes("cloudfunctions.net"), false);
  });
});

describe("parseModuleFlag", () => {
  it("reads --module value and --module=", () => {
    assert.equal(parseModuleFlag(["--module", "tprm"]), "tprm");
    assert.equal(parseModuleFlag(["--module=consent"]), "consent");
    assert.equal(parseModuleFlag([]), "");
  });
});

describe("openBrowserArgs", () => {
  it("quotes the Windows start URL so query ampersands are not cmd separators", () => {
    const url = "https://app.core-grc.com/oauth/authorize?response_type=code&client_id=coregrc-cli";
    const win = openBrowserArgs("win32", url);
    assert.equal(win.cmd, "cmd");
    assert.deepEqual(win.args, ["/c", "start", "", `"${url}"`]);
    assert.equal(win.spawnOptions.windowsVerbatimArguments, true);
  });

  it("opens macOS and Linux with the raw URL", () => {
    const url = "https://app.core-grc.com/oauth/authorize?a=1&b=2";
    assert.deepEqual(openBrowserArgs("darwin", url).args, [url]);
    assert.deepEqual(openBrowserArgs("linux", url).args, [url]);
  });
});

describe("bindCallbackServer", () => {
  it("falls back when the first port is in use", async () => {
    const blocker = await listenLoopback(8788);
    try {
      const bound = await bindCallbackServer(8788, 8789);
      assert.equal(bound.port, 8789);
      bound.server.close();
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });
});

describe("authorize scope", () => {
  it("sends scope=core-grc on login and does not put an org slug in the URL", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src/auth.js"), "utf8");
    assert.match(src, /authorize\.searchParams\.set\("scope", "core-grc"\)/);
    assert.equal(src.includes('authorize.searchParams.set("org"'), false);
    assert.equal(src.includes("Usage: coregrc login --org"), false);
  });
});

describe("stored URL pinning", () => {
  it("uses stored mcp and oauth URLs unless the matching env var is set", () => {
    const creds = {
      mcpUrl: "https://stored.example/mcpHttp",
      oauthUrl: "https://stored.example/mcpOauthHttp",
    };
    const pinned = resolveSessionUrls(creds, {});
    assert.equal(pinned.mcpUrl, "https://stored.example/mcpHttp");
    assert.equal(pinned.oauthUrl, "https://stored.example/mcpOauthHttp");
    const overridden = resolveSessionUrls(creds, {
      COREGRC_MCP_URL: "https://env.example/mcpHttp",
      COREGRC_OAUTH_URL: "https://env.example/mcpOauthHttp",
    });
    assert.equal(overridden.mcpUrl, "https://env.example/mcpHttp");
    assert.equal(overridden.oauthUrl, "https://env.example/mcpOauthHttp");
  });
});

describe("module subcommands", () => {
  it("maps kebab-case and token actions onto MCP tool names", () => {
    assert.deepEqual(
      toolNameFromModuleCommand("tprm", ["list-entities", '{"entityType":"vendor"}']),
      { name: "tprm_list_entities", jsonArgs: '{"entityType":"vendor"}' }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("tprm", ["list", "entities", '{"entityType":"vendor"}']),
      { name: "tprm_list_entities", jsonArgs: '{"entityType":"vendor"}' }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("consent", ["list-websites"]),
      { name: "consent_list_websites", jsonArgs: undefined }
    );
    // Cookie consent set-up commands, hyphenated or as separate words, with nested JSON.
    assert.deepEqual(
      toolNameFromModuleCommand("consent", ["create-banner", '{"name":"Main","content":{"en":{"title":"Hi"}}}']),
      { name: "consent_create_banner", jsonArgs: '{"name":"Main","content":{"en":{"title":"Hi"}}}' }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("consent", ["create", "rule", "region", '{"ruleId":"r1"}']),
      { name: "consent_create_rule_region", jsonArgs: '{"ruleId":"r1"}' }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("policy", ["get", "policy", '{"id":"p1"}']),
      { name: "policy_get_policy", jsonArgs: '{"id":"p1"}' }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("tprm", ["dashboard"]),
      { name: "tprm_dashboard", jsonArgs: undefined }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("tprm", ["get-dashboard"]),
      { name: "tprm_get_dashboard", jsonArgs: undefined }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("tprm", ["risk-analytics"]),
      { name: "tprm_risk_analytics", jsonArgs: undefined }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("webaccess", ["list-websites"]),
      { name: "webaccess_list_websites", jsonArgs: undefined }
    );
    assert.deepEqual(
      toolNameFromModuleCommand("rights", ["get-stats"]),
      { name: "rights_get_stats", jsonArgs: undefined }
    );
  });
});

describe("tool isError", () => {
  it("treats MCP isError as a failed tool call", () => {
    assert.equal(toolCallFailed({ isError: true }), true);
    assert.equal(toolCallFailed({ isError: false, structuredContent: {} }), false);
    assert.equal(toolCallFailed({ structuredContent: { ok: true } }), false);
  });

  it("prints structuredContent and error text instead of the MCP envelope", () => {
    assert.deepEqual(
      printableToolPayload({ structuredContent: { ok: true }, content: [{ type: "text", text: "{\"ok\":true}" }] }),
      { ok: true }
    );
    assert.deepEqual(
      printableToolPayload({
        isError: true,
        structuredContent: { success: false, error: "Unknown tool: x" },
        content: [{ type: "text", text: "{\"success\":false}" }],
      }),
      { success: false, error: "Unknown tool: x" }
    );
  });

  it("prints text-only errors as the same JSON shape the README documents", () => {
    // The MCP SDK rejects bad arguments before the tool runs, with text only.
    assert.deepEqual(
      printableToolPayload({ isError: true, content: [{ type: "text", text: "Input validation error: entityType" }] }),
      { success: false, error: "Input validation error: entityType" }
    );
    assert.deepEqual(
      printableToolPayload({ isError: true, content: [{ type: "text", text: "{\"success\":false,\"error\":\"Not allowed\"}" }] }),
      { success: false, error: "Not allowed" }
    );
    assert.deepEqual(printableToolPayload({ isError: true, content: [] }), { success: false, error: "Request failed" });
    const lines = [];
    const originalLog = console.log;
    const previous = process.exitCode;
    console.log = (line) => lines.push(line);
    try {
      printToolResult({ isError: true, content: [{ type: "text", text: "Input validation error" }] });
      assert.deepEqual(JSON.parse(lines[0]), { success: false, error: "Input validation error" });
      assert.equal(process.exitCode, 1);
    } finally {
      console.log = originalLog;
      process.exitCode = previous;
    }
  });
});

describe("MCP HTTP body", () => {
  it("parses JSON and Streamable HTTP SSE message events", () => {
    assert.deepEqual(parseMcpHttpBody('{"result":{"ok":true}}'), { result: { ok: true } });
    assert.deepEqual(
      parseMcpHttpBody('event: message\ndata: {"result":{"protocolVersion":"2025-03-26"}}\n\n'),
      { result: { protocolVersion: "2025-03-26" } }
    );
  });
});

describe("tools --module filter", () => {
  it("keeps tools whose names start with the module prefix", () => {
    const tools = [
      { name: "coregrc_whoami" },
      { name: "tprm_list_entities" },
      { name: "consent_list_websites" },
    ];
    assert.deepEqual(
      filterToolsByModule(tools, "tprm").map((tool) => tool.name),
      ["tprm_list_entities"]
    );
  });
});

describe("help copy", () => {
  it("brands the CLI as Core GRC and uses singular entityType examples", () => {
    const text = usage();
    assert.match(text, /coregrc — Core GRC CLI/);
    assert.match(text, /coregrc login/);
    assert.equal(text.includes("coregrc login --org"), false);
    assert.equal(text.includes("TPRM CLI"), false);
    assert.match(text, /entityType":"vendor"/);
    assert.equal(text.includes('"vendors"'), false);
    assert.match(text, /prefixes from tools\/list/);
    assert.match(text, /coregrc tprm dashboard/);
    assert.match(text, /coregrc webaccess list-websites/);
    assert.match(text, /coregrc rights get-stats/);
    assert.match(text, /policy delete policy/);
    assert.match(text, /confirm:true/);
  });
});

describe("live tools/list module discovery", () => {
  it("derives prefixes from listed tool names", () => {
    const tools = [
      { name: "coregrc_whoami" },
      { name: "tprm_list_entities" },
      { name: "consent_list_websites" },
      { name: "policy_get_policy" },
    ];
    assert.deepEqual([...prefixesFromTools(tools)].sort(), ["consent", "coregrc", "policy", "tprm"]);
  });

  it("calls a later pack without a CLI allowlist edit or a tools/list fetch", async () => {
    let called = null;
    let printed = null;
    await run(["rights", "list-requests"], {
      fetchToolList: async () => {
        throw new Error("should not fetch tools/list for a known tool");
      },
      callTool: async (name, jsonArgs) => {
        called = { name, jsonArgs };
        return OK_RESULT;
      },
      printToolResult: (result) => {
        printed = result;
      },
    });
    assert.deepEqual(called, { name: "rights_list_requests", jsonArgs: undefined });
    assert.equal(printed, OK_RESULT);
  });

  it("explains an unknown module prefix from the live list", async () => {
    await assert.rejects(
      () => run(["consent", "list-websites"], {
        fetchToolList: async () => [{ name: "tprm_list_entities" }],
        callTool: async (name) => unknownToolResult(name),
        printToolResult: () => {
          throw new Error("should not print");
        },
      }),
      /Unknown command: consent/
    );
  });

  it("prints a tool error that is not about the name without fetching tools/list", async () => {
    const failure = { isError: true, structuredContent: { success: false, error: "entityType is required" } };
    let printed = null;
    await run(["tprm", "list-entities"], {
      fetchToolList: async () => {
        throw new Error("should not fetch tools/list");
      },
      callTool: async () => failure,
      printToolResult: (result) => {
        printed = result;
      },
    });
    assert.equal(printed, failure);
  });

  it("rejects a tool missing from the live list", () => {
    assert.throws(
      () => assertListedModuleTool("tprm", "tprm_delete_entity", [{ name: "tprm_list_entities" }]),
      /Unknown tool: tprm_delete_entity/
    );
  });
});

describe("parseToolArgs", () => {
  it("requires a JSON object and explains invalid JSON", () => {
    assert.deepEqual(parseToolArgs(), {});
    assert.deepEqual(parseToolArgs('{"entityType":"vendor"}'), { entityType: "vendor" });
    assert.throws(() => parseToolArgs("{"), /Invalid JSON arguments/);
    assert.throws(() => parseToolArgs("[1]"), /JSON object/);
  });
});

describe("tool isError exit", () => {
  it("sets process.exitCode when printToolResult sees isError", () => {
    const previous = process.exitCode;
    const originalLog = console.log;
    console.log = () => {};
    try {
      process.exitCode = 0;
      printToolResult({ isError: true, content: [] });
      assert.equal(process.exitCode, 1);
    } finally {
      console.log = originalLog;
      process.exitCode = previous;
    }
  });
});

describe("MCP initialize", () => {
  it("sends initialize, notifications/initialized, and MCP-Protocol-Version", async () => {
    resetMcpSession();
    const calls = [];
    const originalFetch = global.fetch;
    global.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body, headers: options.headers });
      if (body.method === "notifications/initialized") {
        return { status: 202, ok: true, text: async () => "" };
      }
      return {
        status: 200,
        ok: true,
        text: async () => JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: MCP_PROTOCOL_VERSION } }),
      };
    };
    try {
      assert.equal(mcpHeaders("tok")["MCP-Protocol-Version"], MCP_PROTOCOL_VERSION);
      assert.equal(buildInitializeParams().protocolVersion, MCP_PROTOCOL_VERSION);
      await ensureInitialized({ mcpUrl: "https://example.test/mcpHttp" }, { access_token: "tok" });
      await ensureInitialized({ mcpUrl: "https://example.test/mcpHttp" }, { access_token: "tok" });
      assert.equal(calls.length, 2);
      assert.equal(calls[0].body.method, "initialize");
      assert.equal(calls[0].headers["MCP-Protocol-Version"], MCP_PROTOCOL_VERSION);
      assert.equal(calls[1].body.method, "notifications/initialized");
      assert.equal(Object.prototype.hasOwnProperty.call(calls[1].body, "id"), false);
    } finally {
      global.fetch = originalFetch;
      resetMcpSession();
    }
  });
});

describe("token and 401 handling", () => {
  const os = require("os");
  const mcp = require("../src/mcp");

  it("reports a non-JSON token response by HTTP status", async () => {
    const res = { status: 502, text: async () => "<html>Bad Gateway</html>" };
    const json = await mcp.readJsonResponse(res);
    assert.match(json.error_description, /HTTP 502/);
  });

  it("refreshes once and retries when the server answers 401", async () => {
    mcp.resetMcpSession();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "coregrc-test-"));
    const credsPath = path.join(dir, "credentials.json");
    fs.writeFileSync(credsPath, JSON.stringify({
      access_token: "stale",
      refresh_token: "refresh-1",
      expires_in: 86400,
      obtainedAt: new Date().toISOString(),
      mcpUrl: "https://example.test/mcpHttp",
      oauthUrl: "https://example.test/mcpOauthHttp",
    }));
    const previousEnv = process.env.COREGRC_CREDENTIALS;
    process.env.COREGRC_CREDENTIALS = credsPath;
    const originalFetch = global.fetch;
    const seen = [];
    global.fetch = async (url, options) => {
      if (String(url).endsWith("/token")) {
        seen.push("token");
        return {
          status: 200,
          ok: true,
          text: async () => JSON.stringify({ access_token: "fresh", refresh_token: "refresh-2", expires_in: 86400 }),
        };
      }
      const body = JSON.parse(options.body);
      const token = options.headers.Authorization.replace("Bearer ", "");
      seen.push(`${body.method}:${token}`);
      if (token === "stale") {
        return { status: 401, ok: false, text: async () => JSON.stringify({ error: "invalid_token", error_description: "access token expired; use refresh_token" }) };
      }
      if (body.method === "notifications/initialized") return { status: 202, ok: true, text: async () => "" };
      return { status: 200, ok: true, text: async () => JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [] } }) };
    };
    try {
      const result = await mcp.mcpRpc("tools/list", {});
      assert.deepEqual(result, { tools: [] });
      assert.deepEqual(seen, ["initialize:stale", "token", "initialize:fresh", "notifications/initialized:fresh", "tools/list:fresh"]);
      assert.equal(JSON.parse(fs.readFileSync(credsPath, "utf8")).refresh_token, "refresh-2");
    } finally {
      global.fetch = originalFetch;
      if (previousEnv === undefined) delete process.env.COREGRC_CREDENTIALS;
      else process.env.COREGRC_CREDENTIALS = previousEnv;
      fs.rmSync(dir, { recursive: true, force: true });
      mcp.resetMcpSession();
    }
  });
});

describe("aliases and version", () => {
  it("passes an alias such as tprm dashboard to the server to resolve", async () => {
    let called = null;
    await run(["tprm", "dashboard"], {
      fetchToolList: async () => {
        throw new Error("should not fetch tools/list");
      },
      callTool: async (name, jsonArgs) => {
        called = { name, jsonArgs };
        return OK_RESULT;
      },
      printToolResult: () => {},
    });
    assert.deepEqual(called, { name: "tprm_dashboard", jsonArgs: undefined });
  });

  it("still rejects a name the server does not know", async () => {
    await assert.rejects(
      () => run(["tprm", "frobnicate"], {
        fetchToolList: async () => [{ name: "tprm_get_dashboard" }],
        callTool: async (name) => unknownToolResult(name),
        printToolResult: () => {
          throw new Error("should not print");
        },
      }),
      /Unknown tool: tprm_frobnicate\. Run: coregrc tools --module tprm/
    );
  });

  it("does not map the removed AI incident commands onto the incident tools", async () => {
    for (const argv of [["tprm", "create-ai-incident", "{}"], ["tprm", "list", "ai", "incidents"]]) {
      const called = [];
      await assert.rejects(
        () => run(argv, {
          fetchToolList: async () => [{ name: "tprm_create_incident" }, { name: "tprm_list_incidents" }],
          callTool: async (name) => {
            called.push(name);
            return unknownToolResult(name);
          },
          printToolResult: () => {
            throw new Error("should not print");
          },
        }),
        /Unknown tool: tprm_(create|list)_ai_incidents?\. Run: coregrc tools --module tprm/
      );
      assert.equal(called.length, 1);
      assert.match(called[0], /^tprm_(create_ai_incident|list_ai_incidents)$/);
    }
  });

  it("calls the incident tools by kebab-case or separate words", async () => {
    const called = [];
    const deps = {
      callTool: async (name, jsonArgs) => {
        called.push({ name, jsonArgs });
        return OK_RESULT;
      },
      printToolResult: () => {},
    };
    await run(["tprm", "create-incident", '{"fields":{"title":"x"}}'], deps);
    await run(["tprm", "get", "record", "history", '{"recordType":"incident","recordId":"i1"}'], deps);
    assert.deepEqual(called, [
      { name: "tprm_create_incident", jsonArgs: '{"fields":{"title":"x"}}' },
      { name: "tprm_get_record_history", jsonArgs: '{"recordType":"incident","recordId":"i1"}' },
    ]);
  });

  it("prints call results", async () => {
    let printed = null;
    await run(["call", "tprm_get_dashboard", "{}"], {
      callTool: async () => OK_RESULT,
      printToolResult: (result) => {
        printed = result;
      },
    });
    assert.equal(printed, OK_RESULT);
  });

  it("prints the package version", async () => {
    const { version } = require("../package.json");
    const lines = [];
    const originalLog = console.log;
    console.log = (line) => lines.push(line);
    try {
      await run(["--version"]);
    } finally {
      console.log = originalLog;
    }
    assert.deepEqual(lines, [version]);
    assert.equal(buildInitializeParams().clientInfo.version, version);
  });
});

describe("unexpected arguments", () => {
  const neverCalled = () => {
    throw new Error("should not run");
  };
  const deps = { login: neverCalled, logout: neverCalled, callTool: neverCalled, fetchToolList: neverCalled };

  it("rejects arguments on login, logout, whoami, and version before doing anything", async () => {
    for (const argv of [["login", "extra"], ["logout", "--org", "x"], ["whoami", "me"], ["--version", "x"]]) {
      await assert.rejects(() => run(argv, deps), new RegExp(`coregrc ${argv[0]} takes no arguments`));
    }
  });

  it("still runs login and logout with no arguments", async () => {
    const ran = [];
    await run(["login"], { login: async () => ran.push("login") });
    await run(["logout"], { logout: async () => ran.push("logout") });
    assert.deepEqual(ran, ["login", "logout"]);
  });

  it("allows only --module on tools", async () => {
    for (const argv of [["tools", "tprm"], ["tools", "--module"], ["tools", "--module", "--x"], ["tools", "--module=tprm", "extra"], ["tools", "--modul=tprm"]]) {
      await assert.rejects(() => run(argv, deps), /Usage: coregrc tools \[--module <prefix>\]/);
    }
  });

  it("needs exactly one tool name on describe", async () => {
    for (const argv of [["describe"], ["describe", "a", "b"]]) {
      await assert.rejects(() => run(argv, deps), /Usage: coregrc describe <tool-name>/);
    }
  });

  it("rejects a third argument on call", async () => {
    await assert.rejects(() => run(["call", "tprm_get_dashboard", "{}", "extra"], deps), /Usage: coregrc call/);
    await assert.rejects(() => run(["call"], deps), /Usage: coregrc call/);
  });
});

describe("isUnknownToolResult", () => {
  it("matches only the server's unknown-tool error", () => {
    assert.equal(isUnknownToolResult(unknownToolResult("tprm_x")), true);
    assert.equal(isUnknownToolResult({ isError: true, structuredContent: { error: "Record not found" } }), false);
    assert.equal(isUnknownToolResult({ structuredContent: { error: "Unknown tool: x" } }), false);
    assert.equal(isUnknownToolResult(OK_RESULT), false);
    assert.equal(isUnknownToolResult(null), false);
    assert.equal(isUnknownToolResult({ isError: true }), false);
  });
});

describe("plainToolDescription", () => {
  it("drops the name and title the server puts in front", () => {
    const tool = {
      name: "rights_list_workflows",
      title: "List privacy rights workflows",
      description: "rights_list_workflows. List privacy rights workflows. List privacy rights workflow definitions.",
    };
    assert.equal(plainToolDescription(tool), "List privacy rights workflow definitions.");
  });

  it("leaves other descriptions alone", () => {
    assert.equal(plainToolDescription({ name: "a_b", title: "T", description: "Does a thing." }), "Does a thing.");
    assert.equal(plainToolDescription({ name: "a_b", description: "a_b. Does a thing." }), "Does a thing.");
    assert.equal(plainToolDescription({ name: "a_b" }), "");
    assert.equal(plainToolDescription(null), "");
  });
});

describe("JSON args from a file or stdin", () => {
  const template = '{"name":"Supplier security","questions":[{"question":"Do you encrypt data at rest?","type":"yes-no"}]}';

  it("passes inline JSON through unchanged", () => {
    assert.equal(readJsonArgs('{"a":1}', () => { throw new Error("no read"); }), '{"a":1}');
    assert.equal(readJsonArgs(undefined), undefined);
  });

  it("reads @path from that file and @- from stdin", () => {
    const reads = [];
    const readFile = (target) => { reads.push(target); return template; };
    assert.equal(readJsonArgs("@template.json", readFile), template);
    assert.equal(readJsonArgs("@-", readFile), template);
    assert.deepEqual(reads, ["template.json", 0]);
  });

  it("says which file could not be read", () => {
    const readFile = () => { throw new Error("ENOENT: no such file"); };
    assert.throws(() => readJsonArgs("@missing.json", readFile), /Could not read JSON args from missing\.json: ENOENT/);
    assert.throws(() => readJsonArgs("@-", readFile), /from stdin/);
  });

  it("treats a trailing @file as the args for module and call commands", async () => {
    const calls = [];
    const deps = {
      fetchToolList: async () => { throw new Error("should not fetch tools/list"); },
      callTool: async (name, jsonArgs) => { calls.push({ name, jsonArgs }); return OK_RESULT; },
      printToolResult: () => {},
      readFile: (target) => (target === "tpl.json" ? template : ""),
    };
    await run(["tprm", "create-template", "@tpl.json"], deps);
    await run(["call", "tprm_create_template", "@tpl.json"], deps);
    assert.deepEqual(calls, [
      { name: "tprm_create_template", jsonArgs: template },
      { name: "tprm_create_template", jsonArgs: template },
    ]);
  });

  it("reads a real file", () => {
    const file = path.join(require("os").tmpdir(), `coregrc-cli-${process.pid}.json`);
    fs.writeFileSync(file, template);
    try {
      assert.equal(readJsonArgs(`@${file}`), template);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("documents @file in the help", () => {
    assert.match(usage(), /@file\.json to read it from a file, or @- to read stdin/);
  });
});

describe("bulk tools in batches", () => {
  const { callToolInBatches, mergeBulkPayload } = require("../src/mcp");
  const bulkTool = (name, field, maxItems) => ({
    name,
    inputSchema: { type: "object", properties: { [field]: { type: "array", maxItems } } },
  });
  const okResult = (payload) => ({ structuredContent: payload });

  it("sends a list over the cap in consecutive calls and merges the results", async () => {
    const calls = [];
    const logs = [];
    const items = Array.from({ length: 120 }, (_, i) => ({ id: `v${i}`, fields: { owner: "Sam" } }));
    const result = await callToolInBatches("tprm_bulk_update_entities", JSON.stringify({ entityType: "vendor", items }), {
      fetchToolList: async () => [bulkTool("tprm_bulk_update_entities", "items", 50)],
      log: (line) => logs.push(line),
      callTool: async (name, json) => {
        const args = JSON.parse(json);
        calls.push(args);
        const failed = calls.length === 2 ? [{ index: 3, id: args.items[3].id, error: "Entity not found" }] : [];
        return okResult({
          entityType: args.entityType,
          success: failed.length === 0,
          requested: args.items.length,
          updatedCount: args.items.length - failed.length,
          duplicateCount: 0,
          failedCount: failed.length,
          updated: [{ index: 0, id: args.items[0].id }],
          duplicates: [],
          failed,
          notAttempted: calls.length === 3 ? [19] : [],
        });
      },
    });
    assert.deepEqual(calls.map((args) => args.items.length), [50, 50, 20]);
    assert.equal(calls[1].entityType, "vendor");
    const merged = result.structuredContent;
    assert.equal(merged.requested, 120);
    assert.equal(merged.updatedCount, 119);
    assert.equal(merged.failedCount, 1);
    assert.equal(merged.success, false);
    assert.deepEqual(merged.updated.map((row) => row.index), [0, 50, 100]);
    assert.deepEqual(merged.failed, [{ index: 53, id: "v53", error: "Entity not found" }]);
    assert.deepEqual(merged.notAttempted, [119]);
    assert.deepEqual(logs, ["Sent 50 of 120", "Sent 100 of 120", "Sent 120 of 120"]);
    assert.equal(result.isError, undefined);
  });

  it("uses the tool's own cap, such as 10 for workflow runs, and splits id lists", async () => {
    const sizes = [];
    await callToolInBatches("tprm_bulk_archive_risks", JSON.stringify({ confirm: true, ids: Array.from({ length: 25 }, (_, i) => `r${i}`) }), {
      fetchToolList: async () => [bulkTool("tprm_bulk_archive_risks", "ids", 10)],
      log: () => {},
      callTool: async (name, json) => {
        const args = JSON.parse(json);
        assert.equal(args.confirm, true);
        sizes.push(args.ids.length);
        return okResult({ success: true, requested: args.ids.length, archivedCount: args.ids.length, archived: [] });
      },
    });
    assert.deepEqual(sizes, [10, 10, 5]);
  });

  it("makes one call, with no tools/list fetch, for a short list or another tool", async () => {
    const calls = [];
    const deps = {
      fetchToolList: async () => { throw new Error("tools/list must not be fetched"); },
      callTool: async (name, json) => { calls.push([name, json]); return OK_RESULT; },
    };
    const short = JSON.stringify({ entityType: "vendor", items: [{ id: "v1", fields: {} }] });
    assert.equal(await callToolInBatches("tprm_bulk_update_entities", short, deps), OK_RESULT);
    const long = JSON.stringify({ items: Array.from({ length: 80 }, () => ({})) });
    assert.equal(await callToolInBatches("tprm_update_assessment_answers", long, deps), OK_RESULT);
    assert.deepEqual(calls.map(([name]) => name), ["tprm_bulk_update_entities", "tprm_update_assessment_answers"]);
    assert.equal(calls[1][1], long);
  });

  it("makes one call when the list fits the cap or the tool is not listed", async () => {
    let count = 0;
    const deps = {
      fetchToolList: async () => [bulkTool("tprm_bulk_update_risks", "items", 50)],
      callTool: async () => { count += 1; return OK_RESULT; },
    };
    const items = JSON.stringify({ items: Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, fields: {} })) });
    await callToolInBatches("tprm_bulk_update_risks", items, deps);
    await callToolInBatches("tprm_bulk_not_listed", items, deps);
    assert.equal(count, 2);
  });

  it("stops at a refused call and reports what was done and what was never sent", async () => {
    let count = 0;
    const result = await callToolInBatches("tprm_bulk_update_issues", JSON.stringify({ items: Array.from({ length: 25 }, (_, i) => ({ id: `i${i}`, fields: {} })) }), {
      fetchToolList: async () => [bulkTool("tprm_bulk_update_issues", "items", 10)],
      log: () => {},
      callTool: async () => {
        count += 1;
        if (count === 2) return { isError: true, structuredContent: { success: false, error: "Insufficient permissions" } };
        return okResult({ success: true, requested: 10, updatedCount: 10, failedCount: 0, updated: [], failed: [], notAttempted: [] });
      },
    });
    assert.equal(count, 2);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.success, false);
    assert.equal(result.structuredContent.error, "Insufficient permissions");
    assert.equal(result.structuredContent.updatedCount, 10);
    assert.deepEqual(result.structuredContent.notAttempted, Array.from({ length: 15 }, (_, i) => i + 10));
  });

  // A request that throws (network, HTTP or JSON-RPC error) must not lose earlier results.
  it("keeps earlier results when a later request fails, and lists that call's items apart", async () => {
    let count = 0;
    const result = await callToolInBatches("tprm_bulk_update_issues", JSON.stringify({ items: Array.from({ length: 25 }, (_, i) => ({ id: `i${i}`, fields: {} })) }), {
      fetchToolList: async () => [bulkTool("tprm_bulk_update_issues", "items", 10)],
      log: () => {},
      callTool: async () => {
        count += 1;
        if (count === 2) throw new Error("MCP HTTP 502");
        return okResult({ success: true, requested: 10, updatedCount: 10, failedCount: 0, updated: [{ index: 0, id: "i0" }], failed: [], notAttempted: [] });
      },
    });
    assert.equal(count, 2);
    assert.equal(result.isError, true);
    const out = result.structuredContent;
    assert.equal(out.success, false);
    assert.equal(out.error, "MCP HTTP 502");
    assert.equal(out.updatedCount, 10);
    assert.deepEqual(out.updated, [{ index: 0, id: "i0" }]);
    assert.deepEqual(out.unconfirmed, Array.from({ length: 10 }, (_, i) => i + 10));
    assert.deepEqual(out.notAttempted, [20, 21, 22, 23, 24]);
  });

  it("throws as a single call does when the first request fails", async () => {
    await assert.rejects(
      callToolInBatches("tprm_bulk_update_issues", JSON.stringify({ items: Array.from({ length: 25 }, (_, i) => ({ id: `i${i}`, fields: {} })) }), {
        fetchToolList: async () => [bulkTool("tprm_bulk_update_issues", "items", 10)],
        log: () => {},
        callTool: async () => { throw new Error("MCP HTTP 502"); },
      }),
      /MCP HTTP 502/
    );
  });

  it("shifts duplicate references to their place in the full list", () => {
    const merged = mergeBulkPayload({}, { duplicates: [{ index: 2, id: "a", duplicateOfIndex: 0 }] }, 50);
    assert.deepEqual(merged.duplicates, [{ index: 52, id: "a", duplicateOfIndex: 50 }]);
  });

  it("batches module commands and call alike", async () => {
    const sizes = [];
    const deps = {
      fetchToolList: async () => [bulkTool("tprm_bulk_update_entities", "items", 50)],
      log: () => {},
      callTool: async (name, json) => { sizes.push(JSON.parse(json).items.length); return okResult({ success: true, requested: 0 }); },
      printToolResult: () => {},
    };
    const json = JSON.stringify({ entityType: "vendor", items: Array.from({ length: 60 }, (_, i) => ({ id: `v${i}`, fields: {} })) });
    await run(["tprm", "bulk-update-entities", json], deps);
    await run(["call", "tprm_bulk_update_entities", json], deps);
    assert.deepEqual(sizes, [50, 10, 50, 10]);
  });
});
