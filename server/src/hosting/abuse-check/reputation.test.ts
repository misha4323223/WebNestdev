import assert from "node:assert/strict";
import test from "node:test";
import { checkUrlReputation } from "./reputation.js";

test("без ключей источники пропущены и сеть не вызывается", async () => {
  let calls = 0;
  const result = await checkUrlReputation(["https://site.host.nestdev.ru/"], {
    fetchImpl: (async () => {
      calls += 1;
      throw new Error("сеть не должна вызываться");
    }) as typeof fetch,
  });
  assert.equal(calls, 0);
  assert.deepEqual(result.findings, []);
  assert.equal(result.sources.webRisk.state, "skipped");
  assert.equal(result.sources.urlhaus.state, "skipped");
});

test("Web Risk и URLhaus находят угрозы и передают ключи", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init: init ?? {} });
    if (url.startsWith("https://webrisk.googleapis.com/v1/uris:search")) {
      const uri = new URL(url).searchParams.get("uri");
      if (uri?.includes("bad")) {
        return new Response(JSON.stringify({ threat: { threatTypes: ["SOCIAL_ENGINEERING"] } }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }
    if (url === "https://urlhaus-api.abuse.ch/v1/url/") {
      const body = String(init?.body ?? "");
      if (body.includes("bad")) {
        return new Response(JSON.stringify({ query_status: "ok", url_status: "online", threat: "malware_download" }), { status: 200 });
      }
      return new Response(JSON.stringify({ query_status: "no_results" }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const result = await checkUrlReputation(
    ["https://site.host.nestdev.ru/bad", "https://site.host.nestdev.ru/good", "https://site.host.nestdev.ru/bad"],
    { webRiskKey: "wr-key", urlhausKey: "uh-key", fetchImpl },
  );
  assert.equal(result.sources.webRisk.state, "ok");
  assert.equal(result.sources.urlhaus.state, "ok");
  assert.equal(result.findings.length, 2);
  const webRiskFinding = result.findings.find(finding => finding.source === "web-risk");
  assert.equal(webRiskFinding?.severity, "critical");
  assert.equal(webRiskFinding?.category, "phishing");
  assert.match(webRiskFinding?.evidence ?? "", /SOCIAL_ENGINEERING/);
  const urlhausFinding = result.findings.find(finding => finding.source === "urlhaus");
  assert.equal(urlhausFinding?.severity, "critical");
  assert.equal(urlhausFinding?.category, "malware");

  const webRiskRequest = requests.find(request => request.url.startsWith("https://webrisk.googleapis.com"));
  const webRiskUrl = new URL(webRiskRequest?.url ?? "");
  assert.equal(webRiskUrl.searchParams.get("key"), "wr-key");
  assert.ok(webRiskUrl.searchParams.getAll("threatTypes").includes("MALWARE"));
  const urlhausRequest = requests.find(request => request.url === "https://urlhaus-api.abuse.ch/v1/url/");
  assert.equal((urlhausRequest?.init.headers as Record<string, string>)["auth-key"], "uh-key");
  // Дубликаты адресов не проверяются дважды: два уникальных адреса — по два запроса к каждому API.
  assert.equal(requests.filter(request => request.url.startsWith("https://webrisk.googleapis.com")).length, 2);
  assert.equal(requests.filter(request => request.url === "https://urlhaus-api.abuse.ch/v1/url/").length, 2);
});

test("ошибка внешнего API даёт состояние error и не роняет проверку", async () => {
  const fetchImpl = (async () => new Response("upstream unavailable", { status: 503 })) as typeof fetch;
  const result = await checkUrlReputation(["https://site.host.nestdev.ru/"], {
    webRiskKey: "wr-key",
    urlhausKey: "uh-key",
    fetchImpl,
  });
  assert.deepEqual(result.findings, []);
  assert.equal(result.sources.webRisk.state, "error");
  assert.match(result.sources.webRisk.detail ?? "", /503/);
  assert.equal(result.sources.urlhaus.state, "error");
});
