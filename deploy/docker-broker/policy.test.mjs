import test from "node:test";
import assert from "node:assert/strict";
import { classify, isAllowedName, isManagedContainer, stripVersion, validateCreate, validateExecCreate, validateExecStart } from "./policy.mjs";

/**
 * Политика проверяется без Docker: это и есть её смысл. Тело `create` в фикстуре — то, что
 * действительно присылает `docker run` из sandbox/docker/args.ts (плюс пустые структуры, которые
 * CLI отправляет всегда: RestartPolicy и LogConfig).
 */
const policy = {
  image: "node:22-bookworm",
  runtime: "docker",
  sandboxRoot: "/var/lib/webnestdev/sandboxes",
  realRoot: "/var/lib/webnestdev/sandboxes",
  localWorkspaceRoot: "/var/lib/webnestdev/workspaces",
  realLocalWorkspaceRoot: "/var/lib/webnestdev/workspaces",
  previewCacheRoot: "/var/lib/webnestdev/preview-cache",
  realPreviewCacheRoot: "/var/lib/webnestdev/preview-cache",
  hostingSitesRoot: "/var/lib/webnestdev/sites",
  realHostingSitesRoot: "/var/lib/webnestdev/sites",
  // В тестах путей на диске нет: реальный путь совпадает со строкой. Проверка самого realpath —
  // отдельным тестом ниже, с подставным резолвером.
  realpath: value => value,
  isPreviewNetwork: name => name === "webnestdev-preview",
  isFunctionsNetwork: name => name === "webnestdev-functions",
  sandboxSlice: "webnestdev-sandbox.slice",
};

function createBody(overrides = {}) {
  return {
    Hostname: "",
    Domainname: "",
    User: "1000:1000",
    AttachStdin: false,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
    OpenStdin: false,
    StdinOnce: false,
    Env: ["HOME=/tmp", "CI=1"],
    Cmd: ["/bin/sh", "-lc", "npm test"],
    Image: "node:22-bookworm",
    Volumes: null,
    WorkingDir: "/workspace",
    Entrypoint: null,
    OnBuild: null,
    Labels: { "webnestdev.job": "1" },
    HostConfig: {
      Binds: ["/var/lib/webnestdev/sandboxes/proj-1:/workspace"],
      // Ниже — то, что Docker CLI 27 присылает даже без соответствующих флагов (снято с реального
      // запроса containers/create). Пустые и нулевые значения не должны считаться настройкой.
      ContainerIDFile: "",
      LogConfig: { Type: "", Config: {} },
      NetworkMode: "none",
      PortBindings: {},
      RestartPolicy: { Name: "no", MaximumRetryCount: 0 },
      AutoRemove: true,
      VolumeDriver: "",
      VolumesFrom: null,
      ConsoleSize: [0, 0],
      CapAdd: null,
      CapDrop: ["ALL"],
      CgroupnsMode: "",
      Dns: [],
      DnsOptions: [],
      DnsSearch: [],
      ExtraHosts: null,
      GroupAdd: null,
      IpcMode: "",
      Cgroup: "",
      Links: null,
      OomScoreAdj: 0,
      PidMode: "",
      Privileged: false,
      PublishAllPorts: false,
      ReadonlyRootfs: true,
      SecurityOpt: ["no-new-privileges:true"],
      Tmpfs: { "/tmp": "rw,nosuid,size=256m" },
      UTSMode: "",
      UsernsMode: "",
      ShmSize: 0,
      Isolation: "",
      CpuShares: 0,
      Memory: 1073741824,
      NanoCpus: 1000000000,
      CgroupParent: "",
      BlkioWeight: 0,
      BlkioWeightDevice: [],
      BlkioDeviceReadBps: [],
      BlkioDeviceWriteBps: [],
      BlkioDeviceReadIOps: [],
      BlkioDeviceWriteIOps: [],
      CpuPeriod: 0,
      CpuQuota: 0,
      CpuRealtimePeriod: 0,
      CpuRealtimeRuntime: 0,
      CpusetCpus: "",
      CpusetMems: "",
      Devices: [],
      DeviceCgroupRules: null,
      DeviceRequests: null,
      MemoryReservation: 0,
      MemorySwap: 0,
      MemorySwappiness: -1,
      OomKillDisable: false,
      PidsLimit: 128,
      Ulimits: [],
      CpuCount: 0,
      CpuPercent: 0,
      IOMaximumIOps: 0,
      IOMaximumBandwidth: 0,
      MaskedPaths: null,
      ReadonlyPaths: null,
      Init: true,
    },
    NetworkingConfig: {},
    ...overrides,
  };
}

