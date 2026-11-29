import assert from "node:assert/strict";
import test from "node:test";
import {
  describeVideoGeneration,
  generateVideo,
  getVideoGenerationConfig,
  parseVideoResponse,
  parseVideoSize,
  sniffVideoType,
  videoApiStyle,
  videoEndpoint,
  videoFileExtension,
  videoRequestBody,
  type VideoAttempt,
  type VideoSend,
} from "./video-generation.js";

const NAMES = [
  "PLATFORM_VIDEO_BASE_URL",
  "PLATFORM_VIDEO_MODEL",
  "PLATFORM_VIDEO_PROVIDER",
  "PLATFORM_VIDEO_KEY_1",
  "PLATFORM_VIDEO_KEY_2",
  "PLATFORM_VIDEO_KEY_3",
];

function clear() {
  for (const name of NAMES) delete process.env[name];
}

/** MP4 по первым байтам: `ftyp` на смещении 4 — так его узнаёт sniffVideoType. */
const MP4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("видео")]);

function answer(calls: Array<{ url: string; headers: Record<string, string>; body: string }>, replies: VideoAttempt[]): VideoSend {
  return async input => {
    calls.push({ url: input.url, headers: input.headers, body: input.body });
    const reply = replies.shift();
    if (!reply) throw new Error("лишний запрос");
    return reply;
  };
}

test("генерация видео включается только целиком: адрес, модель и хотя бы один ключ", () => {
  clear();
  assert.equal(getVideoGenerationConfig(), null);
  process.env.PLATFORM_VIDEO_BASE_URL = "https://video.example/v1";
  process.env.PLATFORM_VIDEO_MODEL = "video-model-1";
  assert.equal(getVideoGenerationConfig(), null, "без ключа инструмент отвечает отказом");

  process.env.PLATFORM_VIDEO_KEY_1 = "video-key";
  const config = getVideoGenerationConfig();
  assert.equal(config?.baseUrl, "https://video.example/v1");
  assert.equal(config?.model, "video-model-1");
  assert.deepEqual(config?.keys, ["video-key"]);
  assert.match(describeVideoGeneration(), /\(video-model-1\), ключей 1/);
  clear();
});

test("незаданные переменные объясняются строкой старта", () => {
  clear();
  assert.match(describeVideoGeneration(), /PLATFORM_VIDEO_\* не заданы/);
});

test("адрес собирается так же, как у картинок: /v1 дополняется, готовый адрес не удваивается", () => {
  assert.equal(videoApiStyle("https://video.example/v1"), "openai");
  assert.equal(videoEndpoint("https://video.example/v1", "m"), "https://video.example/v1/videos/generations");
  assert.equal(videoEndpoint("https://video.example/v1/videos/generations", "m"), "https://video.example/v1/videos/generations");
  const run = "https://api.example/accounts/acc/ai/run";
  assert.equal(videoApiStyle(run), "cloudflare");
  assert.equal(videoEndpoint(run, "/@cf/video/model"), run + "/@cf/video/model");
});

test("тело запроса: модель и параметры только у OpenAI-совместимого шлюза", () => {
  assert.deepEqual(videoRequestBody("cloudflare", "m", { prompt: "волны", size: "1280x720", durationSeconds: 5 }), {
    prompt: "волны",
    width: 1280,
    height: 720,
    duration: 5,
  });
  assert.deepEqual(videoRequestBody("openai", "m", { prompt: "волны", size: "1280x720", durationSeconds: 5 }), {
    model: "m",
    prompt: "волны",
    size: "1280x720",
    duration: 5,
  });
  assert.equal(parseVideoSize("1280x720")?.width, 1280);
  assert.equal(parseVideoSize("9999x9999"), null, "вне допустимых границ размер не отправляется");
});

test("ответ читается байтами, base64 и ссылкой; задача без файла объясняется", () => {
  assert.deepEqual(parseVideoResponse("video/mp4", MP4), { kind: "bytes", bytes: MP4, contentType: "video/mp4" });
  const base64 = parseVideoResponse("application/json", Buffer.from(JSON.stringify({ data: [{ b64_json: MP4.toString("base64") }] })));
  assert.equal(base64.kind, "bytes");
  assert.deepEqual(base64.kind === "bytes" ? base64.bytes : null, MP4);

  assert.deepEqual(
    parseVideoResponse("application/json", Buffer.from(JSON.stringify({ url: "https://cdn.example.com/a.mp4" }))),
    { kind: "url", url: "https://cdn.example.com/a.mp4" },
  );
  assert.deepEqual(
    parseVideoResponse("application/json", Buffer.from(JSON.stringify({ output: { video_url: "https://cdn.example.com/b.mp4" } }))),
    { kind: "url", url: "https://cdn.example.com/b.mp4" },
  );

  assert.throws(
    () => parseVideoResponse("application/json", Buffer.from(JSON.stringify({ id: "job-1", status: "processing" }))),
    /асинхронные видео-API пока не поддерживаются/,
  );
  assert.throws(() => parseVideoResponse("image/png", Buffer.from([0x89, 0x50])), /изображение вместо видео/);
});

