import { expect, it } from "@effect/vitest";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import manifest from "../package.json" with { type: "json" };
import { GetAbout } from "../src/about.ts";
import { served } from "./served.ts";

it.effect("answers its name and version over MCP", () =>
  Effect.gen(function* () {
    const mcp = yield* ActionMcp.client([GetAbout]);

    expect(yield* mcp.get_about()).toStrictEqual({
      name: "clankerhands",
      version: manifest.version,
    });
  }).pipe(Effect.provide(served))
);

it.effect("refuses a request a web page sends, which carries an Origin", () =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    const response = yield* client.execute(
      HttpClientRequest.post("http://localhost/mcp").pipe(
        HttpClientRequest.setHeader("origin", "https://example.com"),
        HttpClientRequest.bodyJsonUnsafe({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
        })
      )
    );

    expect(response.status).toBe(403);
    expect(yield* response.json).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32_600 },
    });
  }).pipe(Effect.provide(served))
);