const withHost = (patch, rest = {}) => createBody({ HostConfig: { ...createBody().HostConfig, ...patch }, ...rest });

test("снимает префикс версии API", () => {
  assert.equal(stripVersion("/v1.45/containers/json"), "/containers/json");
  assert.equal(stripVersion("/containers/json"), "/containers/json");
});

test("classify пропускает операции платформы", () => {
  assert.equal(classify("GET", "/_ping").kind, "proxy");
  assert.equal(classify("GET", "/v1.45/version").kind, "proxy");
  assert.equal(classify("GET", "/_webnestdev/self").kind, "self");
  assert.equal(classify("GET", "/containers/json?all=1").kind, "containers-list");
  assert.equal(classify("POST", "/containers/create?name=wnd-cmd-1-abcd").kind, "container-create");
  assert.deepEqual(classify("DELETE", "/containers/abc?force=1"), { kind: "container", action: "delete", id: "abc" });
  assert.deepEqual(classify("GET", "/containers/abc/json"), { kind: "container", action: "inspect", id: "abc" });
  assert.deepEqual(classify("POST", "/containers/abc/attach?stream=1"), { kind: "container", action: "attach", id: "abc" });
  assert.deepEqual(classify("GET", "/containers/abc/logs?tail=120"), { kind: "container", action: "logs", id: "abc" });
  assert.deepEqual(classify("POST", "/exec/exec-1/start"), { kind: "exec-start", id: "exec-1" });
  // Код выхода: без этого запроса `docker exec` не отличает успех от отказа.
  assert.deepEqual(classify("GET", "/exec/exec-1/json"), { kind: "exec-inspect", id: "exec-1" });
  assert.equal(classify("POST", "/exec/exec-1/json").kind, "deny");
  assert.deepEqual(classify("GET", "/networks/webnestdev-preview"), { kind: "network", action: "inspect", id: "webnestdev-preview" });
  assert.deepEqual(classify("POST", "/networks/webnestdev-preview/connect"), { kind: "network", action: "connect", id: "webnestdev-preview" });
  assert.equal(classify("GET", "/system/df").kind, "system-df");
  assert.equal(classify("POST", "/build/prune?-a=1").kind, "prune");
  assert.equal(classify("GET", "/images/json").kind, "images-list");
  assert.deepEqual(classify("GET", "/images/node%3A22-bookworm/json"), { kind: "image", name: "node:22-bookworm" });
  // `docker rmi` — единственный способ освободить старую версию выкатки из админки. С force —
  // отказ: `force` снёс бы теги и у живого образа.
  assert.deepEqual(classify("DELETE", "/images/sha256%3Aabc?force=0&noprune=0"), { kind: "image-delete", name: "sha256:abc" });
  assert.equal(classify("DELETE", "/images/sha256%3Aabc?force=1").kind, "deny");
  // Один замер CPU для детектора майнинга; поток — отказ, иначе наблюдение стало бы каналом.
  assert.deepEqual(classify("GET", "/containers/abc/stats?stream=0&one-shot=true"), { kind: "container", action: "stats", id: "abc" });
  assert.deepEqual(classify("GET", "/containers/abc/stats?stream=false"), { kind: "container", action: "stats", id: "abc" });
  assert.equal(classify("GET", "/containers/abc/stats?stream=1").kind, "deny");
  // Остановка перегруженного контейнера: слабее уже разрешённого удаления, владение проверяет прокси.
  assert.deepEqual(classify("POST", "/containers/abc/stop?t=5"), { kind: "container", action: "stop", id: "abc" });
});