test("generateVideo перебирает ключи и скачивает ролик по ссылке", async () => {
  const config = { providerName: "Video Gateway", baseUrl: "https://video.example/v1", model: "video-model-1", keys: ["key-1", "key-2"] };
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const send = answer(calls, [
    { status: 429, contentType: "application/json", bytes: Buffer.from(JSON.stringify({ error: { message: "rate limited" } })) },
    { status: 200, contentType: "application/json", bytes: Buffer.from(JSON.stringify({ url: "https://cdn.example.com/clip.mp4" })) },
  ]);
  const downloaded: string[] = [];
  const video = await generateVideo(config, { prompt: "волны" }, {
    send,
    download: async url => {
      downloaded.push(url);
      return { bytes: MP4, contentType: "video/mp4" };
    },
  });
  assert.equal(calls.length, 2, "лимит первого ключа уходит ко второму");
  assert.equal(calls[0]?.url, "https://video.example/v1/videos/generations");
  assert.deepEqual(downloaded, ["https://cdn.example.com/clip.mp4"]);
  assert.deepEqual(video.bytes, MP4);
  assert.equal(video.keyIndex, 1);
});

test("ошибка формата не перебирает ключи", async () => {
  const config = { providerName: "Video Gateway", baseUrl: "https://video.example/v1", model: "m", keys: ["key-1", "key-2"] };
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const send = answer(calls, [
    { status: 400, contentType: "application/json", bytes: Buffer.from(JSON.stringify({ error: { message: "unknown model" } })) },
  ]);
  await assert.rejects(() => generateVideo(config, { prompt: "волны" }, { send }), /unknown model/);
  assert.equal(calls.length, 1);
});

test("Polza Media API: адрес, тело задачи и ожидание результата", async () => {
  assert.equal(videoApiStyle("https://polza.ai/api/v1"), "media");
  assert.equal(videoEndpoint("https://polza.ai/api/v1", "bytedance/seedance-2-mini"), "https://polza.ai/api/v1/media");
  assert.equal(videoEndpoint("https://polza.ai/api/v1/media", "m"), "https://polza.ai/api/v1/media");
  assert.deepEqual(videoRequestBody("media", "bytedance/seedance-2-mini", { prompt: "город ночью", size: "1280x720", durationSeconds: 5 }), {
    model: "bytedance/seedance-2-mini",
    async: true,
    input: { prompt: "город ночью", duration: "5", aspect_ratio: "16:9", resolution: "720p" },
  });

  const config = { providerName: "Polza", baseUrl: "https://polza.ai/api/v1", model: "bytedance/seedance-2-mini", keys: ["pza_key"] };
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const send = answer(calls, [
    { status: 200, contentType: "application/json", bytes: Buffer.from(JSON.stringify({ id: "aig_1", status: "pending" })) },
  ]);
  const polled: string[] = [];
  const video = await generateVideo(config, { prompt: "город ночью", durationSeconds: 5 }, {
    send,
    waitMedia: async input => {
      polled.push(input.id);
      assert.equal(input.key, "pza_key");
      return { url: "https://s3.polza.ai/a.mp4" };
    },
    download: async url => {
      assert.equal(url, "https://s3.polza.ai/a.mp4");
      return { bytes: MP4, contentType: "video/mp4" };
    },
  });
  assert.deepEqual(polled, ["aig_1"], "результат ждут по id задачи");
  assert.deepEqual(video.bytes, MP4);
  assert.equal(calls[0]?.url, "https://polza.ai/api/v1/media");
  const body = JSON.parse(calls[0]!.body) as { model: string; async: boolean };
  assert.equal(body.model, "bytedance/seedance-2-mini");
  assert.equal(body.async, true);
});

test("тип ролика и расширение определяются по байтам", () => {
  assert.equal(sniffVideoType(MP4), "video/mp4");
  assert.equal(sniffVideoType(Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x14]), Buffer.from("ftypqt  ")])), "video/quicktime");
  assert.equal(sniffVideoType(Buffer.from("RIFF____WEBMV")), "video/webm");
  assert.equal(sniffVideoType(Buffer.from("не видео")), null);
  assert.equal(videoFileExtension("video/mp4"), ".mp4");
  assert.equal(videoFileExtension("video/webm"), ".webm");
  assert.equal(videoFileExtension("video/quicktime"), ".mov");
});
