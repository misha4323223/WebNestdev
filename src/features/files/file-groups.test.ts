import { describe, expect, it } from "vitest";
import { fileGroup } from "./file-groups";

describe("группы файлов в корне", () => {
  it("относит пакеты и lock-файлы к файлам пакетов", () => {
    expect(fileGroup("package.json")).toBe("packager");
    expect(fileGroup("package-lock.json")).toBe("packager");
    expect(fileGroup("node_modules")).toBe("packager");
    expect(fileGroup("bun.lock")).toBe("packager");
  });

  it("относит конфиги сборки и запуска к файлам конфигурации", () => {
    expect(fileGroup(".replit")).toBe("config");
    expect(fileGroup("vite.config.ts")).toBe("config");
    expect(fileGroup("tsconfig.json")).toBe("config");
    expect(fileGroup("nestdev.functions.json")).toBe("config");
  });

  it("оставляет обычные файлы и папки без группы", () => {
    expect(fileGroup("index.html")).toBeNull();
    expect(fileGroup("src")).toBeNull();
    expect(fileGroup("README.md")).toBeNull();
  });
});