test("classify закрывает всё остальное", () => {
  for (const [method, path] of [
    ["POST", "/images/create"],
    ["POST", "/build"],
    ["GET", "/volumes"],
    ["POST", "/volumes/create"],
    ["GET", "/secrets"],
    ["GET", "/containers/abc/archive"],
    ["POST", "/containers/abc/kill"],
    ["POST", "/exec/exec-1/resize"],
    ["POST", "/networks/create"],
    ["POST", "/swarm/init"],
    ["GET", "/info"],
  ]) {
    const decision = classify(method, path);
    assert.equal(decision.kind, "deny", method + " " + path + " должен быть запрещён");
    assert.equal(decision.status, 403);
  }
});

test("тело create платформы проходит проверку", () => {
  assert.deepEqual(validateCreate(createBody(), policy), { ok: true });
});

test("Runtime runsc разрешён только когда он включён политикой", () => {
  const runsc = withHost({ Runtime: "runsc" });
  assert.equal(validateCreate(runsc, policy).ok, false, "политика без runsc не должна его пропускать");
  assert.deepEqual(validateCreate(runsc, { ...policy, runtime: "runsc" }), { ok: true });
  assert.equal(validateCreate(withHost({ Runtime: "runc" }), { ...policy, runtime: "runsc" }).ok, false);
  assert.equal(validateCreate(withHost({ Runtime: "host" }), { ...policy, runtime: "runsc" }).ok, false);
  // Пустой Runtime — это runc по умолчанию у Docker; при включённом gVisor он обходил бы runsc.
  assert.equal(validateCreate(createBody(), { ...policy, runtime: "runsc" }).ok, false, "runsc обязан быть указан явно");
  assert.equal(validateCreate(withHost({ Runtime: "" }), { ...policy, runtime: "runsc" }).ok, false);
});

test("CgroupParent разрешён только для включённого slice песочниц", () => {
  assert.deepEqual(validateCreate(withHost({ CgroupParent: "webnestdev-sandbox.slice" }), policy), { ok: true });
  assert.equal(validateCreate(withHost({ CgroupParent: "system.slice" }), policy).ok, false);
  // Узел без slice (старое поведение) не принимает cgroup-родителя вовсе — только пустое.
  assert.equal(
    validateCreate(withHost({ CgroupParent: "webnestdev-sandbox.slice" }), { ...policy, sandboxSlice: "" }).ok,
    false,
  );
});

test("create с сетью предпросмотра и монтированием секретов проходит", () => {
  const body = withHost({
    NetworkMode: "webnestdev-preview",
    Binds: [
      "/var/lib/webnestdev/sandboxes/proj-1:/workspace",
      "/var/lib/webnestdev/sandboxes/.secret-runtime/proj-1/.env.local:/workspace/.env.local:ro",
    ],
  });
  assert.deepEqual(validateCreate(body, policy), { ok: true });
});

test("локальный workspace проекта разрешён как второй корень", () => {
  const body = withHost({ Binds: ["/var/lib/webnestdev/workspaces/proj-1:/workspace"] });
  assert.deepEqual(validateCreate(body, policy), { ok: true });
});

test("stdin разрешён только помеченному контейнеру функции", () => {
  const ordinary = createBody({ OpenStdin: true, AttachStdin: true, StdinOnce: true });
  assert.equal(validateCreate(ordinary, policy).ok, false);
  const fn = createBody({
    OpenStdin: true,
    AttachStdin: true,
    StdinOnce: true,
    Labels: { "webnestdev.function": "1" },
    HostConfig: { ...createBody().HostConfig, Binds: ["/var/lib/webnestdev/sites/site-1/current/.functions/hello:/workspace:ro"] },
  });
  assert.deepEqual(validateCreate(fn, policy), { ok: true });
});

test("артефакт функции разрешён только read-only и только из каталога сайтов", () => {
  const artifact = "/var/lib/webnestdev/sites/site-1/current/.functions/hello";
  assert.deepEqual(
    validateCreate(withHost({ Binds: [artifact + ":/workspace:ro"] }), policy),
    { ok: true },
  );
  const writable = validateCreate(withHost({ Binds: [artifact + ":/workspace"] }), policy);
  assert.equal(writable.ok, false);
  assert.match(writable.message, /read-only/);
  const outside = validateCreate(
    withHost({ Binds: ["/var/lib/webnestdev/sites-other/site-1:/workspace:ro"] }),
    policy,
  );
  assert.equal(outside.ok, false);
});

