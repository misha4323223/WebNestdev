import assert from "node:assert/strict";
import test from "node:test";
import {
  noteResponseStatus,
  renderResponseMetrics,
  resetResponseCounts,
  responseBucket,
  responseCounts,
} from "./request-metrics.js";

test("класс ответа определяется по коду", () => {
  assert.equal(responseBucket(200), "2xx");
  assert.equal(responseBucket(204), "2xx");
  assert.equal(responseBucket(301), "3xx");
  assert.equal(responseBucket(400), "4xx");
  assert.equal(responseBucket(404), "4xx");
  assert.equal(responseBucket(500), "5xx");
  assert.equal(responseBucket(503), "5xx");
});

test("счётчики считают ответы и печатаются в формате Prometheus", () => {
  resetResponseCounts();
  try {
    noteResponseStatus(200);
    noteResponseStatus(200);
    noteResponseStatus(404);
    noteResponseStatus(500);
    assert.deepEqual(responseCounts(), { "2xx": 2, "3xx": 0, "4xx": 1, "5xx": 1 });

    const text = renderResponseMetrics().join("\n");
    assert.match(text, /# TYPE webnestdev_http_responses_total counter/);
    assert.match(text, /webnestdev_http_responses_total\{class="2xx"\} 2/);
    assert.match(text, /webnestdev_http_responses_total\{class="5xx"\} 1/);
    // Все четыре класса печатаются всегда: пропавшая строка выглядела бы как «ошибок нет».
    assert.match(text, /webnestdev_http_responses_total\{class="3xx"\} 0/);
    assert.match(text, /webnestdev_http_responses_total\{class="4xx"\} 1/);
  } finally {
    resetResponseCounts();
  }
});