test("локальный кэш node_modules разрешён только в /workspace/node_modules и только rw", () => {
  const cache = withHost({
    Binds: ["/var/lib/webnestdev/preview-cache/proj-1:/workspace/node_modules"],
  });
  assert.deepEqual(validateCreate(cache, policy), { ok: true });

  const wrongTarget = withHost({
    Binds: ["/var/lib/webnestdev/preview-cache/proj-1:/workspace/source"],
  });
  assert.equal(validateCreate(wrongTarget, policy).ok, false);

  const readOnly = withHost({
    Binds: ["/var/lib/webnestdev/preview-cache/proj-1:/workspace/node_modules:ro"],
  });
  assert.equal(validateCreate(readOnly, policy).ok, false);
});

test("NetworkingConfig той же разрешённой сети проходит: так CLI присылает --network", () => {
  const preview = withHost(
    { NetworkMode: "webnestdev-preview" },
    { NetworkingConfig: { EndpointsConfig: { "webnestdev-preview": {} } } },
  );
  assert.deepEqual(validateCreate(preview, policy), { ok: true });
  const none = withHost({ NetworkMode: "none" }, { NetworkingConfig: { EndpointsConfig: { none: {} } } });
  assert.deepEqual(validateCreate(none, policy), { ok: true });
});

test("отдельная сеть функций разрешена, но bridge по умолчанию — нет для контейнера функции", () => {
  const functions = withHost(
    { NetworkMode: "webnestdev-functions" },
    { NetworkingConfig: { EndpointsConfig: { "webnestdev-functions": {} } } },
  );
  assert.deepEqual(validateCreate(functions, policy), { ok: true });
  assert.equal(validateCreate(withHost({ NetworkMode: "webnestdev-functions" }), { ...policy, isFunctionsNetwork: undefined }).ok, false);
});

test("проба без -e и -w проходит: Env null и пустой WorkingDir — дефолты Docker", () => {
  assert.deepEqual(validateCreate(createBody({ Env: null, WorkingDir: "" }), policy), { ok: true });
  assert.deepEqual(validateCreate(createBody({ Env: undefined }), policy), { ok: true });
});

test("create выходит за песочницу — отказ", () => {
  const cases = [
    ["privileged", withHost({ Privileged: true })],
    ["добавление capabilities", withHost({ CapAdd: ["SYS_ADMIN"] })],
    ["без --cap-drop ALL", withHost({ CapDrop: [] })],
    ["другой SecurityOpt", withHost({ SecurityOpt: ["seccomp=unconfined"] })],
    ["корень не read-only", withHost({ ReadonlyRootfs: false })],
    ["сеть host", withHost({ NetworkMode: "host" })],
    ["сеть базы", withHost({ NetworkMode: "src_webnestdev" })],
    ["сеть чужого контейнера", withHost({ NetworkMode: "container:postgres" })],
    ["монтирование /", withHost({ Binds: ["/:/host"] })],
    ["монтирование чужих данных", withHost({ Binds: ["/var/lib/webnestdev/secrets:/workspace/secrets:ro"] })],
    ["монтирование вне каталога песочниц", withHost({ Binds: ["/etc:/workspace/etc:ro"] })],
    ["монтирование чужого локального каталога", withHost({ Binds: ["/var/lib/webnestdev/secrets:/workspace/secrets:ro"] })],
    ["монтирование в /etc контейнера", withHost({ Binds: ["/var/lib/webnestdev/sandboxes/p1:/etc"] })],
    ["«..» в пути", withHost({ Binds: ["/var/lib/webnestdev/sandboxes/../secrets:/workspace/x:ro"] })],
    ["публикация портов", withHost({ PortBindings: { "3000/tcp": [{ HostPort: "3000" }] } })],
    ["автоперезапуск", withHost({ RestartPolicy: { Name: "always", MaximumRetryCount: 0 } })],
    ["драйвер логов на чужой сервер", withHost({ LogConfig: { Type: "syslog", Config: {} } })],
    ["устройства", withHost({ Devices: [{ PathOnHost: "/dev/kmsg" }] })],
    ["PID хоста", withHost({ PidMode: "host" })],
    ["тома хоста", withHost({ VolumesFrom: ["postgres"] })],
    ["DNS", withHost({ Dns: ["8.8.8.8"] })],
    ["/etc/hosts", withHost({ ExtraHosts: ["db:10.0.0.1"] })],
    ["tmpfs вне /tmp", withHost({ Tmpfs: { "/etc": "rw,nosuid,size=1m" } })],
    ["tmpfs без nosuid", withHost({ Tmpfs: { "/tmp": "rw,size=1m" } })],
    ["VolumeOptions", withHost({ Mounts: [{ Type: "volume", Source: "v", Target: "/workspace/v" }] })],
    ["BindOptions", withHost({ Mounts: [{ Type: "bind", Source: "/var/lib/webnestdev/sandboxes/p1", Target: "/workspace", BindOptions: { Propagation: "rshared" } }] })],
    ["секреты предпросмотра с записью", withHost({ Binds: ["/var/lib/webnestdev/sandboxes/.secret-runtime/p1/.env.local:/workspace/.env.local"] })],
    ["неизвестное поле", withHost({ Hostname: "evil" })],
    ["Memory = 0", withHost({ Memory: 0 })],
    ["Memory больше 4 ГБ", withHost({ Memory: 8 * 1024 ** 3 })],
    ["Cpu больше 4", withHost({ NanoCpus: 8_000_000_000 })],
    ["PidsLimit больше 512", withHost({ PidsLimit: 4096 })],
    ["корень контейнера от root", createBody({ User: "0" })],
    ["рабочий каталог вне /workspace", createBody({ WorkingDir: "/" })],
    ["Env не массив строк", createBody({ Env: "HOME=/tmp" })],
    ["чужой образ", createBody({ Image: "alpine" })],
    ["Healthcheck", createBody({ Healthcheck: { Test: ["CMD", "true"] } })],
    ["EndpointsConfig", createBody({ NetworkingConfig: { EndpointsConfig: { webnestdev: {} } } })],
    ["EndpointsConfig с сетью, не совпадающей с NetworkMode", withHost(
      { NetworkMode: "webnestdev-preview" },
      { NetworkingConfig: { EndpointsConfig: { bridge: {} } } },
    )],
    ["NetworkingConfig с alias", withHost(
      { NetworkMode: "webnestdev-preview" },
      { NetworkingConfig: { EndpointsConfig: { "webnestdev-preview": { Aliases: ["postgres"] } } } },
    )],
    ["NetworkingConfig с IPAM", withHost(
      { NetworkMode: "webnestdev-preview" },
      { NetworkingConfig: { EndpointsConfig: { "webnestdev-preview": { IPAMConfig: { IPv4Address: "10.0.0.2" } } } } },
    )],
    ["NetworkingConfig с двумя сетями", withHost(
      { NetworkMode: "webnestdev-preview" },
      { NetworkingConfig: { EndpointsConfig: { "webnestdev-preview": {}, bridge: {} } } },
    )],
    ["неизвестное поле контейнера", { ...createBody(), SomethingNew: { a: 1 } }],
    ["ненулевой OomScoreAdj", withHost({ OomScoreAdj: -500 })],
    ["MemorySwappiness", withHost({ MemorySwappiness: 50 })],
  ];
  for (const [name, body] of cases) {
    const verdict = validateCreate(body, policy);
    assert.equal(verdict.ok, false, "должно быть запрещено: " + name);
    assert.ok(verdict.message.length > 0);
  }
});

test("exec разрешён только от uid 1000, без TTY/root и внутри /workspace", () => {
  const valid = {
    AttachStdin: false,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
    Env: null,
    Cmd: ["node", "-e", "1+1"],
    Privileged: false,
    User: "",
    WorkingDir: "",
    DetachKeys: "",
    ConsoleSize: [0, 0],
  };
  assert.deepEqual(validateExecCreate(valid), { ok: true });
  assert.deepEqual(validateExecCreate({ ...valid, Detach: true }), { ok: true }, "-d нужен app-relay");
  assert.equal(validateExecCreate({ ...valid, Privileged: true }).ok, false);
  assert.equal(validateExecCreate({ ...valid, Tty: true }).ok, false);
  assert.equal(validateExecCreate({ ...valid, User: "0" }).ok, false);
  assert.equal(validateExecCreate({ ...valid, WorkingDir: "/" }).ok, false);
  assert.equal(validateExecCreate({ ...valid, WorkingDir: "/workspace/../../etc" }).ok, false);
  assert.deepEqual(validateExecCreate({ ...valid, WorkingDir: "/workspace/src/../app" }), { ok: true });
  assert.equal(validateExecCreate({ ...valid, Cmd: [] }).ok, false);
  assert.equal(validateExecCreate({ ...valid, SomethingNew: { a: 1 } }).ok, false);
  assert.equal(validateExecCreate({ ...valid, Cmd: ["x".repeat(256 * 1024 + 1)] }).ok, false);
});

test("exec/start: upgraded — присоединённый, обычный — только Detach: true", () => {
  assert.deepEqual(validateExecStart({ Detach: false, Tty: false }), { ok: true });
  assert.equal(validateExecStart({ Detach: true }).ok, false);
  assert.deepEqual(validateExecStart({ Detach: true, Tty: false }, { allowDetach: true }), { ok: true });
  assert.equal(validateExecStart({ Detach: false, Tty: false }, { allowDetach: true }).ok, false);
  assert.equal(validateExecStart({ Detach: true, Tty: true }, { allowDetach: true }).ok, false);
  assert.equal(validateExecStart({ Tty: true }).ok, false);
  assert.equal(validateExecStart({ ConsoleSize: [1, 1] }).ok, false);
  assert.equal(validateExecStart({ SomethingNew: true }).ok, false);
});

test("корень песочниц разрешён: его монтирует проверка путей", () => {
  const body = withHost({ Binds: ["/var/lib/webnestdev/sandboxes:/workspace"] });
  assert.deepEqual(validateCreate(body, policy), { ok: true });
});

test("символическая ссылка за пределы каталога песочниц запрещена", () => {
  const escaping = { ...policy, realpath: () => "/etc" };
  const body = withHost({ Binds: ["/var/lib/webnestdev/sandboxes/proj-1:/workspace"] });
  const verdict = validateCreate(body, escaping);
  assert.equal(verdict.ok, false);
  assert.match(verdict.message, /за пределы/i);
});

test("несуществующий источник монтирования отклоняется, а не создаётся Docker", () => {
  const missing = { ...policy, realpath: () => { throw new Error("ENOENT"); } };
  const body = withHost({ Binds: ["/var/lib/webnestdev/sandboxes/nope:/workspace"] });
  const verdict = validateCreate(body, missing);
  assert.equal(verdict.ok, false);
  assert.match(verdict.message, /не существует/i);
});

test("своим считается контейнер с меткой платформы или нашим именем", () => {
  assert.equal(isManagedContainer({ Name: "/wnd-job-1-abcd", Config: { Labels: {} } }), true);
  assert.equal(isManagedContainer({ Name: "/wnd-preview-proj", Config: { Labels: {} } }), true);
  assert.equal(isManagedContainer({ Name: "/abc", Config: { Labels: { "webnestdev.preview": "p1" } } }), true);
  assert.equal(isManagedContainer({ Name: "/postgres", Config: { Labels: {} } }), false);
  assert.equal(isManagedContainer({ Name: "/src-webnestdev-server-1", Config: { Labels: { "com.docker.compose.service": "webnestdev-server" } } }), false);
  assert.equal(isManagedContainer(null), false);
});

test("имена контейнеров ограничены нашим префиксом", () => {
  assert.equal(isAllowedName("wnd-cmd-p1-abcd1234"), true);
  assert.equal(isAllowedName(""), true);
  assert.equal(isAllowedName("postgres"), false);
  assert.equal(isAllowedName("wnd-"), false);
});
